import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { WebSocket } from 'ws';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closeMongo, connectMongo, getDb } from '../src/db/mongo.js';
import { resetAuthRateLimits, resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { AiService } from '../src/modules/ai/ai.service.js';
import { ApprovalsController } from '../src/modules/approvals/approvals.controller.js';
import { ApprovalsService } from '../src/modules/approvals/approvals.service.js';
import { ApprovalRulesService } from '../src/modules/approvals/approvalRules.service.js';
import { AuditController } from '../src/modules/audit/audit.controller.js';
import { AuditRepository } from '../src/modules/audit/audit.repository.js';
import { AuditService, extractAuditActorFromReq, sanitizeAuditSnapshot } from '../src/modules/audit/audit.service.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { ProfileService } from '../src/modules/profile/profile.service.js';
import { RbacRepository } from '../src/modules/rbac/rbac.repository.js';
import { RbacService } from '../src/modules/rbac/rbac.service.js';
import { CacheService } from '../src/services/cache.service.js';
import type { EffectiveAuthContext } from '../src/types/express.js';
import { hashPassword } from '../src/utils/crypto.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '../src/utils/errors.js';
import { generateTokens } from '../src/utils/jwt.js';
import { generateTotpCode } from '../src/utils/totp.js';
import { closeWebSockets, setupWebSocketGateway } from '../src/ws/gateway.js';

async function cleanMongoRbacCollections(): Promise<void> {
  const db = getDb();
  for (const name of [
    'system_settings',
    'user_roles',
    'roles',
    'user_sessions',
    'login_history',
    'password_reset_tokens',
    'approval_rules',
    'company_memberships',
    'audit_logs',
    'business_action_proposals',
    'business_action_logs',
    'business_notes',
    'user',
    'company',
  ]) {
    await db.collection(name).deleteMany({});
  }
}

describe('RBAC, Auth Lifecycle, Audit, Approval Rules, Profile & Gateway Coverage Suite', () => {
  const prevBackend = env.DB_BACKEND;
  const prevBootstrapToken = env.BOOTSTRAP_SETUP_TOKEN;
  const prevAllowGoogle = env.AUTH_ALLOW_GOOGLE_LOGIN;
  const prevEmailHost = env.EMAIL_HOST;
  const prevEmailUser = env.EMAIL_HOST_USER;
  const prevEmailPass = env.EMAIL_HOST_PASSWORD;

  let server: http.Server;
  let wsPort: number;

  beforeAll(async () => {
    env.DB_BACKEND = 'mongo';
    await connectMongo();
    server = http.createServer();
    setupWebSocketGateway(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        wsPort = (server.address() as { port: number }).port;
        resolve();
      });
    });
  });

  beforeEach(async () => {
    env.DB_BACKEND = 'mongo';
    resetAuthRateLimits();
    resetGenericRateLimits();
    RbacService.invalidateAuthContextCache();
    await cleanMongoRbacCollections();
  });

  afterAll(async () => {
    await cleanMongoRbacCollections();
    env.DB_BACKEND = prevBackend;
    env.BOOTSTRAP_SETUP_TOKEN = prevBootstrapToken;
    env.AUTH_ALLOW_GOOGLE_LOGIN = prevAllowGoogle;
    env.EMAIL_HOST = prevEmailHost;
    env.EMAIL_HOST_USER = prevEmailUser;
    env.EMAIL_HOST_PASSWORD = prevEmailPass;
    closeWebSockets(1001, 'Test teardown');
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeMongo();
  });

  it('exercises full Mongo AuthService bootstrap, token guards, lockouts, 2FA, password change & reset', async () => {
    env.BOOTSTRAP_SETUP_TOKEN = 'secret-boot-token';
    await expect(
      AuthService.bootstrap({
        owner_name: 'Owner One',
        owner_email: 'owner1@shivshambhu.com',
        password: 'Password123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      })
    ).rejects.toThrow(ForbiddenError);

    const statusBefore = await AuthService.getSetupStatus();
    expect(statusBefore.initialized).toBe(false);
    expect(statusBefore.setup_token_required).toBe(true);

    const boot = await AuthService.bootstrap({
      owner_name: 'Owner One',
      owner_email: 'owner1@shivshambhu.com',
      password: 'Password123!',
      company_name: 'Shiv Shambhu Jute',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
      setup_token: 'secret-boot-token',
    });
    expect(boot.user.role).toBe('owner');
    env.BOOTSTRAP_SETUP_TOKEN = '';

    // 2FA setup/enable/login + recovery code + disable branches
    const authCtx: EffectiveAuthContext = {
      userId: boot.user.id,
      email: boot.user.email,
      name: boot.user.name,
      username: boot.user.username,
      companyId: boot.user.company_id,
      companyName: boot.user.company_name,
      primaryRoleSlug: 'owner',
      roleSlugs: ['owner'],
      permissions: new Set(boot.user.permissions),
      isOwner: true,
      mustChangePassword: false,
    };

    await expect(AuthService.enableTwoFactor(authCtx, '123456')).rejects.toThrow(BadRequestError);
    expect(await AuthService.disableTwoFactor(authCtx, '123456')).toEqual({ enabled: false });

    const twoFa = await AuthService.setupTwoFactor(authCtx);
    expect(twoFa.otpauth_uri).toContain('otpauth://totp/');
    await expect(AuthService.enableTwoFactor(authCtx, '000000')).rejects.toThrow(BadRequestError);
    const enabled2fa = await AuthService.enableTwoFactor(authCtx, generateTotpCode(twoFa.secret));
    expect(enabled2fa.enabled).toBe(true);
    expect(enabled2fa.recovery_codes.length).toBe(8);

    // Login requires 2FA code, rejects bad code, accepts recovery code
    await expect(
      AuthService.login({ identifier: 'owner1@shivshambhu.com', password: 'Password123!' })
    ).rejects.toThrow(/Two-factor authentication code is required/i);

    await expect(
      AuthService.login({
        identifier: 'owner1@shivshambhu.com',
        password: 'Password123!',
        totp_code: '000000',
      })
    ).rejects.toThrow(/Invalid two-factor authentication code/i);

    const recoveryLogin = await AuthService.login({
      identifier: 'owner1@shivshambhu.com',
      password: 'Password123!',
      totp_code: enabled2fa.recovery_codes[0],
    });
    expect(recoveryLogin.tokens.access).toBeTruthy();

    // Disable 2FA (bad code then valid code)
    await expect(AuthService.disableTwoFactor(authCtx, '000000')).rejects.toThrow(BadRequestError);
    const disabled2fa = await AuthService.disableTwoFactor(authCtx, generateTotpCode(twoFa.secret));
    expect(disabled2fa.enabled).toBe(false);

    // Change password branches (missing current password, wrong current password, valid change)
    await expect(
      AuthService.changePassword(authCtx, { current_password: '', new_password: 'NewPassword456!' })
    ).rejects.toThrow(BadRequestError);
    await expect(
      AuthService.changePassword(authCtx, { current_password: 'WrongPassword!', new_password: 'NewPassword456!' })
    ).rejects.toThrow(UnauthorizedError);
    const changed = await AuthService.changePassword(authCtx, {
      current_password: 'Password123!',
      new_password: 'NewPassword456!',
    });
    expect(changed.tokens.access).toBeTruthy();

    // Refresh token reuse detection
    const refreshed = await AuthService.refresh(changed.tokens.refresh);
    expect(refreshed.refresh).toBeTruthy();
    await expect(AuthService.refresh(changed.tokens.refresh)).rejects.toThrow(/already rotated or revoked/i);

    // Forgot & reset password paths (including SMTP failure fallback)
    env.EMAIL_HOST = '127.0.0.1';
    env.EMAIL_HOST_USER = 'noreply@test.local';
    env.EMAIL_HOST_PASSWORD = 'secret';
    const forgotRes = await AuthService.forgotPassword({ identifier: 'owner1@shivshambhu.com' });
    expect(forgotRes.detail).toContain('recovery instructions');

    await expect(
      AuthService.resetPassword({ token: 'invalid-token-12345', new_password: 'AnotherPass789!' })
    ).rejects.toThrow(BadRequestError);

    const staffRes = await RbacService.createStaffUser(
      { companyId: boot.user.company_id },
      authCtx,
      {
        name: 'Worker User',
        email: 'worker@shivshambhu.com',
        username: 'worker_user',
        generate_invite: true,
        role_ids: ['worker'],
        must_change_password: true,
      }
    );
    expect(staffRes.temporary_password).toBeTruthy();
    const resetMeta = await RbacService.generateResetTokenForUser(
      { companyId: boot.user.company_id },
      authCtx,
      staffRes.user.id
    );
    expect(resetMeta.reset_token).toBeTruthy();

    const resetDone = await AuthService.resetPassword({
      token: resetMeta.reset_token,
      new_password: 'ResetPass999!',
    });
    expect(resetDone.detail).toContain('reset successfully');

    // Wrong password increments attempts and locks account cleanly
    await RbacRepository.upsertSystemSettings({
      max_failed_login_attempts: 2,
      lockout_duration_minutes: 10,
    });
    await expect(
      AuthService.login({ identifier: 'worker_user', password: 'WrongPassword1!' })
    ).rejects.toThrow(UnauthorizedError);
    await expect(
      AuthService.login({ identifier: 'worker_user', password: 'WrongPassword2!' })
    ).rejects.toThrow(/Account locked/i);
    await expect(
      AuthService.login({ identifier: 'worker_user', password: 'ResetPass999!' })
    ).rejects.toThrow(/temporarily locked/i);

    // Logout & logoutAllDevices & getMe
    const me = await AuthService.getMe(authCtx);
    expect(me.company?.company_id).toBe(boot.user.company_id);
    await AuthService.logout({ ...authCtx, sessionId: undefined });
    await AuthService.logoutAllDevices(authCtx);

    // Google login edge errors (HTTP error, missing email, unverified email)
    env.AUTH_ALLOW_GOOGLE_LOGIN = true;
    const origFetch = globalThis.fetch;
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false, status: 401 } as Response);
      await expect(AuthService.googleLogin({ credential: 'bad' })).rejects.toThrow(UnauthorizedError);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({ aud: env.GOOGLE_CLIENT_ID || 'cid', email_verified: true }),
      } as unknown as Response);
      env.GOOGLE_CLIENT_ID = env.GOOGLE_CLIENT_ID || 'cid';
      await expect(AuthService.googleLogin({ credential: 'no-email' })).rejects.toThrow(BadRequestError);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({ aud: env.GOOGLE_CLIENT_ID, email: 'x@test.com', email_verified: false }),
      } as unknown as Response);
      await expect(AuthService.googleLogin({ credential: 'unverified' })).rejects.toThrow(UnauthorizedError);
    } finally {
      globalThis.fetch = origFetch;
      env.AUTH_ALLOW_GOOGLE_LOGIN = false;
    }
  });

  it('exercises Mongo RBAC roles/users lifecycle, approvals rules & HTTP endpoints, audit filters & permissions', async () => {
    const boot = await AuthService.bootstrap({
      owner_name: 'Owner Two',
      owner_email: 'owner2@shivshambhu.com',
      password: 'Password123!',
      company_name: 'Shiv Shambhu Jute',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    const scope = { companyId: boot.user.company_id };
    const ownerCtx: EffectiveAuthContext = {
      userId: boot.user.id,
      email: boot.user.email,
      name: boot.user.name,
      username: boot.user.username,
      companyId: boot.user.company_id,
      companyName: boot.user.company_name,
      primaryRoleSlug: 'owner',
      roleSlugs: ['owner'],
      permissions: new Set(boot.user.permissions),
      isOwner: true,
      mustChangePassword: false,
    };

    // Role CRUD + safeguards in Mongo mode
    const roles = await RbacService.listRoles(scope);
    expect(roles.length).toBeGreaterThanOrEqual(4);

    const customRole = await RbacService.createRole(scope, ownerCtx, {
      name: 'Dispatch Clerk',
      description: 'Handles shipments and stock',
      permissions: ['bills.view', 'orders.edit', 'inventory.view'],
    });
    const staffUserRes = await RbacService.createStaffUser(scope, ownerCtx, {
      name: 'Dispatch Staff',
      email: 'dispatch@shivshambhu.com',
      initial_password: 'TempPass123!',
      role_ids: [customRole.id],
      must_change_password: false,
    });
    const staffUser = staffUserRes.user;

    await RbacService.updateRole(scope, ownerCtx, customRole.id, {
      description: 'Updated description',
      is_active: true,
    });

    // Security settings union vs intersection
    await RbacService.updateSecuritySettings(scope, ownerCtx, {
      permission_combination_mode: 'intersection',
      require_2fa_for_owners: false,
    });
    const sec = await RbacService.getSecuritySettings();
    expect(sec.permission_combination_mode).toBe('intersection');

    // Cannot delete assigned role without force or reassign
    await expect(RbacService.deleteRole(scope, ownerCtx, customRole.id)).rejects.toThrow(ConflictError);
    // Reassign to invalid role fails
    await expect(
      RbacService.deleteRole(scope, ownerCtx, customRole.id, { reassignRoleId: 'nonexistent-role' })
    ).rejects.toThrow();

    const workerRole = roles.find((r) => r.slug === 'worker')!;
    const delRes = await RbacService.deleteRole(scope, ownerCtx, customRole.id, { reassignRoleId: workerRole.id });
    expect(delRes.affected_users).toBe(1);

    // Self-deactivation guard + last-owner guard (when acted on by another admin)
    await expect(
      RbacService.updateStaffUser(scope, ownerCtx, boot.user.id, { is_active: false })
    ).rejects.toThrow(ForbiddenError);
    const otherAdminCtx: EffectiveAuthContext = {
      ...ownerCtx,
      userId: new ObjectId().toString(),
      email: 'otheradmin@shivshambhu.com',
      isOwner: true,
    };
    await expect(
      RbacService.updateStaffUser(scope, otherAdminCtx, boot.user.id, { is_active: false })
    ).rejects.toThrow(BadRequestError);

    // Staff deactivation + reactivation + revoke sessions
    const deact = await RbacService.updateStaffUser(scope, ownerCtx, staffUser.id, { is_active: false });
    expect(deact.is_active).toBe(false);
    await RbacService.revokeSessionsForUser(scope, ownerCtx, staffUser.id);
    const fetchedStaff = await RbacService.getStaffUser(scope, staffUser.id);
    expect(fetchedStaff.email).toBe('dispatch@shivshambhu.com');
    const allStaff = await RbacService.listStaffUsers(scope);
    expect(allStaff.length).toBeGreaterThanOrEqual(2);

    // ProfileService redaction for worker vs owner & forbidden company edit
    const workerCtx: EffectiveAuthContext = {
      ...ownerCtx,
      userId: staffUser.id,
      email: staffUser.email,
      isOwner: false,
      roleSlugs: ['viewer'],
      primaryRoleSlug: 'viewer',
      permissions: new Set(['dashboard.view']),
    };
    const hiddenProfile = await ProfileService.getProfile(staffUser.id, scope, workerCtx);
    expect(hiddenProfile.company?.gst_number).toBeNull();
    await expect(
      ProfileService.updateProfile(staffUser.id, scope, { company_name: 'Hacked' }, 'viewer', workerCtx)
    ).rejects.toThrow(ForbiddenError);
    await ProfileService.updateProfile(boot.user.id, scope, { gst_number: '27AAAAA0000A1Z5' }, 'owner', ownerCtx);
    await ProfileService.updateSettings(boot.user.id, scope, { comments: false }, ownerCtx);

    // Audit sanitization & controller filter HTTP routes
    const deep: Record<string, unknown> = { a: 1 };
    let cur = deep;
    for (let i = 0; i < 8; i++) {
      cur.nested = { password: 'secret', arr: Array.from({ length: 60 }, (_, idx) => idx), dt: new Date() };
      cur = cur.nested as Record<string, unknown>;
    }
    const sanitized = sanitizeAuditSnapshot(deep);
    expect(JSON.stringify(sanitized)).toContain('[REDACTED]');
    expect(await AuditService.record({ scope: {}, actorEmail: 'x', action: 'A', module: 'm', entityType: 'e' })).toBeNull();

    vi.spyOn(AuditRepository, 'insertEvent').mockRejectedValueOnce(new Error('Audit write failure'));
    expect(
      await AuditService.record({ scope, actorEmail: 'owner@test.com', action: 'TEST', module: 'm', entityType: 'e' })
    ).toBeNull();

    const auditHttp = await request(app)
      .get('/api/v1/audit-logs/?module=roles&search=Dispatch&limit=10&offset=0')
      .set('Authorization', `Bearer ${boot.tokens.access}`);
    expect(auditHttp.status).toBe(200);
    expect(Array.isArray(auditHttp.body.items)).toBe(true);

    const immutHttp = await request(app)
      .delete('/api/v1/audit-logs/some-id')
      .set('Authorization', `Bearer ${boot.tokens.access}`);
    expect(immutHttp.status).toBe(405);

    // Approval rules Mongo + HTTP endpoints
    const rulesHttp = await request(app)
      .get('/api/v1/business-actions/rules/')
      .set('Authorization', `Bearer ${boot.tokens.access}`);
    expect(rulesHttp.status).toBe(200);
    expect(rulesHttp.body.length).toBeGreaterThanOrEqual(4);

    const upsertHttp = await request(app)
      .put('/api/v1/business-actions/rules/LARGE_INVOICE/')
      .set('Authorization', `Bearer ${boot.tokens.access}`)
      .send({
        action_type: 'LARGE_INVOICE',
        label: 'Large Invoice Guard',
        description: 'Require approval above 10000',
        enabled: true,
        threshold_amount: 10000,
        required_permission: 'invoices.approve',
        approver_role_slugs: ['owner'],
      });
    expect(upsertHttp.status).toBe(200);
    expect((await ApprovalRulesService.requiresApprovalForAction(scope, 'LARGE_INVOICE', 5000, workerCtx)).required).toBe(false);
    expect((await ApprovalRulesService.requiresApprovalForAction(scope, 'LARGE_INVOICE', 25000, workerCtx)).required).toBe(true);
    expect((await ApprovalRulesService.requiresApprovalForAction(scope, 'LARGE_INVOICE', 25000)).required).toBe(true);

    // Custom rule insert in Mongo mode + non-owner guard
    await expect(
      ApprovalRulesService.upsertRule(scope, workerCtx, 'CUSTOM_RULE', {
        label: 'C',
        description: 'D',
        enabled: true,
        threshold_amount: null,
        required_permission: 'approvals.approve',
        approver_role_slugs: ['owner'],
      })
    ).rejects.toThrow(ForbiddenError);

    // AI Service permission guards
    const deniedExport = await AiService.processAiCommand(scope, staffUser.email, 'Export business trends', 'jarvis', workerCtx);
    expect(deniedExport.action).toBe('error');
    const deniedRev = await AiService.processAiCommand(scope, staffUser.email, 'Show me revenue', 'jarvis', workerCtx);
    expect(deniedRev.action).toBe('error');
    const deniedProfit = await AiService.processAiCommand(scope, staffUser.email, 'Show profit', 'jarvis', workerCtx);
    expect(deniedProfit.action).toBe('error');
    const maskedWorker = await AiService.processAiCommand(scope, staffUser.email, 'Show worker productivity', 'jarvis', workerCtx);
    expect(maskedWorker.action).toBe('display');

    // Reactivate staff user (with worker permissions only) to exercise 4003 permission denied WS branch
    await RbacService.updateStaffUser(scope, ownerCtx, staffUser.id, { is_active: true });
    const staffTokens = generateTokens(
      { _id: new ObjectId(staffUser.id), email: staffUser.email, name: staffUser.name, role: 'worker' },
      boot.user.company_id
    );
    const wsWa = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/whatsapp/${boot.user.company_id}/?token=${staffTokens.access}`);
    const waClose = await new Promise<number>((resolve) => {
      wsWa.on('close', (c) => resolve(c));
    });
    expect(waClose).toBe(4003);

    // Proposals HTTP list / detail / edit / reject / approve / audit endpoints
    const noteRes = await request(app)
      .post('/api/v1/business-notes/')
      .set('Authorization', `Bearer ${boot.tokens.access}`)
      .send({ text: 'Create worker Suresh' });
    expect(noteRes.status).toBe(201);
    const propId = noteRes.body.proposal?.id;
    if (propId) {
      const listRes = await request(app)
        .get('/api/v1/business-actions/')
        .set('Authorization', `Bearer ${boot.tokens.access}`);
      expect(listRes.status).toBe(200);

      const getRes = await request(app)
        .get(`/api/v1/business-actions/${propId}/`)
        .set('Authorization', `Bearer ${boot.tokens.access}`);
      expect(getRes.status).toBe(200);

      const auditPropRes = await request(app)
        .get(`/api/v1/business-actions/${propId}/audit/`)
        .set('Authorization', `Bearer ${boot.tokens.access}`);
      expect(auditPropRes.status).toBe(200);

      const patchRes = await request(app)
        .patch(`/api/v1/business-actions/${propId}/`)
        .set('Authorization', `Bearer ${boot.tokens.access}`)
        .send({ version: getRes.body.proposal.version, rationale: 'Updated via controller test' });
      expect(patchRes.status).toBe(200);

      const approveRes = await request(app)
        .post(`/api/v1/business-actions/${propId}/approve/`)
        .set('Authorization', `Bearer ${boot.tokens.access}`)
        .send({ version: patchRes.body.version });
      expect(approveRes.status).toBe(200);
    }

    const rejectNoteRes = await request(app)
      .post('/api/v1/business-notes/')
      .set('Authorization', `Bearer ${boot.tokens.access}`)
      .send({ text: 'Create worker Mohan' });
    const rejectPropId = rejectNoteRes.body.proposal?.id;
    if (rejectPropId) {
      const rejectRes = await request(app)
        .post(`/api/v1/business-actions/${rejectPropId}/reject/`)
        .set('Authorization', `Bearer ${boot.tokens.access}`)
        .send({ version: rejectNoteRes.body.proposal.version, reason: 'Duplicate' });
      expect(rejectRes.status).toBe(200);
    }

    // Legacy user with companyRoles.length === 0 fallback in RbacService
    const orphanRoleUser = {
      _id: new ObjectId(),
      email: 'legacy@fallback.test',
      role: 'staff' as const,
      is_active: true,
    };
    const fallbackAuthz = await RbacService.computeUserAuthorization(orphanRoleUser, 'unseeded-company-' + Date.now());
    expect(fallbackAuthz.roleSlugs).toEqual(['worker']);
  });

  it('exercises remaining branch arms in AuthService, RbacService, RbacRepository, Audit and ApprovalRules/Controller', async () => {
    const db = getDb();

    // 1. Audit snapshot primitives, top-level arrays, actor extraction fallbacks, list filters
    expect(sanitizeAuditSnapshot('hello')).toEqual({ value: 'hello' });
    expect(sanitizeAuditSnapshot([{ secret: 'abc' }, 'raw'])).toEqual({
      items: [{ secret: '[REDACTED]' }, 'raw'],
    });
    expect(
      extractAuditActorFromReq({
        headers: {},
        socket: {},
      } as unknown as Parameters<typeof extractAuditActorFromReq>[0])
    ).toEqual({
      actorUserId: null,
      actorEmail: 'system',
      actorName: null,
      requestId: null,
      ipAddress: null,
    });

    // Insert audit events with empty scope fallback & all filter params via AuditController
    await AuditRepository.insertEvent({ companyId: '' }, {
      actor_user_id: null,
      actor_email: 'a@b.com',
      actor_name: null,
      action: 'CREATE',
      module: 'bills',
      entity_type: 'bill',
      entity_id: 'b1',
      previous_values: null,
      new_values: null,
      created_at: new Date(),
    });
    await AuditRepository.listEvents({ companyId: '' }, {
      module: 'bills',
      action: 'CREATE',
      actorUserId: 'u1',
      entityType: 'bill',
      entityId: 'b1',
      search: 'a@b',
      limit: 500,
      offset: 0,
    });
    const mockAuditRes = { statusCode: 0, body: null as unknown, status(c: number) { this.statusCode = c; return this; }, json(d: unknown) { this.body = d; return this; } };
    await AuditController.listLogs(
      { companyId: '', query: {} } as unknown as Parameters<typeof AuditController.listLogs>[0],
      mockAuditRes as unknown as Parameters<typeof AuditController.listLogs>[1]
    );
    expect(mockAuditRes.statusCode).toBe(200);

    // 2. RbacRepository upsertSystemSettings create & full update branches
    const createdSettings = await RbacRepository.upsertSystemSettings({
      primary_company_id: 'comp-x',
      setup_completed: false,
      setup_completed_at: null,
      setup_completed_by: null,
      permission_combination_mode: 'intersection',
      require_2fa_for_owners: true,
      require_2fa_for_all: true,
      max_failed_login_attempts: 4,
      lockout_duration_minutes: 10,
      session_idle_timeout_minutes: 120,
    });
    expect(createdSettings.permission_combination_mode).toBe('intersection');
    const updatedSettings = await RbacRepository.upsertSystemSettings({
      primary_company_id: 'comp-y',
      setup_completed: false,
      setup_completed_at: new Date(),
      setup_completed_by: 'u-1',
      permission_combination_mode: 'union',
      require_2fa_for_owners: false,
      require_2fa_for_all: false,
      max_failed_login_attempts: 5,
      lockout_duration_minutes: 15,
      session_idle_timeout_minutes: 480,
    });
    expect(updatedSettings.primary_company_id).toBe('comp-y');
    await db.collection('system_settings').deleteMany({});

    // 3. ApprovalRules insert new custom rule + disabled rule + controller filter query
    await db.collection('company').insertOne({ _id: new ObjectId(), company_id: 'comp-rules', name: 'Rules Co', is_primary: true });
    const ruleInserted = await ApprovalRulesService.upsertRule(
      { companyId: 'comp-rules' },
      {
        userId: 'u1',
        email: 'o@r.com',
        name: 'O',
        companyId: 'comp-rules',
        companyName: 'Rules Co',
        primaryRoleSlug: 'owner',
        roleSlugs: ['owner'],
        permissions: new Set(),
        isOwner: true,
        mustChangePassword: false,
      },
      'NEW_CUSTOM_RULE',
      {
        action_type: 'NEW_CUSTOM_RULE',
        label: 'Custom Rule',
        description: 'Desc',
        enabled: false,
        threshold_amount: null,
        required_permission: 'approvals.approve',
        approver_role_slugs: ['owner'],
      }
    );
    expect(ruleInserted.enabled).toBe(false);
    expect((await ApprovalRulesService.requiresApprovalForAction({ companyId: 'comp-rules' }, 'NEW_CUSTOM_RULE', 99999)).required).toBe(false);

    // ApprovalsController query param branches + user-only fallback (no req.auth)
    const mockAppRes = { statusCode: 0, body: null as unknown, status(c: number) { this.statusCode = c; return this; }, json(d: unknown) { this.body = d; return this; } };
    await ApprovalsController.listProposals(
      { companyId: 'comp-rules', query: { status: 'PENDING_APPROVAL', sourceType: 'business_note' } } as unknown as Parameters<typeof ApprovalsController.listProposals>[0],
      mockAppRes as unknown as Parameters<typeof ApprovalsController.listProposals>[1]
    );
    expect(mockAppRes.statusCode).toBe(200);

    // 4. AuthService expiry units, unknown login without company, deactivated login, rehash, stateless refresh
    const prevRefreshExp = env.JWT_REFRESH_EXPIRES_IN;
    const prevRehash = env.REHASH_PASSWORDS_ON_LOGIN;
    const prevGoogleClient = env.GOOGLE_CLIENT_ID;
    const prevAllowGoogleLocal = env.AUTH_ALLOW_GOOGLE_LOGIN;
    try {
      await db.collection('company').deleteMany({});
      await expect(AuthService.login({ identifier: 'missing@none.com', password: 'x' })).rejects.toThrow(UnauthorizedError);

      env.JWT_REFRESH_EXPIRES_IN = '30s';
      const boot = await AuthService.bootstrap({
        owner_name: 'Owner Three',
        owner_email: 'owner3@shivshambhu.com',
        password: 'Password123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      });

      // Concurrent bootstrap guard when repo throws SETUP_ALREADY_COMPLETED
      const origBoot = RbacRepository.bootstrapInitializeSystem;
      vi.spyOn(RbacRepository, 'getSystemSettings').mockResolvedValueOnce(null);
      vi.spyOn(RbacRepository, 'countActiveOwners').mockResolvedValueOnce(0);
      vi.spyOn(RbacRepository, 'bootstrapInitializeSystem').mockRejectedValueOnce(new Error('SETUP_ALREADY_COMPLETED'));
      await expect(
        AuthService.bootstrap({
          owner_name: 'Race',
          owner_email: 'race@x.com',
          password: 'Password123!',
          company_name: 'Shiv Shambhu Jute',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          financial_year_start_month: 4,
        })
      ).rejects.toThrow(ForbiddenError);
      RbacRepository.bootstrapInitializeSystem = origBoot;

      // Refresh units m / h / 1w (non-[smhd] fallback)
      env.JWT_REFRESH_EXPIRES_IN = '5m';
      await AuthService.login({ identifier: 'owner3@shivshambhu.com', password: 'Password123!' });
      env.JWT_REFRESH_EXPIRES_IN = '2h';
      await AuthService.login({ identifier: 'owner3@shivshambhu.com', password: 'Password123!' });
      env.JWT_REFRESH_EXPIRES_IN = '1w';
      const loginInvalidUnit = await AuthService.login({ identifier: 'owner3@shivshambhu.com', password: 'Password123!' });
      expect(loginInvalidUnit.tokens.access).toBeTruthy();

      // Stateless refresh (no sid) + wrong tv + deactivated user + missing session
      const stateless = generateTokens(
        { _id: new ObjectId(boot.user.id), email: boot.user.email, name: 'O3', role: 'owner' },
        boot.user.company_id
      );
      const statelessRefreshed = await AuthService.refresh(stateless.refresh);
      expect(statelessRefreshed.access).toBeTruthy();

      const badTv = generateTokens(
        { _id: new ObjectId(boot.user.id), email: boot.user.email, name: 'O3', role: 'owner' },
        boot.user.company_id,
        env.JWT_SECRET,
        { tokenVersion: 999 }
      );
      await expect(AuthService.refresh(badTv.refresh)).rejects.toThrow(UnauthorizedError);

      const missingSid = generateTokens(
        { _id: new ObjectId(boot.user.id), email: boot.user.email, name: 'O3', role: 'owner' },
        boot.user.company_id,
        env.JWT_SECRET,
        { sessionId: new ObjectId().toString() }
      );
      await expect(AuthService.refresh(missingSid.refresh)).rejects.toThrow(UnauthorizedError);

      // Rehash on login with legacy pbkdf2 100k hash & explicit resetPassword for user without company_id
      env.REHASH_PASSWORDS_ON_LOGIN = true;
      const legacyId = new ObjectId();
      await db.collection('user').insertOne({
        _id: legacyId,
        email: 'legacy@rehash.com',
        username: 'legacy_rehash',
        password: 'pbkdf2_sha256$10000$salt123$dummy',
        role: 'worker',
        is_active: true,
      });
      await db.collection('user').updateOne(
        { _id: legacyId },
        { $set: { password: hashPassword('LegacyPass123!') } }
      );
      await AuthService.login({ identifier: 'legacy_rehash', password: 'LegacyPass123!' });

      // Forgot/reset on deactivated / missing password user
      await db.collection('user').updateOne({ _id: legacyId }, { $set: { is_active: false } });
      await expect(AuthService.login({ identifier: 'legacy_rehash', password: 'LegacyPass123!' })).rejects.toThrow(ForbiddenError);
      await AuthService.forgotPassword({ identifier: 'legacy_rehash' });

      // ChangePassword missing user
      await expect(
        AuthService.changePassword(
          {
            userId: new ObjectId().toString(),
            email: 'missing@x.com',
            name: 'M',
            companyId: boot.user.company_id,
            companyName: 'S',
            primaryRoleSlug: 'owner',
            roleSlugs: ['owner'],
            permissions: new Set(),
            isOwner: true,
            mustChangePassword: false,
          },
          { current_password: 'x', new_password: 'NewPassword123!' }
        )
      ).rejects.toThrow(UnauthorizedError);

      // Google login missing GOOGLE_CLIENT_ID branch
      env.AUTH_ALLOW_GOOGLE_LOGIN = true;
      env.GOOGLE_CLIENT_ID = '';
      const origF = globalThis.fetch;
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ aud: 'x', email: 'owner3@shivshambhu.com', email_verified: true }), { status: 200 });
      try {
        await expect(AuthService.googleLogin({ credential: 'tok' })).rejects.toThrow(UnauthorizedError);
      } finally {
        globalThis.fetch = origF;
      }

      // 5. RbacService branches: resolveEffectiveAuthContext failure & non-test cache hit, role escalation, email/username conflicts
      const ownerCtx: EffectiveAuthContext = {
        userId: boot.user.id,
        email: boot.user.email,
        name: boot.user.name,
        username: boot.user.username,
        companyId: boot.user.company_id,
        companyName: boot.user.company_name,
        primaryRoleSlug: 'owner',
        roleSlugs: ['owner'],
        permissions: new Set(boot.user.permissions),
        isOwner: true,
        mustChangePassword: false,
      };
      const nonOwnerCtx: EffectiveAuthContext = {
        ...ownerCtx,
        userId: new ObjectId().toString(),
        isOwner: false,
        roleSlugs: ['admin'],
        primaryRoleSlug: 'admin',
        permissions: new Set(['users.create', 'users.edit', 'users.view', 'roles.create', 'roles.edit', 'roles.view', 'roles.delete']),
      };

      // Non-owner cannot create or update role with owner-only permission ('settings.edit')
      await expect(
        RbacService.createRole({ companyId: boot.user.company_id }, nonOwnerCtx, {
          name: 'Escalated',
          permissions: ['settings.edit'],
        })
      ).rejects.toThrow(ForbiddenError);

      const allRoles = await RbacService.listRoles({ companyId: boot.user.company_id });
      const ownerRole = allRoles.find((r) => r.slug === 'owner')!;
      await expect(
        RbacService.updateRole({ companyId: boot.user.company_id }, ownerCtx, ownerRole.id, { is_active: false })
      ).rejects.toThrow(BadRequestError);
      await expect(
        RbacService.updateRole({ companyId: boot.user.company_id }, ownerCtx, ownerRole.id, { permissions: ['bills.view'] })
      ).rejects.toThrow(BadRequestError);
      await expect(
        RbacService.updateRole({ companyId: boot.user.company_id }, nonOwnerCtx, ownerRole.id, { name: 'Hacked' })
      ).rejects.toThrow(ForbiddenError);
      await expect(
        RbacService.deleteRole({ companyId: boot.user.company_id }, ownerCtx, ownerRole.id)
      ).rejects.toThrow(BadRequestError);
      await expect(
        RbacService.deleteRole({ companyId: boot.user.company_id }, ownerCtx, 'nonexistent-role')
      ).rejects.toThrow(NotFoundError);

      // Non-owner cannot assign owner role or permissions they don't hold
      await expect(
        RbacService.createStaffUser({ companyId: boot.user.company_id }, nonOwnerCtx, {
          name: 'EscUser',
          email: 'esc@x.com',
          initial_password: 'Password123!',
          role_ids: ['owner'],
        })
      ).rejects.toThrow(ForbiddenError);

      // Staff email & username duplicates + full updateStaffUser patch + reactivation
      const s1 = (
        await RbacService.createStaffUser({ companyId: boot.user.company_id }, ownerCtx, {
          name: 'S1',
          email: 's1@x.com',
          username: 's1user',
          initial_password: 'Password123!',
          role_ids: ['worker'],
        })
      ).user;
      const s2 = (
        await RbacService.createStaffUser({ companyId: boot.user.company_id }, ownerCtx, {
          name: 'S2',
          email: 's2@x.com',
          username: 's2user',
          initial_password: 'Password123!',
          role_ids: ['admin'],
        })
      ).user;
      await expect(
        RbacService.createStaffUser({ companyId: boot.user.company_id }, ownerCtx, {
          name: 'DupEmail',
          email: 's1@x.com',
          initial_password: 'Password123!',
          role_ids: ['worker'],
        })
      ).rejects.toThrow(ConflictError);
      await expect(
        RbacService.createStaffUser({ companyId: boot.user.company_id }, ownerCtx, {
          name: 'DupUser',
          email: 'unique@x.com',
          username: 's1user',
          initial_password: 'Password123!',
          role_ids: ['worker'],
        })
      ).rejects.toThrow(ConflictError);
      await expect(
        RbacService.updateStaffUser({ companyId: boot.user.company_id }, ownerCtx, s1.id, { email: 's2@x.com' })
      ).rejects.toThrow(ConflictError);
      await expect(
        RbacService.updateStaffUser({ companyId: boot.user.company_id }, ownerCtx, s1.id, { username: 's2user' })
      ).rejects.toThrow(ConflictError);

      const s1Updated = await RbacService.updateStaffUser({ companyId: boot.user.company_id }, ownerCtx, s1.id, {
        name: 'S1 Updated',
        phone: '9999999999',
        location: 'Kolkata',
        must_change_password: false,
        role_ids: ['accountant'],
        is_active: false,
      });
      expect(s1Updated.name).toBe('S1 Updated');
      const s1Reactivated = await RbacService.updateStaffUser({ companyId: boot.user.company_id }, ownerCtx, s1.id, {
        is_active: true,
      });
      expect(s1Reactivated.is_active).toBe(true);
      await expect(
        RbacService.revokeSessionsForUser({ companyId: boot.user.company_id }, nonOwnerCtx, boot.user.id)
      ).rejects.toThrow(ForbiddenError);
      await expect(
        RbacService.generateResetTokenForUser({ companyId: boot.user.company_id }, nonOwnerCtx, boot.user.id)
      ).rejects.toThrow(ForbiddenError);
      await expect(
        RbacService.updateSecuritySettings({ companyId: boot.user.company_id }, nonOwnerCtx, { permission_combination_mode: 'union' })
      ).rejects.toThrow(ForbiddenError);

      // resolveEffectiveAuthContext failure branches & non-test cache hit
      expect(await RbacService.resolveEffectiveAuthContext({ userId: new ObjectId().toString() })).toBeNull();
      expect(
        await RbacService.resolveEffectiveAuthContext({ userId: s2.id, tokenVersion: 999 })
      ).toBeNull();
      expect(
        await RbacService.resolveEffectiveAuthContext({ userId: s2.id, sessionId: new ObjectId().toString() })
      ).toBeNull();

      const prevNodeEnv = env.NODE_ENV;
      const prevVit = process.env.VITEST;
      try {
        env.NODE_ENV = 'development';
        delete process.env.VITEST;
        const c1 = await RbacService.resolveEffectiveAuthContext({ userId: s2.id });
        const c2 = await RbacService.resolveEffectiveAuthContext({ userId: s2.id });
        expect(c1?.userId).toBe(s2.id);
        expect(c2?.userId).toBe(s2.id);
        RbacService.invalidateAuthContextCache(s2.id);
      } finally {
        env.NODE_ENV = prevNodeEnv;
        if (prevVit !== undefined) process.env.VITEST = prevVit;
      }
    } finally {
      env.JWT_REFRESH_EXPIRES_IN = prevRefreshExp;
      env.REHASH_PASSWORDS_ON_LOGIN = prevRehash;
      env.GOOGLE_CLIENT_ID = prevGoogleClient;
      env.AUTH_ALLOW_GOOGLE_LOGIN = prevAllowGoogleLocal;
    }
  });

  it('exercises CacheService local fallback when Redis is unconfigured outside test flag', async () => {
    const db = getDb();
    await db.collection('system_settings').deleteMany({});
    const prevEnv = env.NODE_ENV;
    const prevVitest = process.env.VITEST;
    try {
      env.NODE_ENV = 'development';
      delete process.env.VITEST;
      let calls = 0;
      const v1 = await CacheService.getOrSet('comp-local-1', 'dashboard', 'k1', 30, async () => {
        calls += 1;
        return { count: calls };
      });
      const v2 = await CacheService.getOrSet('comp-local-1', 'dashboard', 'k1', 30, async () => {
        calls += 1;
        return { count: calls };
      });
      expect(v1.count).toBe(1);
      expect(v2.count).toBe(1);
      const cleared = await CacheService.invalidateCompanyNamespace('comp-local-1', 'dashboard');
      expect(cleared).toBeGreaterThanOrEqual(1);
    } finally {
      env.NODE_ENV = prevEnv;
      if (prevVitest !== undefined) process.env.VITEST = prevVitest;
    }
  });

  it('closes final branch thresholds on AuthService, RbacService, RbacRepository, AuditRepository, ApprovalRules & ApprovalsController', async () => {
    const db = getDb();
    await cleanMongoRbacCollections();
    const prevAllowGoogle = env.AUTH_ALLOW_GOOGLE_LOGIN;
    const prevGoogleId = env.GOOGLE_CLIENT_ID;
    const prevEmailUser = env.EMAIL_HOST_USER;
    const prevEmailPass = env.EMAIL_HOST_PASSWORD;
    try {
      // 1. AuditRepository missing-scope & default-filter branches
      const noScopeAudit = await AuditRepository.insertEvent({} as never, {
        actor_user_id: null,
        actor_email: null,
        actor_name: null,
        action: 'SYSTEM',
        module: 'settings',
        entity_type: 'probe',
        entity_id: 'p1',
        created_at: new Date(),
      });
      expect(noScopeAudit.company_id).toBe('');
      const defaultListed = await AuditRepository.listEvents({ companyId: '' });
      expect(defaultListed.total).toBeGreaterThanOrEqual(1);

      // 2. RbacRepository invalid IDs / empty queries / upsertSystemSettings insert+update
      await RbacRepository.upsertSystemSettings({ permission_combination_mode: 'union' });
      await RbacRepository.upsertSystemSettings({ session_idle_timeout_minutes: 120 });
      expect(await RbacRepository.findUserByIdentifier('   ')).toBeNull();
      expect(await RbacRepository.findUserById('not-an-oid')).toBeNull();
      expect(await RbacRepository.updateUserFields('not-an-oid', { name: 'x' })).toBeNull();
      expect(await RbacRepository.incrementTokenVersion('not-an-oid')).toBe(1);
      expect(await RbacRepository.deleteRole('missing-comp', 'missing-role')).toBe(false);
      expect(await RbacRepository.getUserRoles('missing-comp', 'missing-user')).toEqual([]);

      // 3. AuthService bootstrap empty-optional defaults & non-SETUP error propagation
      vi.spyOn(RbacRepository, 'bootstrapInitializeSystem').mockRejectedValueOnce(new Error('DB_UNEXPECTED'));
      await expect(
        AuthService.bootstrap({
          owner_name: 'O4',
          owner_email: 'o4@x.com',
          password: 'Password123!',
          company_name: '',
          timezone: '',
          currency: '',
          financial_year_start_month: 0,
        })
      ).rejects.toThrow('DB_UNEXPECTED');

      const boot = await AuthService.bootstrap({
        owner_name: 'Owner Four',
        owner_email: 'owner4@x.com',
        password: 'Password123!',
        company_name: '',
        timezone: '',
        currency: '',
        financial_year_start_month: 0,
      });
      const companyId = boot.user.company_id;

      // Unknown login identifier
      await expect(AuthService.login({ identifier: 'unknown-nobody@x.com', password: 'Password123!' })).rejects.toThrow(
        UnauthorizedError
      );

      // forgotPassword with SMTP configured (caught warn) + resetPassword on inactive user
      env.EMAIL_HOST_USER = 'smtp@x.com';
      env.EMAIL_HOST_PASSWORD = 'secret';
      await AuthService.forgotPassword({ identifier: 'owner4@x.com' });

      // Create staff with generate_invite=true, invalid password/invite combo, and missing role
      const ownerCtx = await RbacService.resolveEffectiveAuthContext({ userId: boot.user.id });
      expect(ownerCtx).toBeTruthy();

      await expect(RbacService.getStaffUser({ companyId }, 'not-found-user')).rejects.toThrow(NotFoundError);
      await expect(
        RbacService.createStaffUser({ companyId }, ownerCtx!, {
          name: 'Bad',
          email: 'bad@x.com',
          role_ids: ['owner'],
        })
      ).rejects.toThrow(ValidationError);
      await expect(
        RbacService.createStaffUser({ companyId }, ownerCtx!, {
          name: 'NoRole',
          email: 'norole@x.com',
          initial_password: 'Password123!',
          role_ids: ['does-not-exist'],
        })
      ).rejects.toThrow(ValidationError);

      const invited = await RbacService.createStaffUser({ companyId }, ownerCtx!, {
        name: 'Invited Staff',
        email: 'invited@x.com',
        generate_invite: true,
        role_ids: ['admin'],
      });
      expect(invited.temporary_password).toBeTruthy();

      const customWorker = await RbacService.createStaffUser({ companyId }, ownerCtx!, {
        name: 'Worker User',
        email: 'w4@x.com',
        initial_password: 'Password123!',
        role_ids: ['worker'],
      });

      // listUsers with locked_until / last_login / null dates + updateStaffUser owner protection
      await db.collection('user').updateOne(
        { _id: new ObjectId(customWorker.user.id) },
        {
          $set: {
            locked_until: new Date(Date.now() + 60_000),
            last_login: new Date(),
            created_at: undefined,
          },
          $unset: { name: '' },
        }
      );
      const usersList = await RbacService.listStaffUsers({ companyId });
      expect(usersList.length).toBeGreaterThanOrEqual(3);

      // Update email/username/null phone&location + last owner guard
      await RbacService.updateStaffUser({ companyId }, ownerCtx!, customWorker.user.id, {
        email: 'w4new@x.com',
        username: 'w4newuser',
        phone: null,
        location: null,
        role_ids: ['admin', 'accountant'],
      });
      // Cannot modify own role / active state (ForbiddenError), and another actor cannot remove/deactivate last active owner (BadRequestError)
      await expect(
        RbacService.updateStaffUser({ companyId }, ownerCtx!, boot.user.id, {
          role_ids: ['admin'],
        })
      ).rejects.toThrow(ForbiddenError);
      const otherActorOwnerCtx = { ...ownerCtx!, userId: new ObjectId().toString() };
      await expect(
        RbacService.updateStaffUser({ companyId }, otherActorOwnerCtx, boot.user.id, {
          role_ids: ['admin'],
        })
      ).rejects.toThrow(BadRequestError);
      await expect(
        RbacService.updateStaffUser({ companyId }, otherActorOwnerCtx, boot.user.id, {
          is_active: false,
        })
      ).rejects.toThrow(BadRequestError);

      // Resolve auth context fallbacks when user has secondary company_id or company ObjectId
      const otherCompId = 'secondary-comp-' + Date.now();
      await db.collection('company').insertOne({
        company_id: otherCompId,
        name: 'Secondary Co',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      });
      const secUserId = new ObjectId();
      await db.collection('user').insertOne({
        _id: secUserId,
        company_id: otherCompId,
        email: 'sec@x.com',
        password: 'pbkdf2_sha256$100000$salt$hash',
        role: 'worker',
        is_active: true,
        token_version: 1,
      });
      const secCtx = await RbacService.resolveEffectiveAuthContext({ userId: secUserId.toString() });
      expect(secCtx?.companyId).toBe(otherCompId);

      // Stateless refresh with undefined role/name fallback
      const statelessTok = generateTokens(
        { _id: secUserId, email: 'sec@x.com', name: '', role: 'worker' },
        otherCompId
      );
      const secRefreshed = await AuthService.refresh(statelessTok.refresh);
      expect(secRefreshed.access).toBeTruthy();

      // resetPassword on deactivated user & googleLogin fallbacks (inactive + missing primaryCompany)
      const resetTok = await RbacService.generateResetTokenForUser({ companyId }, ownerCtx!, customWorker.user.id);
      await RbacService.updateStaffUser({ companyId }, ownerCtx!, customWorker.user.id, { is_active: false });
      await expect(
        AuthService.resetPassword({ token: resetTok.reset_token, new_password: 'NewPassword123!' })
      ).rejects.toThrow(BadRequestError);

      env.AUTH_ALLOW_GOOGLE_LOGIN = true;
      env.GOOGLE_CLIENT_ID = 'google-client-test';
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          aud: 'google-client-test',
          email_verified: true,
          email: 'w4new@x.com',
        }),
      } as never);
      try {
        await expect(AuthService.googleLogin({ id_token: 'valid-tok' })).rejects.toThrow(ForbiddenError);
        // Active user + primaryCompany=null fallback in googleLogin
        await RbacService.updateStaffUser({ companyId }, ownerCtx!, customWorker.user.id, { is_active: true });
        vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
        const gRes = await AuthService.googleLogin({ id_token: 'valid-tok' });
        expect(gRes.tokens.access).toBeTruthy();
      } finally {
        globalThis.fetch = origFetch;
      }

      // 4. ApprovalRulesService threshold branches + ApprovalsController HTTP/fallback branches
      await expect(
        ApprovalRulesService.upsertRule({ companyId }, { ...ownerCtx!, isOwner: false }, 'payment.record', {
          label: 'Denied',
          description: 'Denied',
          enabled: true,
          threshold_amount: 1000,
          required_permission: 'bills.approve',
          approver_role_slugs: ['owner'],
        })
      ).rejects.toThrow(ForbiddenError);
      await ApprovalRulesService.upsertRule({ companyId }, ownerCtx!, 'payment.record', {
        label: 'Payment Threshold',
        description: 'Require approval over threshold',
        enabled: true,
        threshold_amount: 1000,
        required_permission: 'bills.approve',
        approver_role_slugs: ['owner', 'admin'],
      });
      await ApprovalRulesService.upsertRule({ companyId }, ownerCtx!, 'payment.record', {
        label: 'Payment Threshold Updated',
        description: 'Updated rule',
        enabled: true,
        threshold_amount: 500,
        required_permission: 'bills.approve',
        approver_role_slugs: ['owner'],
      });
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'payment.record', 100)).required).toBe(false);
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'payment.record', 900)).required).toBe(true);
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'payment.record', 900, ownerCtx!)).required).toBe(false);
      await ApprovalRulesService.upsertRule({ companyId }, ownerCtx!, 'payment.record', {
        label: 'Disabled',
        description: 'Disabled',
        enabled: false,
        threshold_amount: null,
        required_permission: 'bills.approve',
        approver_role_slugs: ['owner'],
      });
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'payment.record', 900)).required).toBe(false);

      // Direct ApprovalsController actor fallback branches (req.user fallback + 'owner' default)
      const editSpy = vi.spyOn(ApprovalsService, 'editProposal').mockResolvedValue({ id: 'p1', status: 'draft' } as never);
      const approveSpy = vi.spyOn(ApprovalsService, 'approveAndExecute').mockResolvedValue({ id: 'p1', status: 'approved', executed_record_ids: [] } as never);
      const rejectSpy = vi.spyOn(ApprovalsService, 'rejectProposal').mockResolvedValue({ id: 'p1', status: 'rejected' } as never);
      const auditSpy = vi.spyOn(ApprovalsService, 'getAuditHistory').mockResolvedValue([] as never);

      const mockRes = () => {
        const res: { statusCode?: number; body?: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res } = {
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(b: unknown) {
            this.body = b;
            return this;
          },
        };
        return res;
      };
      await ApprovalsController.editProposal(
        { companyId, params: { id: 'p1' }, body: { version: 1, operations: [{ action_id: 'a1', action_code: 'RECORD_EXPENSE', amount: 10 }] }, user: { email: 'legacy@x.com', role: 'admin' } } as never,
        mockRes() as never
      );
      await ApprovalsController.editProposal(
        { companyId, params: { id: 'p1' }, body: { version: 1, operations: [{ action_id: 'a1', action_code: 'RECORD_EXPENSE', amount: 10 }] } } as never,
        mockRes() as never
      );
      await ApprovalsController.approveProposal(
        { companyId, params: { id: 'p1' }, body: { version: 1 }, user: { email: 'legacy@x.com', role: 'admin', user_id: 'u1' } } as never,
        mockRes() as never
      );
      await ApprovalsController.approveProposal(
        { companyId, params: { id: 'p1' }, body: { version: 1 } } as never,
        mockRes() as never
      );
      await ApprovalsController.rejectProposal(
        { companyId, params: { id: 'p1' }, user: { email: 'legacy@x.com', role: 'admin' } } as never,
        mockRes() as never
      );
      await ApprovalsController.rejectProposal(
        { companyId, params: { id: 'p1' }, body: { reason: 'No' } } as never,
        mockRes() as never
      );
      await ApprovalsController.getAudit(
        { companyId, params: { id: 'p1' } } as never,
        mockRes() as never
      );

      editSpy.mockRestore();
      approveSpy.mockRestore();
      rejectSpy.mockRestore();
      auditSpy.mockRestore();

      // 5. Remaining branch arms across ApprovalRulesService, RbacService.updateSecuritySettings & AuthService
      // ApprovalRulesService listRules empty seed + existing + non-owner approver vs non-approver + undefined threshold_amount
      await ApprovalRulesService.listRules({ companyId: 'fresh-rules-co' });
      await ApprovalRulesService.listRules({ companyId: 'fresh-rules-co' });
      await ApprovalRulesService.upsertRule({ companyId }, ownerCtx!, 'inventory.adjust', {
        label: 'Inventory Adjust',
        description: 'Needs admin',
        enabled: true,
        required_permission: 'inventory.edit',
        approver_role_slugs: ['admin'],
      });
      const adminActor = { ...ownerCtx!, isOwner: false, roleSlugs: ['admin'] };
      const workerActor = { ...ownerCtx!, isOwner: false, roleSlugs: ['worker'] };
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'inventory.adjust', null, adminActor)).required).toBe(false);
      expect((await ApprovalRulesService.requiresApprovalForAction({ companyId }, 'inventory.adjust', 500, workerActor)).required).toBe(true);

      // RbacService.updateSecuritySettings with all fields present then empty patch
      await RbacService.updateSecuritySettings({ companyId }, ownerCtx!, {
        permission_combination_mode: 'intersection',
        require_2fa_for_owners: true,
        require_2fa_for_all: false,
        max_failed_login_attempts: 4,
        lockout_duration_minutes: 10,
        session_idle_timeout_minutes: 240,
      });
      await RbacService.updateSecuritySettings({ companyId }, ownerCtx!, {});

      // AuthService fallbacks when primaryCompany is null & user has no company_id / invalid 2FA / getMe null company
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
      await expect(AuthService.login({ identifier: 'missing@none.com', password: 'Password123!' })).rejects.toThrow(
        UnauthorizedError
      );

      const orphanHash = hashPassword('Password123!');
      const orphanId = new ObjectId();
      await db.collection('user').insertOne({
        _id: orphanId,
        email: 'orphan@x.com',
        password: orphanHash,
        role: 'worker',
        is_active: true,
        token_version: 1,
      });
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
      const orphanLogin = await AuthService.login({ identifier: 'orphan@x.com', password: 'Password123!' });
      expect(orphanLogin.tokens.access).toBeTruthy();

      // Wrong password & resetPassword when both user.company_id and primaryCompany are missing
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
      await expect(AuthService.login({ identifier: 'orphan@x.com', password: 'WrongPassword!' })).rejects.toThrow(
        UnauthorizedError
      );
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
      await AuthService.forgotPassword({ identifier: 'orphan@x.com' });

      // getMe when company not found & user has no two_factor_enabled
      const fakeCtx: EffectiveAuthContext = {
        ...ownerCtx!,
        userId: orphanId.toString(),
        companyId: 'nonexistent-comp-id',
      };
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce(null);
      const orphanMe = await AuthService.getMe(fakeCtx);
      expect(orphanMe.company).toBeNull();

      // 2FA failure branch on login
      const tfaRes = await AuthService.setupTwoFactor(ownerCtx!);
      await AuthService.enableTwoFactor(ownerCtx!, generateTotpCode(tfaRes.secret));
      await expect(
        AuthService.login({ identifier: 'owner4@x.com', password: 'Password123!', totp_code: '000000' })
      ).rejects.toThrow(UnauthorizedError);
      await AuthService.disableTwoFactor(ownerCtx!, generateTotpCode(tfaRes.secret));
      expect((await AuthService.disableTwoFactor(ownerCtx!, '000000')).enabled).toBe(false);

      // AuthService.logout without sessionId & AuthService.getMe without user row / partial company defaults
      await AuthService.logout({ ...ownerCtx!, sessionId: undefined });
      const partialCompId = 'partial-comp-' + Date.now();
      await db.collection('company').insertOne({
        company_id: partialCompId,
        name: 'Partial Co',
      });
      vi.spyOn(RbacRepository, 'getPrimaryCompany').mockResolvedValueOnce({
        company_id: partialCompId,
        name: 'Minimal Co',
      } as never);
      const partialMe = await AuthService.getMe({
        ...ownerCtx!,
        username: undefined,
        userId: new ObjectId().toString(),
        companyId: partialCompId,
      });
      expect(partialMe.company?.timezone).toBe('Asia/Kolkata');
      expect(partialMe.user.two_factor_enabled).toBe(false);
      await AuthService.setupTwoFactor({ ...ownerCtx!, companyName: '' });

      // RbacService.createRole & updateRole uncovered guards
      await expect(
        RbacService.createRole({ companyId }, ownerCtx!, { name: '!!!', permissions: ['bills.view'] })
      ).rejects.toThrow(ValidationError);
      const dupSlugRole = await RbacService.createRole({ companyId }, ownerCtx!, {
        name: 'Admin',
        permissions: ['bills.view'],
      });
      expect(dupSlugRole.slug).toContain('admin_');
      const nonOwnerRoleActor: EffectiveAuthContext = {
        ...ownerCtx!,
        isOwner: false,
        roleSlugs: [dupSlugRole.slug],
        permissions: new Set(['bills.view']),
      };
      await expect(
        RbacService.createRole({ companyId }, nonOwnerRoleActor, { name: 'Esc', permissions: ['users.delete'] })
      ).rejects.toThrow(ForbiddenError);
      await expect(
        RbacService.updateRole({ companyId }, ownerCtx!, 'no-such-role', { name: 'X' })
      ).rejects.toThrow(NotFoundError);
      await expect(
        RbacService.updateRole({ companyId }, nonOwnerRoleActor, dupSlugRole.id, { name: 'SelfEdit' })
      ).rejects.toThrow(ForbiddenError);
      const customRole2 = await RbacService.createRole({ companyId }, ownerCtx!, {
        name: 'Custom Role 2',
        permissions: ['bills.view'],
      });
      await expect(
        RbacService.updateRole({ companyId }, nonOwnerRoleActor, customRole2.id, { permissions: ['users.delete'] })
      ).rejects.toThrow(ForbiddenError);
      await RbacService.updateRole({ companyId }, ownerCtx!, customRole2.id, {
        name: 'Custom Role 2 Renamed',
      });
    } finally {
      env.AUTH_ALLOW_GOOGLE_LOGIN = prevAllowGoogle;
      env.GOOGLE_CLIENT_ID = prevGoogleId;
      env.EMAIL_HOST_USER = prevEmailUser;
      env.EMAIL_HOST_PASSWORD = prevEmailPass;
    }
  });
});

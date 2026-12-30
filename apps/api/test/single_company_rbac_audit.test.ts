import crypto from 'node:crypto';
import os from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import request from 'supertest';
import { ALL_PERMISSION_KEYS, DEFAULT_ROLE_DEFINITIONS } from '@insightloop/shared';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closePostgres, connectPostgres, withSystemBypassRls } from '../src/db/postgres.js';
import { PgAuthRepository } from '../src/db/pg/tenants.pg.js';
import { bills, companySequences, financialJournalEntries, financialJournalLines, whatsappConnections } from '../src/db/schema/index.js';
import { resetAuthRateLimits, resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { hashPasswordAsync } from '../src/utils/crypto.js';
import { generateTotpCode } from '../src/utils/totp.js';
import { runSingleCompanyMigration } from '../../../scripts/migration/single_company_transform.js';

const PG_TEST_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

async function cleanPgDatabase(): Promise<void> {
  const adminCandidates = [
    process.env.TEST_PG_ADMIN_URL,
    `postgresql://${os.userInfo().username}@127.0.0.1:5432/insightloop_test`,
    'postgresql://postgres:postgres@127.0.0.1:5432/insightloop_test',
  ].filter(Boolean) as string[];
  for (const url of adminCandidates) {
    const adminSql = postgres(url, { max: 1 });
    try {
      await adminSql.unsafe('TRUNCATE TABLE audit_logs CASCADE');
      break;
    } catch {
      // try next admin candidate
    } finally {
      await adminSql.end({ timeout: 2 });
    }
  }
  await withSystemBypassRls(async (tx) => {
    await tx.execute(sql`DELETE FROM approval_rules`);
    await tx.execute(sql`DELETE FROM login_history`);
    await tx.execute(sql`DELETE FROM password_reset_tokens`);
    await tx.execute(sql`DELETE FROM user_sessions`);
    await tx.execute(sql`DELETE FROM user_roles`);
    await tx.execute(sql`DELETE FROM roles`);
    await tx.execute(sql`DELETE FROM system_settings`);
    await tx.execute(sql`DELETE FROM whatsapp_assistant_logs`);
    await tx.execute(sql`DELETE FROM whatsapp_outbox_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_admin_users`);
    await tx.execute(sql`DELETE FROM whatsapp_automation_rules`);
    await tx.execute(sql`DELETE FROM whatsapp_templates`);
    await tx.execute(sql`DELETE FROM whatsapp_processing_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_webhook_events`);
    await tx.execute(sql`DELETE FROM whatsapp_messages`);
    await tx.execute(sql`DELETE FROM whatsapp_conversations`);
    await tx.execute(sql`DELETE FROM whatsapp_contacts`);
    await tx.execute(sql`DELETE FROM whatsapp_connections`);
    await tx.execute(sql`DELETE FROM business_notes`);
    await tx.execute(sql`DELETE FROM business_action_logs`);
    await tx.execute(sql`DELETE FROM business_action_executions`);
    await tx.execute(sql`DELETE FROM business_action_proposals`);
    await tx.execute(sql`DELETE FROM financial_journal_lines`);
    await tx.execute(sql`DELETE FROM financial_journal_entries`);
    await tx.execute(sql`DELETE FROM pay_records`);
    await tx.execute(sql`DELETE FROM stock_movements`);
    await tx.execute(sql`DELETE FROM material_assignments`);
    await tx.execute(sql`DELETE FROM bill_shipments`);
    await tx.execute(sql`DELETE FROM bill_costs`);
    await tx.execute(sql`DELETE FROM bill_payments`);
    await tx.execute(sql`DELETE FROM bill_line_items`);
    await tx.execute(sql`DELETE FROM bills`);
    await tx.execute(sql`DELETE FROM inventory_items`);
    await tx.execute(sql`DELETE FROM warehouses`);
    await tx.execute(sql`DELETE FROM workers`);
    await tx.execute(sql`DELETE FROM company_sequences`);
    await tx.execute(sql`DELETE FROM company_memberships`);
    await tx.execute(sql`DELETE FROM users`);
    await tx.execute(sql`DELETE FROM companies`);
  });
}

async function bootstrapOwner(overrides: { setupToken?: string } = {}) {
  const res = await request(app).post('/api/v1/auth/setup/bootstrap').send({
    owner_name: 'Vikram Jute Owner',
    owner_email: 'owner@shivshambhujute.com',
    owner_username: 'vikram_owner',
    password: 'OwnerPass123!',
    company_name: 'Shiv Shambhu Jute',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    financial_year_start_month: 4,
    ...(overrides.setupToken ? { setup_token: overrides.setupToken } : {}),
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.tokens.access as string,
    refresh: res.body.tokens.refresh as string,
    owner: res.body.user as { id: string; email: string; company_id: string },
  };
}

describe('Single-Company Private ERP: Auth, Granular RBAC, Anti-Escalation, Audit, Approvals, CAS & Migration', () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevBackend = env.DB_BACKEND;
  const prevBootstrapToken = process.env.BOOTSTRAP_SETUP_TOKEN;

  beforeAll(async () => {
    process.env.DATABASE_URL = PG_TEST_URL;
    env.DATABASE_URL = PG_TEST_URL;
    env.DB_BACKEND = 'postgres';
    await connectPostgres();
  });

  beforeEach(async () => {
    resetAuthRateLimits();
    resetGenericRateLimits();
    delete process.env.BOOTSTRAP_SETUP_TOKEN;
    await cleanPgDatabase();
    env.DB_BACKEND = 'postgres';
  });

  afterEach(() => {
    if (prevBootstrapToken === undefined) delete process.env.BOOTSTRAP_SETUP_TOKEN;
    else process.env.BOOTSTRAP_SETUP_TOKEN = prevBootstrapToken;
  });

  afterAll(async () => {
    await cleanPgDatabase();
    await closePostgres();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    env.DB_BACKEND = prevBackend;
  });

  it('enforces secure setup bootstrap token, disables public signup, supports email/username login, forced password change, lockout, recovery, logout-all & 2FA', async () => {
    process.env.BOOTSTRAP_SETUP_TOKEN = 'secret-boot-key-99';

    // Public signup is permanently disabled
    const signupRes = await request(app).post('/api/v1/auth/signup').send({
      name: 'Public',
      email: 'public@test.com',
      password: 'Password123!',
      company_name: 'Fake Corp',
    });
    expect(signupRes.status).toBe(403);
    expect(signupRes.body.code).toBe('PUBLIC_SIGNUP_DISABLED');

    // Missing or invalid bootstrap token rejected
    const badBoot = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Vikram',
      owner_email: 'owner@shivshambhujute.com',
      password: 'OwnerPass123!',
      company_name: 'Shiv Shambhu Jute',
      setup_token: 'wrong-token',
    });
    expect(badBoot.status).toBe(403);
    expect(badBoot.body.code).toBe('INVALID_SETUP_TOKEN');

    // Valid bootstrap succeeds and locks endpoint permanently
    const { token: ownerToken, owner } = await bootstrapOwner({ setupToken: 'secret-boot-key-99' });

    const secondBoot = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Second',
      owner_email: 'second@shivshambhujute.com',
      password: 'OwnerPass123!',
      company_name: 'Shiv Shambhu Jute',
      setup_token: 'secret-boot-key-99',
    });
    expect(secondBoot.status).toBe(403);
    expect(secondBoot.body.code).toBe('SETUP_ALREADY_COMPLETED');

    // Configure strict lockout threshold = 3 failed attempts
    const secRes = await request(app)
      .put('/api/v1/roles/security-settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ max_failed_login_attempts: 3, lockout_duration_minutes: 15 });
    expect(secRes.status).toBe(200);

    // Fetch roles & provision staff account with must_change_password = true
    const rolesRes = await request(app).get('/api/v1/roles').set('Authorization', `Bearer ${ownerToken}`);
    expect(rolesRes.status).toBe(200);
    const accountantRoleId = (rolesRes.body as Array<{ id: string; slug: string }>).find(
      (r) => r.slug === 'accountant'
    )!.id;

    const createStaff = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Anita Accountant',
        email: 'anita@shivshambhujute.com',
        username: 'anita_acc',
        initial_password: 'TempPass123!',
        role_ids: [accountantRoleId],
        must_change_password: true,
      });
    expect(createStaff.status).toBe(201);
    const staffId = createStaff.body.user.id as string;

    // Login using username
    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'anita_acc',
      password: 'TempPass123!',
    });
    expect(staffLogin.status).toBe(200);
    expect(staffLogin.body.user.must_change_password).toBe(true);
    const tempToken = staffLogin.body.tokens.access as string;

    // Blocked from business routes until password change
    const blockedReq = await request(app)
      .get('/api/v1/bills')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(blockedReq.status).toBe(403);
    expect(blockedReq.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Change password lifts gate and issues fresh session
    const changePass = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${tempToken}`)
      .send({ current_password: 'TempPass123!', new_password: 'AnitaStrong123!' });
    expect(changePass.status).toBe(200);
    const anitaToken = changePass.body.tokens.access as string;

    const allowedAfterChange = await request(app)
      .get('/api/v1/bills')
      .set('Authorization', `Bearer ${anitaToken}`);
    expect(allowedAfterChange.status).toBe(200);

    // 3 failed logins lock account (3rd failure returns 423 Locked, 4th stays 423)
    const f1 = await request(app).post('/api/v1/auth/login').send({ identifier: 'anita_acc', password: 'Wrong1!' });
    expect(f1.status).toBe(401);
    const f2 = await request(app).post('/api/v1/auth/login').send({ identifier: 'anita_acc', password: 'Wrong2!' });
    expect(f2.status).toBe(401);
    const f3 = await request(app).post('/api/v1/auth/login').send({ identifier: 'anita_acc', password: 'Wrong3!' });
    expect(f3.status).toBe(423);

    // Recovery via Owner-issued reset token clears lock and resets password
    const resetInit = await request(app)
      .post(`/api/v1/users/${staffId}/reset-password`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(resetInit.status).toBe(200);
    expect(resetInit.body.reset_token).toBeTruthy();

    const resetDone = await request(app).post('/api/v1/auth/reset-password').send({
      token: resetInit.body.reset_token,
      new_password: 'RecoveredPass123!',
    });
    expect(resetDone.status).toBe(200);

    const postResetLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'anita@shivshambhujute.com',
      password: 'RecoveredPass123!',
    });
    expect(postResetLogin.status).toBe(200);
    const recoverToken = postResetLogin.body.tokens.access as string;

    // Logout-all revokes existing tokens immediately
    const logoutAllRes = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${recoverToken}`);
    expect(logoutAllRes.status).toBe(200);

    const deniedAfterLogoutAll = await request(app)
      .get('/api/v1/bills')
      .set('Authorization', `Bearer ${recoverToken}`);
    expect(deniedAfterLogoutAll.status).toBe(401);

    // Owner 2FA setup -> enable -> enforce on login -> disable
    const setup2fa = await request(app)
      .post('/api/v1/auth/2fa/setup')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(setup2fa.status).toBe(200);
    const totpSecret = setup2fa.body.secret as string;
    const validTotp = generateTotpCode(totpSecret);

    const enable2fa = await request(app)
      .post('/api/v1/auth/2fa/enable')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ code: validTotp });
    expect(enable2fa.status).toBe(200);
    expect(Array.isArray(enable2fa.body.recovery_codes)).toBe(true);

    const loginNoCode = await request(app).post('/api/v1/auth/login').send({
      identifier: owner.email,
      password: 'OwnerPass123!',
    });
    expect(loginNoCode.status).toBe(401);
    expect(loginNoCode.body.code).toBe('TWO_FACTOR_REQUIRED');

    const loginWithCode = await request(app).post('/api/v1/auth/login').send({
      identifier: owner.email,
      password: 'OwnerPass123!',
      totp_code: generateTotpCode(totpSecret),
    });
    expect(loginWithCode.status).toBe(200);

    const disable2fa = await request(app)
      .post('/api/v1/auth/2fa/disable')
      .set('Authorization', `Bearer ${loginWithCode.body.tokens.access}`)
      .send({ code: generateTotpCode(totpSecret) });
    expect(disable2fa.status).toBe(200);
    expect(disable2fa.body.enabled).toBe(false);

    // Deactivation revokes access immediately without waiting for JWT expiry
    const freshAnita = await request(app).post('/api/v1/auth/login').send({
      identifier: 'anita_acc',
      password: 'RecoveredPass123!',
    });
    const anitaLiveToken = freshAnita.body.tokens.access as string;

    const deactRes = await request(app)
      .post(`/api/v1/users/${staffId}/deactivate`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(deactRes.status).toBe(200);

    const deniedDeact = await request(app)
      .get('/api/v1/bills')
      .set('Authorization', `Bearer ${anitaLiveToken}`);
    expect(deniedDeact.status).toBe(401);
  });

  it('enforces granular RBAC across default and custom roles, multi-role union/intersection, redaction, anti-escalation & immediate permission revocation', async () => {
    const { token: ownerToken, owner } = await bootstrapOwner();

    const rolesRes = await request(app).get('/api/v1/roles').set('Authorization', `Bearer ${ownerToken}`);
    const roleList = rolesRes.body as Array<{ id: string; slug: string }>;
    const roleId = (slug: string) => roleList.find((r) => r.slug === slug)!.id;

    // Seed sample inventory & bill as Owner
    const rawSeed = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Raw Jute Fiber', unit: 'kg', quantity: 500, cost_price: 85 });
    expect(rawSeed.status).toBe(201);

    const billSeed = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        buyer: { name: 'Bengal Mills', phone: '9830000001' },
        products: [{ name: 'Hessian Sack', quantity: 20, rate: 150 }],
      });
    expect(billSeed.status).toBe(201);

    // Provision Admin, Accountant, Worker
    const createStaff = async (email: string, roles: string[]) => {
      const created = await request(app)
        .post('/api/v1/users')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          name: email.split('@')[0],
          email,
          initial_password: 'StaffPass123!',
          role_ids: roles,
          must_change_password: false,
        });
      expect(created.status).toBe(201);
      const login = await request(app).post('/api/v1/auth/login').send({
        identifier: email,
        password: 'StaffPass123!',
      });
      expect(login.status).toBe(200);
      return {
        id: created.body.user.id as string,
        token: login.body.tokens.access as string,
      };
    };

    const admin = await createStaff('admin@shivshambhujute.com', [roleId('admin')]);
    const accountant = await createStaff('acc@shivshambhujute.com', [roleId('accountant')]);
    const worker = await createStaff('worker@shivshambhujute.com', [roleId('worker')]);

    // Worker: can view inventory (with pricing redacted!) & dashboard (financials redacted!), denied bills/ledger/users/audit
    const workerInv = await request(app).get('/api/v1/inventory/raw').set('Authorization', `Bearer ${worker.token}`);
    expect(workerInv.status).toBe(200);
    expect(workerInv.body[0].pricing_restricted).toBe(true);
    expect(workerInv.body[0].cost_price).toBeNull();

    const workerDash = await request(app).get('/api/v1/dashboard/overview').set('Authorization', `Bearer ${worker.token}`);
    expect(workerDash.status).toBe(200);
    expect(workerDash.body.financial_restricted).toBe(true);
    expect(workerDash.body.total_revenue).toBeNull();

    expect((await request(app).post('/api/v1/inventory/raw').set('Authorization', `Bearer ${worker.token}`).send({ name: 'X', unit: 'kg', quantity: 1 })).status).toBe(403);
    expect((await request(app).post('/api/v1/bills/pakka').set('Authorization', `Bearer ${worker.token}`).send({ buyer: { name: 'X', phone: '9000000000' }, products: [{ name: 'A', quantity: 1, rate: 10 }] })).status).toBe(403);
    expect((await request(app).get(`/api/v1/bills/${billSeed.body.id}/profit-preview`).set('Authorization', `Bearer ${worker.token}`)).status).toBe(403);
    expect((await request(app).get('/api/v1/ledger/entries').set('Authorization', `Bearer ${worker.token}`)).status).toBe(403);
    expect((await request(app).get('/api/v1/users').set('Authorization', `Bearer ${worker.token}`)).status).toBe(403);
    expect((await request(app).get('/api/v1/audit-logs').set('Authorization', `Bearer ${worker.token}`)).status).toBe(403);

    // Accountant: allowed bills/ledger/audit_logs/export, denied users.create & roles.create
    expect((await request(app).get('/api/v1/ledger/entries').set('Authorization', `Bearer ${accountant.token}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/audit-logs').set('Authorization', `Bearer ${accountant.token}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/bills/${billSeed.body.id}/pdf`).set('Authorization', `Bearer ${accountant.token}`)).status).toBe(200);
    expect((await request(app).post('/api/v1/roles').set('Authorization', `Bearer ${accountant.token}`).send({ name: 'Rogue', permissions: ['users.create'] })).status).toBe(403);

    // Anti-escalation: Admin cannot assign Owner role or grant permissions Admin lacks
    const adminAssignOwner = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Rogue Owner',
        email: 'rogue@shivshambhujute.com',
        initial_password: 'StaffPass123!',
        role_ids: [roleId('owner')],
        must_change_password: false,
      });
    expect(adminAssignOwner.status).toBe(403);

    // Admin cannot create a custom role holding permissions Admin doesn't have (e.g., roles.delete)
    const adminEscalateRole = await request(app)
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Super Admin Clone', permissions: ['roles.delete', 'settings.edit'] });
    expect(adminEscalateRole.status).toBe(403);

    // Last active Owner / self protection: Owner cannot deactivate or demote themselves
    const deactLastOwner = await request(app)
      .post(`/api/v1/users/${owner.id}/deactivate`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(deactLastOwner.status).toBe(403);

    const demoteLastOwner = await request(app)
      .patch(`/api/v1/users/${owner.id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ role_ids: [roleId('admin')] });
    expect(demoteLastOwner.status).toBe(403);

    // Admin cannot deactivate an Owner account
    const adminDeactOwner = await request(app)
      .post(`/api/v1/users/${owner.id}/deactivate`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(adminDeactOwner.status).toBe(403);

    // Admin cannot self-modify their own role assignment
    const selfModify = await request(app)
      .patch(`/api/v1/users/${admin.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ role_ids: [roleId('admin'), roleId('accountant')] });
    expect(selfModify.status).toBe(403);

    // Custom role + multi-role union vs intersection + role deletion guard + immediate revocation
    const roleA = await request(app)
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Stock Reader', permissions: ['inventory.view', 'warehouses.view'] });
    expect(roleA.status).toBe(201);

    const roleB = await request(app)
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Stock Editor', permissions: ['inventory.edit', 'inventory.create'] });
    expect(roleB.status).toBe(201);

    const multiUser = await createStaff('multi@shivshambhujute.com', [roleA.body.id, roleB.body.id]);

    // Union default: multiUser gets BOTH inventory.view AND inventory.create
    expect((await request(app).get('/api/v1/inventory/raw').set('Authorization', `Bearer ${multiUser.token}`)).status).toBe(200);
    expect((await request(app).post('/api/v1/inventory/raw').set('Authorization', `Bearer ${multiUser.token}`).send({ name: 'Union Cord', unit: 'kg', quantity: 10 })).status).toBe(201);

    // Owner switches combination mode to intersection -> neither inventory.view nor inventory.create is in BOTH roleA and roleB -> immediate 403
    const switchIntersect = await request(app)
      .put('/api/v1/roles/security-settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ permission_combination_mode: 'intersection' });
    expect(switchIntersect.status).toBe(200);

    expect((await request(app).get('/api/v1/inventory/raw').set('Authorization', `Bearer ${multiUser.token}`)).status).toBe(403);

    // Switch back to union and immediately revoke permissions from roleB without re-login
    await request(app)
      .put('/api/v1/roles/security-settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ permission_combination_mode: 'union' });

    const stripPerm = await request(app)
      .patch(`/api/v1/roles/${roleB.body.id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ permissions: [] });
    expect(stripPerm.status).toBe(200);

    expect((await request(app).post('/api/v1/inventory/raw').set('Authorization', `Bearer ${multiUser.token}`).send({ name: 'Blocked Cord', unit: 'kg', quantity: 5 })).status).toBe(403);

    // Deleting a role with assigned users warns with 409 unless reassign_role_id or force is passed
    const delWarn = await request(app)
      .delete(`/api/v1/roles/${roleB.body.id}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(delWarn.status).toBe(409);
    expect(delWarn.body.code).toBe('ROLE_HAS_ASSIGNED_USERS');

    const delReassign = await request(app)
      .delete(`/api/v1/roles/${roleB.body.id}?reassign_role_id=${roleId('worker')}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(delReassign.status).toBe(200);
    const rolesAfterDelete = await request(app).get('/api/v1/roles').set('Authorization', `Bearer ${ownerToken}`);
    expect((rolesAfterDelete.body as Array<{ id: string }>).some((r) => r.id === roleB.body.id)).toBe(false);
  });

  it('enforces append-only immutable audit logs (API 405 + PG trigger/revoke), configurable approval rules, optimistic CAS & single-company migration', async () => {
    const { token: ownerToken } = await bootstrapOwner();

    // 1. Audit log API rejects all writes (405) & redacts sensitive values
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const mRes = await request(app)[method]('/api/v1/audit-logs').set('Authorization', `Bearer ${ownerToken}`).send({});
      expect(mRes.status).toBe(405);
    }

    const auditRes = await request(app).get('/api/v1/audit-logs').set('Authorization', `Bearer ${ownerToken}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.items.length).toBeGreaterThanOrEqual(1);
    expect(auditRes.body.items.some((a: { action: string }) => a.action === 'SYSTEM_BOOTSTRAP')).toBe(true);

    // Direct PostgreSQL UPDATE / DELETE on audit_logs fails via REVOKE + BEFORE trigger
    await expect(
      withSystemBypassRls((tx) => tx.execute(sql`UPDATE audit_logs SET action = 'TAMPERED'`))
    ).rejects.toBeTruthy();
    await expect(
      withSystemBypassRls((tx) => tx.execute(sql`DELETE FROM audit_logs`))
    ).rejects.toBeTruthy();

    // 2. Configurable LARGE_INVOICE approval rule enforced across direct REST POST /bills/pakka
    const ruleUpd = await request(app)
      .put('/api/v1/business-actions/rules/LARGE_INVOICE')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        action_type: 'LARGE_INVOICE',
        label: 'Large Invoice Approval',
        description: 'Require approval above 50,000',
        enabled: true,
        threshold_amount: 50000,
        required_permission: 'invoices.approve',
        approver_role_slugs: ['owner'],
      });
    expect(ruleUpd.status).toBe(200);

    // Provision an Accountant (has invoices.create, lacks owner approver role)
    const rolesForApproval = await request(app).get('/api/v1/roles').set('Authorization', `Bearer ${ownerToken}`);
    const accRoleId = (rolesForApproval.body as Array<{ id: string; slug: string }>).find((r) => r.slug === 'accountant')!.id;
    const accCreate = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Approval Tester Accountant',
        email: 'appr-acc@shivshambhujute.com',
        initial_password: 'StaffPass123!',
        role_ids: [accRoleId],
        must_change_password: false,
      });
    expect(accCreate.status).toBe(201);
    const accLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'appr-acc@shivshambhujute.com',
      password: 'StaffPass123!',
    });
    const accToken = accLogin.body.tokens.access as string;

    const largePakka = await request(app)
      .post('/api/v1/bills/pakka')
      .set('Authorization', `Bearer ${accToken}`)
      .send({
        buyer: { name: 'Big Buyer Ltd', phone: '9800000002', gst_number: '19AAAAA0000A1Z5' },
        gst_number: '19AAAAA0000A1Z5',
        gst_percentage: 18,
        products: [{ name: 'Jute Sacking', quantity: 1000, rate: 100 }],
      });
    expect(largePakka.status).toBe(202);
    expect(largePakka.body.status).toBe('PENDING_APPROVAL');
    const proposalId = largePakka.body.proposal_id as string;

    // Accountant cannot approve their own queued large invoice
    const accApprove = await request(app)
      .post(`/api/v1/business-actions/${proposalId}/approve`)
      .set('Authorization', `Bearer ${accToken}`)
      .send({ version: 1 });
    expect(accApprove.status).toBe(403);

    const approveRes = await request(app)
      .post(`/api/v1/business-actions/${proposalId}/approve`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ version: 1 });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('EXECUTED');

    // 3. Optimistic CAS conflict on stale bill version & preserving payment history on delete
    const smallBill = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        buyer: { name: 'Small Buyer', phone: '9811111111' },
        products: [{ name: 'Twine', quantity: 5, rate: 100 }],
        payments: [{ amount: 200, notes: 'Advance' }],
      });
    expect(smallBill.status).toBe(201);
    const billId = smallBill.body.id as string;

    const update1 = await request(app)
      .put(`/api/v1/bills/${billId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ version: 1, buyer: { name: 'Small Buyer Updated', phone: '9811111111' } });
    expect(update1.status).toBe(200);
    expect(update1.body.version).toBe(2);

    const staleUpdate = await request(app)
      .put(`/api/v1/bills/${billId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ version: 1, buyer: { name: 'Stale Overwrite', phone: '9811111111' } });
    expect(staleUpdate.status).toBe(409);
    expect(staleUpdate.body.code).toBe('STALE_WRITE_CONFLICT');

    // Hard-deleting a bill with recorded payments is rejected
    const deleteBlocked = await request(app)
      .delete(`/api/v1/bills/${billId}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(deleteBlocked.status).toBe(400);

    // 4. Single-company migration script transforms legacy multi-company data cleanly & idempotently
    await cleanPgDatabase();
    const shivId = crypto.randomUUID();
    const shivOid = await PgAuthRepository.createCompany({
      company_id: shivId,
      name: 'Shiv Shambhu Jute',
      email: 'legacy@shivshambhujute.com',
      gst_number: '19AABCS1234Z1Z5',
    });
    const shivUserOid = await PgAuthRepository.createUser({
      name: 'Legacy Owner',
      email: 'legacy-owner@shivshambhujute.com',
      password: await hashPasswordAsync('LegacyPass123!'),
      company: shivOid,
      company_id: shivId,
      role: 'owner',
    });
    expect(shivUserOid).toBeTruthy();

    const otherId = crypto.randomUUID();
    const otherOid = await PgAuthRepository.createCompany({
      company_id: otherId,
      name: 'Old Unrelated SaaS Org',
      email: 'other@saas.example.com',
    });
    await PgAuthRepository.createUser({
      name: 'Other Org User',
      email: 'user@saas.example.com',
      password: await hashPasswordAsync('LegacyPass123!'),
      company: otherOid,
      company_id: otherId,
      role: 'owner',
    });

    await withSystemBypassRls(async (tx) => {
      await tx.insert(bills).values({
        companyId: shivOid.toString(),
        billType: 'pakka',
        invoiceNumber: 'INV-2026-0001',
        buyerName: 'Historical Customer',
        grandTotal: '1500.00',
        totalPaid: '1500.00',
      });
      await tx.insert(companySequences).values({
        companyId: shivOid.toString(),
        sequenceKey: 'pakka_invoice',
        currentValue: 42,
      });
      const jgUuid = crypto.randomUUID();
      const [je] = await tx
        .insert(financialJournalEntries)
        .values({
          companyId: shivOid.toString(),
          journalGroupId: jgUuid,
          idempotencyKey: 'hist-idem-1',
          eventDate: new Date(),
          classification: 'INVOICE_RECEIPT',
          linesJson: [
            { account_type: 'CASH_BANK', account_label: 'Bank', debit: 1500, credit: 0 },
            { account_type: 'CUSTOMER_RECEIVABLE', account_label: 'AR', debit: 0, credit: 1500 },
          ],
          totalDebit: '1500.00',
          totalCredit: '1500.00',
          sourceType: 'bill',
          sourceId: 'hist-1',
          createdBy: 'legacy',
        })
        .returning({ id: financialJournalEntries.id });
      await tx.insert(financialJournalLines).values([
        {
          companyId: shivOid.toString(),
          entryId: je.id,
          journalGroupId: jgUuid,
          lineIndex: 0,
          accountCode: 'CASH_BANK',
          accountName: 'Bank',
          debit: '1500.00',
          credit: '0.00',
        },
        {
          companyId: shivOid.toString(),
          entryId: je.id,
          journalGroupId: jgUuid,
          lineIndex: 1,
          accountCode: 'CUSTOMER_RECEIVABLE',
          accountName: 'AR',
          debit: '0.00',
          credit: '1500.00',
        },
      ]);
      await tx.insert(whatsappConnections).values({
        companyId: shivOid.toString(),
        provider: 'meta',
        onboardingMode: 'manual',
        wabaId: 'waba-shiv-1',
        phoneNumberId: 'pn-shiv-1',
        displayNumber: '919830000000',
        encryptedAccessToken: 'enc-token-xyz',
        permissions: ['whatsapp_business_messaging'],
        isOfficialBusinessAccount: false,
        connectedBy: 'legacy-owner@shivshambhujute.com',
        status: 'CONNECTED',
      });
    });

    const dryReport = await runSingleCompanyMigration({ dryRun: true });
    expect(dryReport.totalCompaniesFound).toBe(2);
    expect(dryReport.primaryCompanyName).toBe('Shiv Shambhu Jute');

    const report = await runSingleCompanyMigration({ dryRun: false });
    expect(report.primaryCompanyId).toBe(shivOid.toString());
    expect(report.rolesSeeded).toEqual(DEFAULT_ROLE_DEFINITIONS.map((r) => r.slug));
    expect(report.usersDeactivatedFromOtherCompanies).toBe(1);
    expect(report.otherCompaniesDisposition[0].action).toBe('retained_non_primary');
    expect(report.verification.billsCount).toBe(1);
    expect(report.verification.unbalancedJournals).toBe(0);
    expect(report.verification.sequencesCount).toBe(1);
    expect(report.verification.whatsappConnectionsCount).toBe(1);

    // Re-running migration is idempotent and login succeeds for legacy Shiv Shambhu Jute owner
    const report2 = await runSingleCompanyMigration({ dryRun: false });
    expect(report2.rolesSeeded).toEqual(report.rolesSeeded);

    const legacyLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'legacy-owner@shivshambhujute.com',
      password: 'LegacyPass123!',
    });
    expect(legacyLogin.status).toBe(200);
    expect(legacyLogin.body.user.company_name).toBe('Shiv Shambhu Jute');
    expect(legacyLogin.body.user.permissions.length).toBe(ALL_PERMISSION_KEYS.length);

    const deactivatedOtherLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'user@saas.example.com',
      password: 'LegacyPass123!',
    });
    expect(deactivatedOtherLogin.status).toBe(403);
  });
});

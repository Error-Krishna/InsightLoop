import crypto from 'node:crypto';
import type {
  BootstrapSetupInput,
  ChangePasswordInput,
  ForgotPasswordInput,
  GoogleLoginInput,
  LoginInput,
  ResetPasswordInput,
  UserRole,
} from '@insightloop/shared';
import { env } from '../../config/env.js';
import type { EffectiveAuthContext } from '../../types/express.js';
import {
  hashPasswordAsync,
  needsPasswordRehash,
  verifyPasswordAsync,
} from '../../utils/crypto.js';
import {
  BadGatewayError,
  BadRequestError,
  ForbiddenError,
  LockedError,
  UnauthorizedError,
} from '../../utils/errors.js';
import { generateTokens, verifyToken } from '../../utils/jwt.js';
import { logger } from '../../utils/logger.js';
import { decryptSecret, encryptSecret } from '../../utils/tokenCrypto.js';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../../utils/totp.js';
import { AuditService } from '../audit/audit.service.js';
import { sendMailSmtp } from '../contact/contact.service.js';
import { RbacRepository } from '../rbac/rbac.repository.js';
import { RbacService } from '../rbac/rbac.service.js';
import { AuthRepository } from './auth.repository.js';

export interface AuthRequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  setupTokenHeader?: string | null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeStrEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseRefreshExpiryMs(): number {
  const raw = (env.JWT_REFRESH_EXPIRES_IN || '7d').trim();
  const match = /^(\d+)([smhd])$/i.exec(raw);
  if (!match) return 7 * 24 * 60 * 60 * 1000;
  const num = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  return num * mult;
}

function getTotpEncryptionKey(): string {
  return (env.META_TOKEN_ENCRYPTION_KEY || '').trim() || env.JWT_SECRET;
}

export class AuthService {
  static async getSetupStatus() {
    const [settings, primaryCompany, ownerCount] = await Promise.all([
      RbacRepository.getSystemSettings(),
      RbacRepository.getPrimaryCompany(),
      RbacRepository.countActiveOwners(),
    ]);

    const initialized = Boolean(settings?.setup_completed) || ownerCount > 0;
    return {
      initialized,
      company_name: primaryCompany?.name ?? 'Shiv Shambhu Jute',
      setup_token_required: Boolean((env.BOOTSTRAP_SETUP_TOKEN || '').trim()),
      google_login_enabled: Boolean(env.AUTH_ALLOW_GOOGLE_LOGIN),
    };
  }

  static async bootstrap(input: BootstrapSetupInput, meta: AuthRequestMeta = {}) {
    const configuredToken = (env.BOOTSTRAP_SETUP_TOKEN || '').trim();
    if (configuredToken) {
      const provided = (input.setup_token || meta.setupTokenHeader || '').trim();
      if (!provided || !timingSafeStrEqual(provided, configuredToken)) {
        throw new ForbiddenError('Invalid or missing setup bootstrap token.', 'INVALID_SETUP_TOKEN');
      }
    }

    const status = await this.getSetupStatus();
    if (status.initialized) {
      throw new ForbiddenError('System setup has already been completed.', 'SETUP_ALREADY_COMPLETED');
    }

    const passwordHash = await hashPasswordAsync(input.password);
    const ownerUsername = (input.owner_username ?? input.owner_email.split('@')[0]).trim().toLowerCase();

    let bootResult;
    try {
      bootResult = await RbacRepository.bootstrapInitializeSystem({
        ownerName: input.owner_name,
        ownerEmail: input.owner_email,
        ownerUsername,
        ownerPhone: input.owner_phone,
        passwordHash,
        companyName: input.company_name || 'Shiv Shambhu Jute',
        timezone: input.timezone || 'Asia/Kolkata',
        currency: input.currency || 'INR',
        financialYearStartMonth: input.financial_year_start_month || 4,
        address: input.address,
        gstNumber: input.gst_number,
        companyEmail: input.company_email,
        companyPhone: input.company_phone,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'SETUP_ALREADY_COMPLETED') {
        throw new ForbiddenError('System setup has already been completed.', 'SETUP_ALREADY_COMPLETED');
      }
      throw err;
    }

    const { company, owner } = bootResult;
    const authz = await RbacService.computeUserAuthorization(owner, company.company_id, 'owner');
    const sessionPlaceholderHash = sha256Hex(crypto.randomUUID());
    const expiresAt = new Date(Date.now() + parseRefreshExpiryMs());

    const session = await RbacRepository.createSession({
      company_id: company.company_id,
      user_id: owner._id.toString(),
      refresh_token_hash: sessionPlaceholderHash,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      expires_at: expiresAt,
    });

    const tokens = generateTokens(
      { _id: owner._id, email: owner.email, name: owner.name ?? '', role: 'owner' },
      company.company_id,
      env.JWT_SECRET,
      { sessionId: session.id, tokenVersion: owner.token_version ?? 1 }
    );

    await RbacRepository.rotateSessionRefreshToken(session.id, sha256Hex(tokens.refresh), expiresAt);

    await RbacRepository.recordLoginEvent({
      company_id: company.company_id,
      user_id: owner._id.toString(),
      identifier: owner.email,
      event_type: 'bootstrap_owner',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });

    await AuditService.record({
      scope: { companyId: company.company_id },
      actorUserId: owner._id.toString(),
      actorEmail: owner.email,
      actorName: owner.name ?? null,
      action: 'SYSTEM_BOOTSTRAP',
      module: 'settings',
      entityType: 'company',
      entityId: company.company_id,
      newValues: {
        company_name: company.name,
        timezone: company.timezone,
        currency: company.currency,
        owner_email: owner.email,
        owner_username: owner.username,
      },
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      tokens,
      user: {
        id: owner._id.toString(),
        name: owner.name ?? '',
        email: owner.email,
        username: owner.username ?? '',
        company_id: company.company_id,
        company_name: company.name,
        role: 'owner',
        roles: authz.roleSlugs,
        permissions: authz.permissions,
        must_change_password: false,
        two_factor_enabled: false,
      },
    };
  }

  static async login(input: LoginInput, meta: AuthRequestMeta = {}) {
    const rawIdentifier = (input.identifier ?? input.email ?? '').trim().toLowerCase();
    const user = await RbacRepository.findUserByIdentifier(rawIdentifier);
    const primaryCompany = await RbacRepository.getPrimaryCompany();
    const fallbackCompanyId = primaryCompany?.company_id ?? null;

    if (!user?.password) {
      await RbacRepository.recordLoginEvent({
        company_id: fallbackCompanyId,
        user_id: null,
        identifier: rawIdentifier,
        event_type: 'login_failed',
        success: false,
        failure_reason: 'user_not_found',
        ip_address: meta.ipAddress ?? null,
        user_agent: meta.userAgent ?? null,
        request_id: meta.requestId ?? null,
      });
      if (fallbackCompanyId) {
        await AuditService.record({
          scope: { companyId: fallbackCompanyId },
          actorEmail: rawIdentifier || 'unknown',
          action: 'LOGIN_FAILED',
          module: 'users',
          entityType: 'auth_session',
          newValues: { identifier: rawIdentifier, reason: 'user_not_found' },
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
        });
      }
      throw new UnauthorizedError('Invalid email or password.');
    }

    const userIdStr = user._id.toString();
    const settings = await RbacRepository.getSystemSettings();
    const maxFailedAttempts = settings?.max_failed_login_attempts ?? env.AUTH_MAX_FAILED_ATTEMPTS;
    const lockoutMinutes = settings?.lockout_duration_minutes ?? env.AUTH_LOCKOUT_MINUTES;

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      await RbacRepository.recordLoginEvent({
        company_id: user.company_id ?? fallbackCompanyId,
        user_id: userIdStr,
        identifier: rawIdentifier,
        event_type: 'login_locked',
        success: false,
        failure_reason: 'account_locked',
        ip_address: meta.ipAddress ?? null,
        user_agent: meta.userAgent ?? null,
        request_id: meta.requestId ?? null,
      });
      throw new LockedError(
        'Account is temporarily locked due to repeated failed login attempts. Please try again later.'
      );
    }

    const isValid = await verifyPasswordAsync(input.password, user.password);
    if (!isValid) {
      const nextFailed = (user.failed_login_attempts ?? 0) + 1;
      const shouldLock = nextFailed >= maxFailedAttempts;
      const lockedUntil = shouldLock ? new Date(Date.now() + lockoutMinutes * 60_000) : null;

      await RbacRepository.updateUserFields(userIdStr, {
        failed_login_attempts: nextFailed,
        ...(lockedUntil ? { locked_until: lockedUntil } : {}),
      });

      const auditCompId = user.company_id ?? fallbackCompanyId;
      await RbacRepository.recordLoginEvent({
        company_id: auditCompId,
        user_id: userIdStr,
        identifier: rawIdentifier,
        event_type: shouldLock ? 'login_locked' : 'login_failed',
        success: false,
        failure_reason: shouldLock ? 'invalid_password_lockout' : 'invalid_password',
        ip_address: meta.ipAddress ?? null,
        user_agent: meta.userAgent ?? null,
        request_id: meta.requestId ?? null,
      });
      if (auditCompId) {
        await AuditService.record({
          scope: { companyId: auditCompId },
          actorUserId: userIdStr,
          actorEmail: user.email,
          actorName: user.name ?? null,
          action: shouldLock ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
          module: 'users',
          entityType: 'user',
          entityId: userIdStr,
          newValues: { failed_attempts: nextFailed, locked: shouldLock },
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
        });
      }

      if (shouldLock) {
        throw new LockedError(
          `Account locked for ${lockoutMinutes} minutes after ${maxFailedAttempts} failed login attempts.`
        );
      }
      throw new UnauthorizedError('Invalid email or password.');
    }

    if (user.is_active === false) {
      await RbacRepository.recordLoginEvent({
        company_id: user.company_id ?? fallbackCompanyId,
        user_id: userIdStr,
        identifier: rawIdentifier,
        event_type: 'login_failed',
        success: false,
        failure_reason: 'account_deactivated',
        ip_address: meta.ipAddress ?? null,
        user_agent: meta.userAgent ?? null,
        request_id: meta.requestId ?? null,
      });
      throw new ForbiddenError(
        'Your account has been deactivated. Contact the Shiv Shambhu Jute Owner or Admin.',
        'ACCOUNT_DEACTIVATED'
      );
    }

    if (user.two_factor_enabled && user.two_factor_secret_encrypted) {
      const code = (input.totp_code ?? '').trim();
      if (!code) {
        throw new UnauthorizedError('Two-factor authentication code is required.', 'TWO_FACTOR_REQUIRED');
      }
      const secret = decryptSecret(user.two_factor_secret_encrypted, getTotpEncryptionKey());
      const validTotp = verifyTotpCode(secret, code);
      let usedRecoveryCode = false;

      if (!validTotp && Array.isArray(user.two_factor_recovery_codes)) {
        const codeHash = sha256Hex(code.toUpperCase());
        const idx = user.two_factor_recovery_codes.indexOf(codeHash);
        if (idx !== -1) {
          usedRecoveryCode = true;
          const remaining = [...user.two_factor_recovery_codes];
          remaining.splice(idx, 1);
          await RbacRepository.updateUserFields(userIdStr, {
            two_factor_recovery_codes: remaining,
          });
        }
      }

      if (!validTotp && !usedRecoveryCode) {
        await RbacRepository.recordLoginEvent({
          company_id: user.company_id ?? fallbackCompanyId,
          user_id: userIdStr,
          identifier: rawIdentifier,
          event_type: '2fa_failed',
          success: false,
          failure_reason: 'invalid_totp_code',
          ip_address: meta.ipAddress ?? null,
          user_agent: meta.userAgent ?? null,
          request_id: meta.requestId ?? null,
        });
        throw new UnauthorizedError('Invalid two-factor authentication code.', 'INVALID_2FA_CODE');
      }
    }

    let rehashedPassword: string | undefined;
    if (env.REHASH_PASSWORDS_ON_LOGIN && needsPasswordRehash(user.password)) {
      rehashedPassword = await hashPasswordAsync(input.password);
    }

    await RbacRepository.updateUserFields(userIdStr, {
      last_login: new Date(),
      failed_login_attempts: 0,
      locked_until: null,
      ...(rehashedPassword ? { password: rehashedPassword } : {}),
    });

    let company = null;
    if (user.company) {
      company = await AuthRepository.findCompany({ company_id: String(user.company) });
      if (!company) {
        company = await AuthRepository.findCompany({ _id: user.company as never });
      }
    }
    if (!company && user.company_id) {
      company = await AuthRepository.findCompany({ company_id: String(user.company_id) });
    }
    if (!company) {
      company = primaryCompany;
    }

    const companyId = company?.company_id ?? (user.company_id ? String(user.company_id) : '');
    const companyName = company?.name ?? 'Shiv Shambhu Jute';
    const authz = await RbacService.computeUserAuthorization(user, companyId, user.role);

    let sessionId: string | undefined;
    const expiresAt = new Date(Date.now() + parseRefreshExpiryMs());
    if (companyId) {
      const createdSession = await RbacRepository.createSession({
        company_id: companyId,
        user_id: userIdStr,
        refresh_token_hash: sha256Hex(crypto.randomUUID()),
        ip_address: meta.ipAddress ?? null,
        user_agent: meta.userAgent ?? null,
        expires_at: expiresAt,
      });
      sessionId = createdSession.id;
    }

    const tokenVersion = user.token_version ?? 1;
    const tokens = generateTokens(
      {
        _id: user._id,
        email: user.email,
        name: user.name ?? '',
        role: (authz.primaryRoleSlug as UserRole) ?? user.role ?? 'owner',
      },
      companyId,
      env.JWT_SECRET,
      { sessionId, tokenVersion }
    );

    if (sessionId) {
      await RbacRepository.rotateSessionRefreshToken(sessionId, sha256Hex(tokens.refresh), expiresAt);
    }

    await RbacRepository.recordLoginEvent({
      company_id: companyId || null,
      user_id: userIdStr,
      identifier: rawIdentifier,
      event_type: 'login_success',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });

    if (companyId) {
      await AuditService.record({
        scope: { companyId },
        actorUserId: userIdStr,
        actorEmail: user.email,
        actorName: user.name ?? null,
        action: 'LOGIN_SUCCESS',
        module: 'users',
        entityType: 'user',
        entityId: userIdStr,
        newValues: { session_id: sessionId ?? null },
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });
    }

    return {
      tokens,
      user: {
        id: userIdStr,
        name: user.name ?? '',
        email: user.email,
        username: user.username ?? '',
        company_id: companyId,
        company_name: companyName,
        role: authz.primaryRoleSlug,
        roles: authz.roleSlugs,
        permissions: authz.permissions,
        must_change_password: Boolean(user.must_change_password),
        two_factor_enabled: Boolean(user.two_factor_enabled),
      },
    };
  }

  static signup(): Promise<never> {
    return Promise.reject(
      new ForbiddenError(
        'Public registration is disabled. Contact the Shiv Shambhu Jute Owner or Admin to provision your account.',
        'PUBLIC_SIGNUP_DISABLED'
      )
    );
  }

  static async refresh(token: string) {
    const payload = verifyToken(token, 'refresh');
    const user = await RbacRepository.findUserById(payload.user_id);
    if (!user || user.is_active === false) {
      throw new UnauthorizedError('Token is invalid or expired', 'token_not_valid');
    }

    const currentTokenVersion = user.token_version ?? 1;
    if (payload.tv !== undefined && payload.tv !== currentTokenVersion) {
      throw new UnauthorizedError('Session has been revoked.', 'token_not_valid');
    }

    const companyId = payload.company_id;
    const authz = await RbacService.computeUserAuthorization(user, companyId, user.role);

    if (payload.sid) {
      const session = await RbacRepository.findSessionById(payload.sid);
      if (!session) {
        throw new UnauthorizedError('Session is invalid or expired', 'token_not_valid');
      }
      if (session.revoked_at !== null || session.expires_at.getTime() <= Date.now()) {
        throw new UnauthorizedError('Session is invalid or expired', 'token_not_valid');
      }

      const incomingHash = sha256Hex(token);
      if (!timingSafeStrEqual(incomingHash, session.refresh_token_hash)) {
        // Refresh token reuse detected — revoke entire session immediately
        await RbacRepository.revokeSession(session.id, 'refresh_token_reuse_detected');
        throw new UnauthorizedError('Refresh token was already rotated or revoked.', 'token_not_valid');
      }

      const nextTokens = generateTokens(
        {
          _id: user._id,
          email: user.email,
          name: user.name ?? '',
          role: (authz.primaryRoleSlug as UserRole) ?? user.role ?? 'owner',
        },
        companyId,
        env.JWT_SECRET,
        { sessionId: session.id, tokenVersion: currentTokenVersion }
      );
      const nextExpiresAt = new Date(Date.now() + parseRefreshExpiryMs());
      await RbacRepository.rotateSessionRefreshToken(
        session.id,
        sha256Hex(nextTokens.refresh),
        nextExpiresAt
      );

      return {
        access: nextTokens.access,
        refresh: nextTokens.refresh,
      };
    }

    const { access } = generateTokens(
      {
        _id: user._id,
        email: user.email,
        name: user.name ?? '',
        role: (authz.primaryRoleSlug as UserRole) ?? user.role ?? 'owner',
      },
      companyId,
      env.JWT_SECRET,
      { tokenVersion: currentTokenVersion }
    );

    return { access };
  }

  static async logout(authCtx: EffectiveAuthContext, meta: AuthRequestMeta = {}) {
    if (authCtx.sessionId) {
      await RbacRepository.revokeSession(authCtx.sessionId, 'user_logout');
    }
    RbacService.invalidateAuthContextCache(authCtx.userId);
    await RbacRepository.recordLoginEvent({
      company_id: authCtx.companyId,
      user_id: authCtx.userId,
      identifier: authCtx.email,
      event_type: 'logout',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });
    await AuditService.record({
      scope: { companyId: authCtx.companyId },
      actorUserId: authCtx.userId,
      actorEmail: authCtx.email,
      actorName: authCtx.name,
      action: 'LOGOUT',
      module: 'users',
      entityType: 'auth_session',
      entityId: authCtx.sessionId ?? null,
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });
    return { detail: 'Logged out successfully.' };
  }

  static async logoutAllDevices(authCtx: EffectiveAuthContext, meta: AuthRequestMeta = {}) {
    await RbacRepository.incrementTokenVersion(authCtx.userId);
    await RbacRepository.revokeAllUserSessions(authCtx.userId, 'logout_all_devices');
    RbacService.invalidateAuthContextCache(authCtx.userId);
    await RbacRepository.recordLoginEvent({
      company_id: authCtx.companyId,
      user_id: authCtx.userId,
      identifier: authCtx.email,
      event_type: 'logout_all',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });
    await AuditService.record({
      scope: { companyId: authCtx.companyId },
      actorUserId: authCtx.userId,
      actorEmail: authCtx.email,
      actorName: authCtx.name,
      action: 'LOGOUT_ALL_DEVICES',
      module: 'users',
      entityType: 'user',
      entityId: authCtx.userId,
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });
    return { detail: 'Logged out from all devices.' };
  }

  static async getMe(authCtx: EffectiveAuthContext) {
    const [user, company] = await Promise.all([
      RbacRepository.findUserById(authCtx.userId),
      RbacRepository.getPrimaryCompany(),
    ]);
    return {
      user: {
        id: authCtx.userId,
        name: authCtx.name,
        email: authCtx.email,
        username: authCtx.username ?? '',
        company_id: authCtx.companyId,
        company_name: authCtx.companyName,
        role: authCtx.primaryRoleSlug,
        roles: authCtx.roleSlugs,
        permissions: Array.from(authCtx.permissions),
        is_owner: authCtx.isOwner,
        must_change_password: authCtx.mustChangePassword,
        two_factor_enabled: Boolean(user?.two_factor_enabled),
      },
      company: company
        ? {
            company_id: company.company_id,
            name: company.name,
            timezone: company.timezone ?? 'Asia/Kolkata',
            currency: company.currency ?? 'INR',
            financial_year_start_month: company.financial_year_start_month ?? 4,
          }
        : null,
    };
  }

  static async changePassword(
    authCtx: EffectiveAuthContext,
    input: ChangePasswordInput,
    meta: AuthRequestMeta = {}
  ) {
    const user = await RbacRepository.findUserById(authCtx.userId);
    if (!user?.password) {
      throw new UnauthorizedError('User account not found.');
    }

    if (!authCtx.mustChangePassword || input.current_password) {
      if (!input.current_password) {
        throw new BadRequestError('Current password is required.');
      }
      const valid = await verifyPasswordAsync(input.current_password, user.password);
      if (!valid) {
        throw new UnauthorizedError('Current password is incorrect.');
      }
    }

    const newHash = await hashPasswordAsync(input.new_password);
    await RbacRepository.updateUserFields(authCtx.userId, {
      password: newHash,
      must_change_password: false,
      failed_login_attempts: 0,
      locked_until: null,
    });
    const nextTv = await RbacRepository.incrementTokenVersion(authCtx.userId);
    await RbacRepository.revokeAllUserSessions(authCtx.userId, 'password_changed');

    const expiresAt = new Date(Date.now() + parseRefreshExpiryMs());
    const newSession = await RbacRepository.createSession({
      company_id: authCtx.companyId,
      user_id: authCtx.userId,
      refresh_token_hash: sha256Hex(crypto.randomUUID()),
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      expires_at: expiresAt,
    });

    const tokens = generateTokens(
      {
        _id: user._id,
        email: user.email,
        name: user.name ?? '',
        role: (authCtx.primaryRoleSlug as UserRole) ?? 'worker',
      },
      authCtx.companyId,
      env.JWT_SECRET,
      { sessionId: newSession.id, tokenVersion: nextTv }
    );
    await RbacRepository.rotateSessionRefreshToken(newSession.id, sha256Hex(tokens.refresh), expiresAt);

    await RbacRepository.recordLoginEvent({
      company_id: authCtx.companyId,
      user_id: authCtx.userId,
      identifier: user.email,
      event_type: 'password_changed',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });
    await AuditService.record({
      scope: { companyId: authCtx.companyId },
      actorUserId: authCtx.userId,
      actorEmail: authCtx.email,
      actorName: authCtx.name,
      action: 'PASSWORD_CHANGE',
      module: 'users',
      entityType: 'user',
      entityId: authCtx.userId,
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      detail: 'Password updated successfully.',
      tokens,
    };
  }

  static async forgotPassword(input: ForgotPasswordInput, meta: AuthRequestMeta = {}) {
    const user = await RbacRepository.findUserByIdentifier(input.identifier);
    if (user && user.is_active !== false) {
      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

      await RbacRepository.createPasswordResetToken({
        userId: user._id.toString(),
        tokenHash,
        expiresAt,
      });

      if (env.EMAIL_HOST_USER && env.EMAIL_HOST_PASSWORD && env.EMAIL_HOST) {
        const origin = (env.FRONTEND_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
        const resetUrl = `${origin}/reset-password?token=${encodeURIComponent(rawToken)}`;
        await sendMailSmtp({
          host: env.EMAIL_HOST,
          port: env.EMAIL_PORT,
          useTls: env.EMAIL_USE_TLS,
          user: env.EMAIL_HOST_USER,
          pass: env.EMAIL_HOST_PASSWORD,
          from: env.DEFAULT_FROM_EMAIL,
          to: user.email,
          subject: 'Shiv Shambhu Jute ERP — Password Reset',
          body: `Hello ${user.name || user.email},\n\nUse this link within 1 hour to reset your password:\n${resetUrl}\n\nIf you did not request this, please inform the system Owner immediately.`,
        }).catch((err: unknown) => {
          logger.warn({ err, userId: user._id.toString() }, 'Could not send password reset email');
        });
      }

      const compId = user.company_id ?? (await RbacRepository.getPrimaryCompany())?.company_id;
      if (compId) {
        await AuditService.record({
          scope: { companyId: compId },
          actorUserId: user._id.toString(),
          actorEmail: user.email,
          actorName: user.name ?? null,
          action: 'PASSWORD_RESET_REQUESTED',
          module: 'users',
          entityType: 'user',
          entityId: user._id.toString(),
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
        });
      }
    }

    return {
      detail: 'If an active account matches that identifier, recovery instructions have been processed.',
    };
  }

  static async resetPassword(input: ResetPasswordInput, meta: AuthRequestMeta = {}) {
    const tokenHash = sha256Hex(input.token);
    const record = await RbacRepository.findValidPasswordResetToken(tokenHash);
    if (!record) {
      throw new BadRequestError('Invalid or expired password reset token.');
    }

    const user = await RbacRepository.findUserById(record.user_id);
    if (!user || user.is_active === false) {
      throw new BadRequestError('Account is inactive or unavailable.');
    }

    const passwordHash = await hashPasswordAsync(input.new_password);
    await RbacRepository.updateUserFields(user._id.toString(), {
      password: passwordHash,
      must_change_password: false,
      failed_login_attempts: 0,
      locked_until: null,
    });
    await RbacRepository.incrementTokenVersion(user._id.toString());
    await RbacRepository.revokeAllUserSessions(user._id.toString(), 'password_reset');
    await RbacRepository.markPasswordResetTokenUsed(record.id);

    const compId = user.company_id ?? (await RbacRepository.getPrimaryCompany())?.company_id ?? null;
    await RbacRepository.recordLoginEvent({
      company_id: compId,
      user_id: user._id.toString(),
      identifier: user.email,
      event_type: 'password_reset',
      success: true,
      failure_reason: null,
      ip_address: meta.ipAddress ?? null,
      user_agent: meta.userAgent ?? null,
      request_id: meta.requestId ?? null,
    });

    if (compId) {
      await AuditService.record({
        scope: { companyId: compId },
        actorUserId: user._id.toString(),
        actorEmail: user.email,
        actorName: user.name ?? null,
        action: 'PASSWORD_RESET_COMPLETED',
        module: 'users',
        entityType: 'user',
        entityId: user._id.toString(),
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });
    }

    return { detail: 'Password has been reset successfully. You can now sign in.' };
  }

  static async setupTwoFactor(authCtx: EffectiveAuthContext) {
    const secret = generateTotpSecret();
    const encrypted = encryptSecret(secret, getTotpEncryptionKey());
    await RbacRepository.updateUserFields(authCtx.userId, {
      two_factor_secret_encrypted: encrypted,
    });
    return {
      secret,
      otpauth_uri: buildOtpAuthUri({
        secret,
        accountName: authCtx.email,
        issuer: authCtx.companyName || 'Shiv Shambhu Jute',
      }),
    };
  }

  static async enableTwoFactor(authCtx: EffectiveAuthContext, code: string) {
    const user = await RbacRepository.findUserById(authCtx.userId);
    if (!user?.two_factor_secret_encrypted) {
      throw new BadRequestError('Run 2FA setup before verifying.');
    }
    const secret = decryptSecret(user.two_factor_secret_encrypted, getTotpEncryptionKey());
    if (!verifyTotpCode(secret, code)) {
      throw new BadRequestError('Invalid verification code.');
    }
    const recoveryCodes = Array.from({ length: 8 }, () =>
      crypto.randomBytes(4).toString('hex').toUpperCase()
    );
    await RbacRepository.updateUserFields(authCtx.userId, {
      two_factor_enabled: true,
      two_factor_recovery_codes: recoveryCodes.map((c) => sha256Hex(c)),
    });
    await AuditService.record({
      scope: { companyId: authCtx.companyId },
      actorUserId: authCtx.userId,
      actorEmail: authCtx.email,
      actorName: authCtx.name,
      action: '2FA_ENABLED',
      module: 'users',
      entityType: 'user',
      entityId: authCtx.userId,
    });
    return { enabled: true, recovery_codes: recoveryCodes };
  }

  static async disableTwoFactor(authCtx: EffectiveAuthContext, code: string) {
    const user = await RbacRepository.findUserById(authCtx.userId);
    if (!user?.two_factor_enabled || !user.two_factor_secret_encrypted) {
      return { enabled: false };
    }
    const secret = decryptSecret(user.two_factor_secret_encrypted, getTotpEncryptionKey());
    if (!verifyTotpCode(secret, code)) {
      throw new BadRequestError('Invalid verification code.');
    }
    await RbacRepository.updateUserFields(authCtx.userId, {
      two_factor_enabled: false,
      two_factor_secret_encrypted: null,
      two_factor_recovery_codes: null,
    });
    await AuditService.record({
      scope: { companyId: authCtx.companyId },
      actorUserId: authCtx.userId,
      actorEmail: authCtx.email,
      actorName: authCtx.name,
      action: '2FA_DISABLED',
      module: 'users',
      entityType: 'user',
      entityId: authCtx.userId,
    });
    return { enabled: false };
  }

  static async googleLogin(input: GoogleLoginInput, meta: AuthRequestMeta = {}) {
    if (!env.AUTH_ALLOW_GOOGLE_LOGIN) {
      throw new ForbiddenError(
        'Public Google onboarding is disabled. Sign in with your internal Shiv Shambhu Jute credentials.',
        'GOOGLE_AUTH_DISABLED'
      );
    }

    const rawToken = input.credential ?? input.id_token;
    if (!rawToken) {
      throw new BadRequestError('Missing Google credential.');
    }

    const token = encodeURIComponent(rawToken);
    const tokeninfoBase = env.GOOGLE_TOKENINFO_URL || 'https://oauth2.googleapis.com/tokeninfo';
    const tokeninfoUrl = `${tokeninfoBase}?id_token=${token}`;

    let response: Response;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
      }, 10000);
      try {
        response = await fetch(tokeninfoUrl, { signal: controller.signal });
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (err: unknown) {
      logger.error({ err }, 'Google tokeninfo request failed');
      throw new BadGatewayError('Could not verify Google credential.');
    }

    if (!response.ok) {
      throw new UnauthorizedError('Invalid or expired Google credential.');
    }

    const data = (await response.json()) as {
      aud?: string;
      email?: string;
      email_verified?: string | boolean;
    };

    const expectedClientId = env.GOOGLE_CLIENT_ID;
    if (!expectedClientId || data.aud !== expectedClientId) {
      throw new UnauthorizedError('Google credential was not issued for this application.');
    }

    const email = (data.email ?? '').trim().toLowerCase();
    if (!email) {
      throw new BadRequestError('Google account has no email.');
    }
    if (data.email_verified !== 'true' && data.email_verified !== true) {
      throw new UnauthorizedError('Google email is not verified.');
    }

    // Private single-company mode: ONLY pre-provisioned active internal accounts may log in.
    const user = await RbacRepository.findUserByIdentifier(email);
    if (!user) {
      throw new ForbiddenError(
        'No internal account exists for this Google email. Contact an administrator.',
        'USER_NOT_PROVISIONED'
      );
    }
    if (user.is_active === false) {
      throw new ForbiddenError('Your account has been deactivated.', 'ACCOUNT_DEACTIVATED');
    }

    const company = await RbacRepository.getPrimaryCompany();
    const companyId = company?.company_id ?? (user.company_id ? String(user.company_id) : '');
    const companyName = company?.name ?? 'Shiv Shambhu Jute';
    const authz = await RbacService.computeUserAuthorization(user, companyId, user.role);

    const expiresAt = new Date(Date.now() + parseRefreshExpiryMs());
    const session = companyId
      ? await RbacRepository.createSession({
          company_id: companyId,
          user_id: user._id.toString(),
          refresh_token_hash: sha256Hex(crypto.randomUUID()),
          ip_address: meta.ipAddress ?? null,
          user_agent: meta.userAgent ?? null,
          expires_at: expiresAt,
        })
      : null;

    const tokens = generateTokens(
      { _id: user._id, email: user.email, name: user.name ?? '', role: user.role },
      companyId,
      env.JWT_SECRET,
      { sessionId: session?.id, tokenVersion: user.token_version ?? 1 }
    );
    if (session) {
      await RbacRepository.rotateSessionRefreshToken(session.id, sha256Hex(tokens.refresh), expiresAt);
    }

    await RbacRepository.updateUserFields(user._id.toString(), { last_login: new Date() });

    return {
      tokens,
      user: {
        id: user._id.toString(),
        name: user.name ?? '',
        email: user.email,
        username: user.username ?? '',
        company_id: companyId,
        company_name: companyName,
        role: authz.primaryRoleSlug,
        roles: authz.roleSlugs,
        permissions: authz.permissions,
        must_change_password: Boolean(user.must_change_password),
        two_factor_enabled: Boolean(user.two_factor_enabled),
      },
    };
  }
}

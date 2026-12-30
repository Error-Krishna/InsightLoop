import crypto from 'node:crypto';
import {
  ALL_PERMISSION_KEYS,
  combineRolePermissions,
  DEFAULT_ROLE_DEFINITIONS,
  type CreateRoleInput,
  type CreateStaffUserInput,
  type PermissionCombinationMode,
  type PermissionKey,
  type SecuritySettingsInput,
  type UpdateRoleInput,
  type UpdateStaffUserInput,
  type UserRole,
} from '@insightloop/shared';
import type { EffectiveAuthContext } from '../../types/express.js';
import type { TenantScope } from '../../types/tenant.js';
import { env } from '../../config/env.js';
import { hashPasswordAsync } from '../../utils/crypto.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../utils/errors.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { AuditService } from '../audit/audit.service.js';
import {
  RbacRepository,
  type ExtendedUserDoc,
  type RoleRecord,
} from './rbac.repository.js';

function slugifyRoleName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

function serializeRole(role: RoleRecord, assignedUserCount?: number) {
  return {
    id: role.id,
    slug: role.slug,
    name: role.name,
    description: role.description,
    permissions: role.permissions,
    is_system: role.is_system,
    is_active: role.is_active,
    ...(assignedUserCount !== undefined ? { assigned_user_count: assignedUserCount } : {}),
    created_at: role.created_at instanceof Date ? role.created_at.toISOString() : String(role.created_at),
    updated_at: role.updated_at instanceof Date ? role.updated_at.toISOString() : String(role.updated_at),
  };
}

function serializeUser(
  user: ExtendedUserDoc,
  roles: RoleRecord[],
  effectivePermissions: PermissionKey[]
) {
  return {
    id: user._id.toString(),
    name: user.name ?? '',
    email: user.email,
    username: user.username ?? '',
    phone: user.phone ?? null,
    location: user.location ?? null,
    is_active: user.is_active !== false,
    must_change_password: Boolean(user.must_change_password),
    two_factor_enabled: Boolean(user.two_factor_enabled),
    failed_login_attempts: user.failed_login_attempts ?? 0,
    locked_until: user.locked_until ? new Date(user.locked_until).toISOString() : null,
    last_login: user.last_login ? new Date(user.last_login).toISOString() : null,
    created_at: user.created_at ? new Date(user.created_at).toISOString() : null,
    primary_role: user.role ?? roles[0]?.slug ?? 'worker',
    roles: roles.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      is_system: r.is_system,
    })),
    permissions: effectivePermissions,
  };
}

const AUTH_CTX_CACHE_TTL_MS = 10_000;
const AUTH_CTX_CACHE_MAX = 1_000;
const authContextCache = new Map<string, { value: EffectiveAuthContext; expiresAt: number }>();
const authContextInflight = new Map<string, Promise<EffectiveAuthContext | null>>();

function isAuthCacheEnabled(): boolean {
  return !process.env.VITEST && env.NODE_ENV !== 'test';
}

export class RbacService {
  static invalidateAuthContextCache(userId?: string): void {
    if (!userId) {
      authContextCache.clear();
      return;
    }
    const prefix = `${userId}:`;
    for (const k of authContextCache.keys()) {
      if (k.startsWith(prefix)) {
        authContextCache.delete(k);
      }
    }
  }

  static async resolvePrimaryCompany() {
    return RbacRepository.getPrimaryCompany();
  }

  static async computeUserAuthorization(
    user: ExtendedUserDoc,
    companyId: string,
    fallbackRole?: UserRole
  ): Promise<{
    roles: RoleRecord[];
    roleSlugs: string[];
    permissions: PermissionKey[];
    isOwner: boolean;
    primaryRoleSlug: string;
  }> {
    const userId = user._id.toString();
    const [settings, assignedRoles] = await Promise.all([
      RbacRepository.getSystemSettings(),
      RbacRepository.getUserRoles(companyId, userId),
    ]);
    const combinationMode: PermissionCombinationMode =
      settings?.permission_combination_mode ?? 'union';

    if (assignedRoles.length > 0) {
      const activeRoles = assignedRoles.filter((r) => r.is_active);
      const roleSlugs = activeRoles.map((r) => r.slug);
      const isOwner = roleSlugs.includes('owner');
      const permissions = isOwner
        ? [...ALL_PERMISSION_KEYS]
        : combineRolePermissions(
            activeRoles.map((r) => r.permissions),
            combinationMode
          );
      return {
        roles: activeRoles,
        roleSlugs,
        permissions,
        isOwner,
        primaryRoleSlug: roleSlugs[0] ?? String(user.role ?? 'worker'),
      };
    }

    // Legacy fallback when company has no RBAC roles seeded yet (e.g. unit test fixtures)
    const companyRoles = await RbacRepository.listRoles(companyId);
    const effectiveSlug = (user.role ?? fallbackRole ?? 'owner') as string;
    if (companyRoles.length === 0) {
      const normalized = effectiveSlug === 'staff' ? 'worker' : effectiveSlug;
      const def =
        DEFAULT_ROLE_DEFINITIONS.find((d) => d.slug === normalized) ??
        DEFAULT_ROLE_DEFINITIONS[0];
      const permissions = [...def.permissions];
      return {
        roles: [
          {
            id: def.slug,
            company_id: companyId,
            slug: def.slug,
            name: def.name,
            description: def.description,
            permissions,
            is_system: true,
            is_active: true,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        roleSlugs: [def.slug],
        permissions,
        isOwner: def.slug === 'owner',
        primaryRoleSlug: def.slug,
      };
    }

    return {
      roles: [],
      roleSlugs: [],
      permissions: [],
      isOwner: false,
      primaryRoleSlug: effectiveSlug,
    };
  }

  static async resolveEffectiveAuthContext(params: {
    userId: string;
    companyIdHint?: string;
    sessionId?: string;
    tokenVersion?: number;
    jwtRole?: UserRole;
  }): Promise<EffectiveAuthContext | null> {
    const cacheEnabled = isAuthCacheEnabled();
    const cacheKey = `${params.userId}:${params.sessionId ?? ''}:${params.tokenVersion ?? ''}:${params.companyIdHint ?? ''}`;

    if (cacheEnabled) {
      const cached = authContextCache.get(cacheKey);
      if (cached) {
        if (cached.expiresAt > Date.now()) {
          return cached.value;
        }
        authContextCache.delete(cacheKey);
      }
      const existingInflight = authContextInflight.get(cacheKey);
      if (existingInflight) {
        return existingInflight;
      }
    }

    const loaderPromise = (async (): Promise<EffectiveAuthContext | null> => {
      const [user, session, primaryCompany] = await Promise.all([
        RbacRepository.findUserById(params.userId),
        params.sessionId ? RbacRepository.findSessionById(params.sessionId) : Promise.resolve(null),
        RbacRepository.getPrimaryCompany(),
      ]);

      if (!user || user.is_active === false) {
        return null;
      }

      const currentTokenVersion = user.token_version ?? 1;
      if (params.tokenVersion !== undefined && params.tokenVersion !== currentTokenVersion) {
        return null;
      }

      if (params.sessionId) {
        if (!session) {
          return null;
        }
        if (session.revoked_at !== null || session.expires_at.getTime() <= Date.now()) {
          return null;
        }
      }

      let userCompany = null;
      if (user.company_id && primaryCompany?.company_id === String(user.company_id)) {
        userCompany = primaryCompany;
      } else {
        if (user.company_id) {
          userCompany = await AuthRepository.findCompany({ company_id: String(user.company_id) });
        }
        if (!userCompany && user.company) {
          userCompany = await AuthRepository.findCompany({ _id: user.company as never });
        }
        if (!userCompany && params.companyIdHint) {
          userCompany =
            primaryCompany?.company_id === String(params.companyIdHint)
              ? primaryCompany
              : await AuthRepository.findCompany({ company_id: String(params.companyIdHint) });
        }
      }

      const resolvedCompany = userCompany ?? primaryCompany;
      const companyId = resolvedCompany?.company_id ?? params.companyIdHint ?? String(user.company_id ?? '');
      if (!companyId) {
        return null;
      }

      const authz = await this.computeUserAuthorization(user, companyId, params.jwtRole);

      const ctx: EffectiveAuthContext = {
        userId: user._id.toString(),
        email: user.email,
        name: user.name ?? '',
        username: user.username ?? undefined,
        companyId,
        companyName: resolvedCompany?.name ?? 'Shiv Shambhu Jute',
        primaryRoleSlug: authz.primaryRoleSlug,
        roleSlugs: authz.roleSlugs,
        permissions: new Set<PermissionKey>(authz.permissions),
        isOwner: authz.isOwner,
        mustChangePassword: Boolean(user.must_change_password),
        sessionId: params.sessionId,
      };

      if (cacheEnabled) {
        if (authContextCache.size >= AUTH_CTX_CACHE_MAX) {
          const oldest = authContextCache.keys().next().value;
          if (oldest !== undefined) authContextCache.delete(oldest);
        }
        authContextCache.set(cacheKey, {
          value: ctx,
          expiresAt: Date.now() + AUTH_CTX_CACHE_TTL_MS,
        });
      }

      return ctx;
    })();

    if (cacheEnabled) {
      authContextInflight.set(cacheKey, loaderPromise);
      try {
        return await loaderPromise;
      } finally {
        authContextInflight.delete(cacheKey);
      }
    }

    return loaderPromise;
  }

  static async listStaffUsers(scope: TenantScope) {
    const companyId = scope.companyId!;
    const [users, allRoles, mappings, settings] = await Promise.all([
      RbacRepository.listUsers(companyId),
      RbacRepository.listRoles(companyId),
      RbacRepository.getAllUserRoleMappings(companyId),
      RbacRepository.getSystemSettings(),
    ]);
    const mode: PermissionCombinationMode = settings?.permission_combination_mode ?? 'union';
    const roleMap = new Map(allRoles.map((r) => [r.id, r]));

    return users.map((u) => {
      const uid = u._id.toString();
      const userRoleRows = mappings
        .filter((m) => m.user_id === uid || m.user_id === u.company_id)
        .map((m) => roleMap.get(m.role_id))
        .filter((r): r is RoleRecord => Boolean(r) && r!.is_active);

      const perms = userRoleRows.some((r) => r.slug === 'owner')
        ? [...ALL_PERMISSION_KEYS]
        : userRoleRows.length > 0
        ? combineRolePermissions(
            userRoleRows.map((r) => r.permissions),
            mode
          )
        : [];
      return serializeUser(u, userRoleRows, perms);
    });
  }

  static async getStaffUser(scope: TenantScope, userId: string) {
    const companyId = scope.companyId!;
    const user = await RbacRepository.findUserById(userId);
    if (!user) throw new NotFoundError('Staff user not found.');
    const authz = await this.computeUserAuthorization(user, companyId);
    return serializeUser(user, authz.roles, authz.permissions);
  }

  private static async validateRoleAssignment(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    roleIds: string[]
  ): Promise<RoleRecord[]> {
    const companyId = scope.companyId!;
    const selectedRoles: RoleRecord[] = [];
    for (const rid of roleIds) {
      const role =
        (await RbacRepository.findRoleById(companyId, rid)) ??
        (await RbacRepository.findRoleBySlug(companyId, rid));
      if (!role?.is_active) {
        throw new ValidationError(`Invalid or inactive role: ${rid}`);
      }
      if (role.slug === 'owner' && !actor.isOwner) {
        throw new ForbiddenError('Only an active Owner may assign the Owner role.');
      }
      if (!actor.isOwner) {
        for (const perm of role.permissions) {
          if (!actor.permissions.has(perm)) {
            throw new ForbiddenError(
              `Privilege escalation denied: you cannot assign role "${role.name}" containing permission "${perm}" that you do not possess.`
            );
          }
        }
      }
      selectedRoles.push(role);
    }
    return selectedRoles;
  }

  static async createStaffUser(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    input: CreateStaffUserInput
  ) {
    const companyId = scope.companyId!;
    await RbacRepository.seedDefaultRolesForCompany(companyId);

    const existingEmail = await RbacRepository.findUserByIdentifier(input.email);
    if (existingEmail) {
      throw new ConflictError('A user with this email already exists.');
    }

    const username = (input.username ?? input.email.split('@')[0]).trim().toLowerCase();
    const existingUsername = await RbacRepository.findUserByIdentifier(username);
    if (existingUsername) {
      throw new ConflictError('This username is already in use.');
    }

    const selectedRoles = await this.validateRoleAssignment(scope, actor, input.role_ids);

    let generatedInvitePassword: string | null = null;
    let rawPassword = input.initial_password;
    if (!rawPassword) {
      if (!input.generate_invite) {
        throw new ValidationError('Provide an initial password or enable invitation credential generation.');
      }
      generatedInvitePassword = `Jute#${crypto.randomBytes(6).toString('base64url')}9A`;
      rawPassword = generatedInvitePassword;
    }

    const passwordHash = await hashPasswordAsync(rawPassword);
    const primaryRoleSlug = (
      selectedRoles.some((r) => r.slug === 'owner')
        ? 'owner'
        : selectedRoles[0]?.slug === 'admin'
        ? 'admin'
        : selectedRoles[0]?.slug === 'accountant'
        ? 'accountant'
        : 'worker'
    ) as UserRole;

    const created = await RbacRepository.createStaffUser(companyId, {
      name: input.name,
      email: input.email,
      username,
      passwordHash,
      phone: input.phone ?? null,
      location: input.location ?? null,
      primaryRoleSlug,
      roleIds: selectedRoles.map((r) => r.id),
      mustChangePassword: input.must_change_password ?? true,
      assignedBy: actor.userId,
    });

    const authz = await this.computeUserAuthorization(created, companyId);

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'CREATE',
      module: 'users',
      entityType: 'user',
      entityId: created._id.toString(),
      previousValues: null,
      newValues: {
        name: created.name,
        email: created.email,
        username: created.username,
        roles: selectedRoles.map((r) => r.slug),
        must_change_password: created.must_change_password,
      },
    });

    return {
      user: serializeUser(created, authz.roles, authz.permissions),
      ...(generatedInvitePassword ? { temporary_password: generatedInvitePassword } : {}),
    };
  }

  static async updateStaffUser(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    targetUserId: string,
    input: UpdateStaffUserInput
  ) {
    const companyId = scope.companyId!;
    const target = await RbacRepository.findUserById(targetUserId);
    if (!target) throw new NotFoundError('Staff user not found.');

    const targetAuthz = await this.computeUserAuthorization(target, companyId);
    if (targetAuthz.isOwner && !actor.isOwner) {
      throw new ForbiddenError('Only an active Owner may modify an Owner account.');
    }

    const isSelf = target._id.toString() === actor.userId;
    if (isSelf && (input.role_ids !== undefined || input.is_active === false)) {
      throw new ForbiddenError('Users cannot modify their own roles or deactivate their own account.');
    }

    if (input.email && input.email.toLowerCase() !== target.email.toLowerCase()) {
      const conflict = await RbacRepository.findUserByIdentifier(input.email);
      if (conflict && conflict._id.toString() !== target._id.toString()) {
        throw new ConflictError('A user with this email already exists.');
      }
    }

    if (input.username && input.username.toLowerCase() !== (target.username ?? '').toLowerCase()) {
      const conflict = await RbacRepository.findUserByIdentifier(input.username);
      if (conflict && conflict._id.toString() !== target._id.toString()) {
        throw new ConflictError('This username is already in use.');
      }
    }

    let nextRoles: RoleRecord[] | null = null;
    if (input.role_ids) {
      nextRoles = await this.validateRoleAssignment(scope, actor, input.role_ids);
      const removingOwnerRole = targetAuthz.isOwner && !nextRoles.some((r) => r.slug === 'owner');
      if (removingOwnerRole) {
        const activeOwners = await RbacRepository.countActiveOwners(companyId);
        if (activeOwners <= 1) {
          throw new BadRequestError('Cannot remove Owner role from the last active Owner.');
        }
      }
    }

    if (input.is_active === false && targetAuthz.isOwner) {
      const activeOwners = await RbacRepository.countActiveOwners(companyId);
      if (activeOwners <= 1) {
        throw new BadRequestError('Cannot deactivate the last active Owner.');
      }
    }

    const patch: Partial<ExtendedUserDoc> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.email !== undefined) patch.email = input.email.toLowerCase();
    if (input.username !== undefined) patch.username = input.username.toLowerCase();
    if (input.phone !== undefined) patch.phone = input.phone ?? undefined;
    if (input.location !== undefined) patch.location = input.location ?? undefined;
    if (input.must_change_password !== undefined) patch.must_change_password = input.must_change_password;

    if (nextRoles) {
      const firstSlug = nextRoles[0]?.slug ?? 'worker';
      patch.role = (
        nextRoles.some((r) => r.slug === 'owner')
          ? 'owner'
          : firstSlug === 'admin' || firstSlug === 'accountant'
          ? firstSlug
          : 'worker'
      );
    }

    if (input.is_active !== undefined) {
      patch.is_active = input.is_active;
      if (!input.is_active) {
        patch.deactivated_at = new Date();
        patch.deactivated_by = actor.userId;
      } else {
        patch.deactivated_at = null;
        patch.deactivated_by = null;
      }
    }

    const updated = await RbacRepository.updateUserFields(target._id.toString(), patch);
    if (nextRoles) {
      await RbacRepository.setUserRoles(
        companyId,
        target._id.toString(),
        nextRoles.map((r) => r.id),
        actor.userId
      );
    }

    if (input.is_active === false) {
      await RbacRepository.incrementTokenVersion(target._id.toString());
      await RbacRepository.revokeAllUserSessions(target._id.toString(), 'user_deactivated');
    }

    const finalUser = updated ?? target;
    this.invalidateAuthContextCache(target._id.toString());
    const finalAuthz = await this.computeUserAuthorization(finalUser, companyId);

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action:
        input.is_active === false
          ? 'DEACTIVATE'
          : input.is_active === true && target.is_active === false
          ? 'REACTIVATE'
          : nextRoles
          ? 'ROLE_ASSIGN'
          : 'UPDATE',
      module: 'users',
      entityType: 'user',
      entityId: target._id.toString(),
      previousValues: {
        name: target.name,
        email: target.email,
        username: target.username,
        is_active: target.is_active !== false,
        roles: targetAuthz.roleSlugs,
      },
      newValues: {
        name: finalUser.name,
        email: finalUser.email,
        username: finalUser.username,
        is_active: finalUser.is_active !== false,
        roles: finalAuthz.roleSlugs,
      },
    });

    return serializeUser(finalUser, finalAuthz.roles, finalAuthz.permissions);
  }

  static async revokeSessionsForUser(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    targetUserId: string
  ) {
    const target = await RbacRepository.findUserById(targetUserId);
    if (!target) throw new NotFoundError('Staff user not found.');
    const targetAuthz = await this.computeUserAuthorization(target, scope.companyId!);
    if (targetAuthz.isOwner && !actor.isOwner) {
      throw new ForbiddenError('Only an Owner may revoke an Owner account’s sessions.');
    }

    await RbacRepository.incrementTokenVersion(target._id.toString());
    await RbacRepository.revokeAllUserSessions(target._id.toString(), 'admin_revoked');
    this.invalidateAuthContextCache(target._id.toString());

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'REVOKE_SESSIONS',
      module: 'users',
      entityType: 'user',
      entityId: target._id.toString(),
      newValues: { revoked_all_sessions: true },
    });

    return { detail: 'All active sessions revoked.' };
  }

  static async generateResetTokenForUser(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    targetUserId: string
  ) {
    const target = await RbacRepository.findUserById(targetUserId);
    if (!target) throw new NotFoundError('Staff user not found.');
    const targetAuthz = await this.computeUserAuthorization(target, scope.companyId!);
    if (targetAuthz.isOwner && !actor.isOwner) {
      throw new ForbiddenError('Only an Owner may issue a password reset for an Owner account.');
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await RbacRepository.createPasswordResetToken({
      userId: target._id.toString(),
      tokenHash,
      expiresAt,
      createdBy: actor.userId,
    });

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'GENERATE_PASSWORD_RESET',
      module: 'users',
      entityType: 'user',
      entityId: target._id.toString(),
      newValues: { expires_at: expiresAt.toISOString() },
    });

    return {
      reset_token: rawToken,
      expires_at: expiresAt.toISOString(),
    };
  }

  static async getUserSessionsAndHistory(scope: TenantScope, targetUserId: string) {
    const target = await RbacRepository.findUserById(targetUserId);
    if (!target) throw new NotFoundError('Staff user not found.');
    const [sessions, history] = await Promise.all([
      RbacRepository.listUserSessions(target._id.toString()),
      RbacRepository.listLoginHistory(scope.companyId!, target._id.toString(), 50),
    ]);
    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        ip_address: s.ip_address,
        user_agent: s.user_agent,
        created_at: s.created_at.toISOString(),
        last_used_at: s.last_used_at.toISOString(),
        expires_at: s.expires_at.toISOString(),
        revoked_at: s.revoked_at ? s.revoked_at.toISOString() : null,
        revoked_reason: s.revoked_reason,
      })),
      login_history: history.map((h) => ({
        id: h.id,
        identifier: h.identifier,
        event_type: h.event_type,
        success: h.success,
        failure_reason: h.failure_reason,
        ip_address: h.ip_address,
        user_agent: h.user_agent,
        created_at: h.created_at.toISOString(),
      })),
    };
  }

  static async listRoles(scope: TenantScope) {
    const companyId = scope.companyId!;
    await RbacRepository.seedDefaultRolesForCompany(companyId);
    const [roleList, mappings] = await Promise.all([
      RbacRepository.listRoles(companyId),
      RbacRepository.getAllUserRoleMappings(companyId),
    ]);
    const counts = new Map<string, number>();
    for (const m of mappings) {
      counts.set(m.role_id, (counts.get(m.role_id) ?? 0) + 1);
    }
    return roleList.map((r) => serializeRole(r, counts.get(r.id) ?? 0));
  }

  static async createRole(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    input: CreateRoleInput
  ) {
    const companyId = scope.companyId!;
    const baseSlug = slugifyRoleName(input.name);
    if (!baseSlug) throw new ValidationError('Invalid role name.');

    const existing = await RbacRepository.findRoleBySlug(companyId, baseSlug);
    const slug = existing ? `${baseSlug}_${crypto.randomBytes(2).toString('hex')}` : baseSlug;

    if (!actor.isOwner) {
      for (const perm of input.permissions) {
        if (!actor.permissions.has(perm)) {
          throw new ForbiddenError(
            `Privilege escalation denied: cannot grant permission "${perm}" that you do not hold.`
          );
        }
      }
    }

    const created = await RbacRepository.createRole(companyId, {
      slug,
      name: input.name,
      description: input.description ?? '',
      permissions: Array.from(new Set(input.permissions)),
      is_active: input.is_active ?? true,
    });

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'CREATE',
      module: 'roles',
      entityType: 'role',
      entityId: created.id,
      previousValues: null,
      newValues: {
        name: created.name,
        slug: created.slug,
        permissions: created.permissions,
      },
    });

    return serializeRole(created, 0);
  }

  static async updateRole(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    roleId: string,
    input: UpdateRoleInput
  ) {
    const companyId = scope.companyId!;
    const existing = await RbacRepository.findRoleById(companyId, roleId);
    if (!existing) throw new NotFoundError('Role not found.');

    if (existing.slug === 'owner') {
      if (!actor.isOwner) {
        throw new ForbiddenError('Only an Owner may customize the Owner role.');
      }
      if (input.is_active === false) {
        throw new BadRequestError('The Owner role cannot be deactivated.');
      }
      if (input.permissions) {
        const mandatoryOwnerPerms: PermissionKey[] = [
          'users.view',
          'users.create',
          'users.edit',
          'roles.view',
          'roles.create',
          'roles.edit',
          'roles.delete',
          'settings.view',
          'settings.edit',
          'audit_logs.view',
        ];
        for (const reqPerm of mandatoryOwnerPerms) {
          if (!input.permissions.includes(reqPerm)) {
            throw new BadRequestError(
              `Owner role must retain core administration permission "${reqPerm}".`
            );
          }
        }
      }
    }

    if (actor.roleSlugs.includes(existing.slug) && !actor.isOwner) {
      throw new ForbiddenError('You cannot modify permissions of a role currently assigned to your own account.');
    }

    if (input.permissions && !actor.isOwner) {
      for (const perm of input.permissions) {
        if (!actor.permissions.has(perm)) {
          throw new ForbiddenError(
            `Privilege escalation denied: cannot grant permission "${perm}" that you do not hold.`
          );
        }
      }
    }

    const updated = await RbacRepository.updateRole(companyId, roleId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.permissions !== undefined ? { permissions: Array.from(new Set(input.permissions)) } : {}),
      ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
    });

    const assignedCount = await RbacRepository.countUsersWithRole(companyId, roleId);
    this.invalidateAuthContextCache();

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'UPDATE',
      module: 'roles',
      entityType: 'role',
      entityId: existing.id,
      previousValues: {
        name: existing.name,
        is_active: existing.is_active,
        permissions: existing.permissions,
      },
      newValues: {
        name: updated?.name ?? existing.name,
        is_active: updated?.is_active ?? existing.is_active,
        permissions: updated?.permissions ?? existing.permissions,
      },
    });

    return serializeRole(updated ?? existing, assignedCount);
  }

  static async deleteRole(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    roleId: string,
    options: { force?: boolean; reassignRoleId?: string } = {}
  ) {
    const companyId = scope.companyId!;
    const existing = await RbacRepository.findRoleById(companyId, roleId);
    if (!existing) throw new NotFoundError('Role not found.');

    if (existing.slug === 'owner' || existing.is_system) {
      throw new BadRequestError('Built-in system roles cannot be deleted; you may customize or deactivate non-Owner roles.');
    }

    const assignedCount = await RbacRepository.countUsersWithRole(companyId, roleId);
    this.invalidateAuthContextCache();
    if (assignedCount > 0 && !options.force && !options.reassignRoleId) {
      throw new ConflictError(
        `Role "${existing.name}" is currently assigned to ${assignedCount} user(s). Reassign affected users or confirm deletion explicitly.`,
        'ROLE_HAS_ASSIGNED_USERS'
      );
    }

    if (assignedCount > 0 && options.reassignRoleId) {
      const targetRole = await RbacRepository.findRoleById(companyId, options.reassignRoleId);
      if (!targetRole || !targetRole.is_active || targetRole.id === roleId) {
        throw new ValidationError('Invalid target reassignment role.');
      }
      if (targetRole.slug === 'owner' && !actor.isOwner) {
        throw new ForbiddenError('Only an Owner may reassign users to the Owner role.');
      }
      const mappings = await RbacRepository.getAllUserRoleMappings(companyId);
      const affectedUserIds = mappings.filter((m) => m.role_id === roleId).map((m) => m.user_id);
      for (const uid of affectedUserIds) {
        const currentRoles = await RbacRepository.getUserRoles(companyId, uid);
        const nextIds = Array.from(
          new Set([...currentRoles.filter((r) => r.id !== roleId).map((r) => r.id), targetRole.id])
        );
        await RbacRepository.setUserRoles(companyId, uid, nextIds, actor.userId);
      }
    }

    await RbacRepository.deleteRole(companyId, roleId);
    this.invalidateAuthContextCache();

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'DELETE',
      module: 'roles',
      entityType: 'role',
      entityId: existing.id,
      previousValues: {
        name: existing.name,
        slug: existing.slug,
        permissions: existing.permissions,
        assigned_user_count: assignedCount,
      },
      newValues: {
        reassigned_to_role_id: options.reassignRoleId ?? null,
      },
    });

    return { detail: `Role "${existing.name}" deleted.`, affected_users: assignedCount };
  }

  static async getSecuritySettings() {
    const settings = await RbacRepository.getSystemSettings();
    return {
      permission_combination_mode: settings?.permission_combination_mode ?? 'union',
      require_2fa_for_owners: settings?.require_2fa_for_owners ?? false,
      require_2fa_for_all: settings?.require_2fa_for_all ?? false,
      max_failed_login_attempts: settings?.max_failed_login_attempts ?? 5,
      lockout_duration_minutes: settings?.lockout_duration_minutes ?? 15,
      session_idle_timeout_minutes: settings?.session_idle_timeout_minutes ?? 480,
    };
  }

  static async updateSecuritySettings(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    input: SecuritySettingsInput
  ) {
    if (!actor.isOwner) {
      throw new ForbiddenError('Only an active Owner may modify system security configuration.');
    }
    const prev = await this.getSecuritySettings();
    const updated = await RbacRepository.upsertSystemSettings({
      ...(input.permission_combination_mode !== undefined
        ? { permission_combination_mode: input.permission_combination_mode }
        : {}),
      ...(input.require_2fa_for_owners !== undefined
        ? { require_2fa_for_owners: input.require_2fa_for_owners }
        : {}),
      ...(input.require_2fa_for_all !== undefined
        ? { require_2fa_for_all: input.require_2fa_for_all }
        : {}),
      ...(input.max_failed_login_attempts !== undefined
        ? { max_failed_login_attempts: input.max_failed_login_attempts }
        : {}),
      ...(input.lockout_duration_minutes !== undefined
        ? { lockout_duration_minutes: input.lockout_duration_minutes }
        : {}),
      ...(input.session_idle_timeout_minutes !== undefined
        ? { session_idle_timeout_minutes: input.session_idle_timeout_minutes }
        : {}),
    });
    this.invalidateAuthContextCache();

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'SECURITY_SETTINGS_UPDATE',
      module: 'settings',
      entityType: 'system_settings',
      entityId: updated.id,
      previousValues: prev,
      newValues: input,
    });

    return this.getSecuritySettings();
  }
}

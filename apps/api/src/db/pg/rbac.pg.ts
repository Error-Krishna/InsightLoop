import crypto from 'node:crypto';
import {
  DEFAULT_ROLE_DEFINITIONS,
  type PermissionCombinationMode,
  type PermissionKey,
  type UserRole,
} from '@insightloop/shared';
import { and, asc, desc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm';
import type {
  BootstrapInputData,
  ExtendedCompanyDoc,
  ExtendedUserDoc,
  LoginHistoryRecord,
  PasswordResetTokenRecord,
  RoleRecord,
  SystemSettingsRecord,
  UserSessionRecord,
} from '../../modules/rbac/rbac.repository.js';
import { isUuid, resolveCompanyPgUuid } from '../migration/idMap.js';
import { withSystemBypassRls, withTenantPgSession } from '../postgres.js';
import {
  approvalRules,
  companies,
  companyMemberships,
  loginHistory,
  passwordResetTokens,
  roles,
  systemSettings,
  userRoles,
  userSessions,
  users,
} from '../schema/index.js';
import { buildIdMatchFilter, toIdLike } from './compat.js';

function mapExtendedCompany(row: typeof companies.$inferSelect): ExtendedCompanyDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: row.legacyCompanyId,
    name: row.name,
    business_type: row.businessType ?? undefined,
    is_primary: row.isPrimary,
    timezone: row.timezone,
    currency: row.currency,
    invoice_prefix: row.invoicePrefix,
    financial_year_start_month: row.financialYearStartMonth,
    version: row.version,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    workspace_settings: row.workspaceSettings ?? undefined,
    address: row.address ?? undefined,
    email: row.email ?? undefined,
    phone: row.phone ?? undefined,
    gst_number: row.gstNumber ?? undefined,
    logo_url: row.logoUrl ?? undefined,
    stamp_url: row.stampUrl ?? undefined,
    signature_url: row.signatureUrl ?? undefined,
    bank_account_number: row.bankAccountNumber ?? undefined,
    ifsc_code: row.ifscCode ?? undefined,
    bank_name: row.bankName ?? undefined,
    branch_name: row.branchName ?? undefined,
  };
}

function mapExtendedUser(row: typeof users.$inferSelect): ExtendedUserDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    name: row.name ?? undefined,
    email: row.email,
    username: row.username ?? undefined,
    password: row.passwordHash ?? undefined,
    phone: row.phone ?? undefined,
    location: row.location ?? undefined,
    profile_pic: row.profilePic ?? undefined,
    company: row.companyId ? toIdLike(row.companyId) : undefined,
    company_id: row.legacyCompanyId ?? row.companyId ?? undefined,
    role: row.role as UserRole,
    subscription: row.subscription,
    is_active: row.isActive,
    must_change_password: row.mustChangePassword,
    failed_login_attempts: row.failedLoginAttempts,
    locked_until: row.lockedUntil ?? null,
    token_version: row.tokenVersion,
    two_factor_enabled: row.twoFactorEnabled,
    two_factor_secret_encrypted: row.twoFactorSecretEncrypted ?? null,
    two_factor_recovery_codes: row.twoFactorRecoveryCodes ?? null,
    deactivated_at: row.deactivatedAt ?? null,
    deactivated_by: row.deactivatedBy ?? null,
    notifications: row.notifications ?? undefined,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    last_login: row.lastLogin ?? undefined,
  };
}

function mapRoleRow(row: typeof roles.$inferSelect, legacyCompanyId: string): RoleRecord {
  return {
    id: row.id,
    company_id: legacyCompanyId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    permissions: (row.permissions ?? []) as PermissionKey[],
    is_system: row.isSystem,
    is_active: row.isActive,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapSessionRow(row: typeof userSessions.$inferSelect, legacyCompanyId: string): UserSessionRecord {
  return {
    id: row.id,
    company_id: legacyCompanyId,
    user_id: row.userId,
    refresh_token_hash: row.refreshTokenHash,
    ip_address: row.ipAddress ?? null,
    user_agent: row.userAgent ?? null,
    expires_at: row.expiresAt,
    last_used_at: row.lastUsedAt,
    revoked_at: row.revokedAt ?? null,
    revoked_reason: row.revokedReason ?? null,
    created_at: row.createdAt,
  };
}

async function resolveUserPgUuid(
  tx: Parameters<Parameters<typeof withSystemBypassRls>[0]>[0],
  userId: string
): Promise<string | null> {
  if (isUuid(userId)) return userId.toLowerCase();
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(buildIdMatchFilter(users.id, users.legacyMongoId, userId))
    .limit(1);
  return rows[0]?.id ?? null;
}

export class PgRbacRepository {
  static async getSystemSettings(): Promise<SystemSettingsRecord | null> {
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.singletonKey, 'default'))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        primary_company_id: r.primaryCompanyId ?? null,
        setup_completed: r.setupCompleted,
        setup_completed_at: r.setupCompletedAt ?? null,
        setup_completed_by: r.setupCompletedBy ?? null,
        permission_combination_mode: (r.permissionCombinationMode as PermissionCombinationMode) || 'union',
        require_2fa_for_owners: r.require2faForOwners,
        require_2fa_for_all: r.require2faForAll,
        max_failed_login_attempts: r.maxFailedLoginAttempts,
        lockout_duration_minutes: r.lockoutDurationMinutes,
        session_idle_timeout_minutes: r.sessionIdleTimeoutMinutes,
      };
    });
  }

  static async upsertSystemSettings(
    patch: Partial<Omit<SystemSettingsRecord, 'id'>>
  ): Promise<SystemSettingsRecord> {
    return withSystemBypassRls(async (tx) => {
      const existing = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.singletonKey, 'default'))
        .limit(1);

      let primaryCompanyUuid: string | null | undefined = undefined;
      if (patch.primary_company_id !== undefined) {
        primaryCompanyUuid = patch.primary_company_id
          ? await resolveCompanyPgUuid(patch.primary_company_id)
          : null;
      }

      const now = new Date();
      if (existing[0]) {
        const [updated] = await tx
          .update(systemSettings)
          .set({
            ...(primaryCompanyUuid !== undefined ? { primaryCompanyId: primaryCompanyUuid } : {}),
            ...(patch.setup_completed !== undefined ? { setupCompleted: patch.setup_completed } : {}),
            ...(patch.setup_completed_at !== undefined ? { setupCompletedAt: patch.setup_completed_at } : {}),
            ...(patch.setup_completed_by !== undefined ? { setupCompletedBy: patch.setup_completed_by } : {}),
            ...(patch.permission_combination_mode !== undefined
              ? { permissionCombinationMode: patch.permission_combination_mode }
              : {}),
            ...(patch.require_2fa_for_owners !== undefined
              ? { require2faForOwners: patch.require_2fa_for_owners }
              : {}),
            ...(patch.require_2fa_for_all !== undefined ? { require2faForAll: patch.require_2fa_for_all } : {}),
            ...(patch.max_failed_login_attempts !== undefined
              ? { maxFailedLoginAttempts: patch.max_failed_login_attempts }
              : {}),
            ...(patch.lockout_duration_minutes !== undefined
              ? { lockoutDurationMinutes: patch.lockout_duration_minutes }
              : {}),
            ...(patch.session_idle_timeout_minutes !== undefined
              ? { sessionIdleTimeoutMinutes: patch.session_idle_timeout_minutes }
              : {}),
            updatedAt: now,
          })
          .where(eq(systemSettings.id, existing[0].id))
          .returning();

        return {
          id: updated.id,
          primary_company_id: updated.primaryCompanyId ?? null,
          setup_completed: updated.setupCompleted,
          setup_completed_at: updated.setupCompletedAt ?? null,
          setup_completed_by: updated.setupCompletedBy ?? null,
          permission_combination_mode: (updated.permissionCombinationMode as PermissionCombinationMode) || 'union',
          require_2fa_for_owners: updated.require2faForOwners,
          require_2fa_for_all: updated.require2faForAll,
          max_failed_login_attempts: updated.maxFailedLoginAttempts,
          lockout_duration_minutes: updated.lockoutDurationMinutes,
          session_idle_timeout_minutes: updated.sessionIdleTimeoutMinutes,
        };
      }

      const [inserted] = await tx
        .insert(systemSettings)
        .values({
          singletonKey: 'default',
          primaryCompanyId: primaryCompanyUuid ?? null,
          setupCompleted: patch.setup_completed ?? false,
          setupCompletedAt: patch.setup_completed_at ?? null,
          setupCompletedBy: patch.setup_completed_by ?? null,
          permissionCombinationMode: patch.permission_combination_mode ?? 'union',
          require2faForOwners: patch.require_2fa_for_owners ?? false,
          require2faForAll: patch.require_2fa_for_all ?? false,
          maxFailedLoginAttempts: patch.max_failed_login_attempts ?? 5,
          lockoutDurationMinutes: patch.lockout_duration_minutes ?? 15,
          sessionIdleTimeoutMinutes: patch.session_idle_timeout_minutes ?? 480,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return {
        id: inserted.id,
        primary_company_id: inserted.primaryCompanyId ?? null,
        setup_completed: inserted.setupCompleted,
        setup_completed_at: inserted.setupCompletedAt ?? null,
        setup_completed_by: inserted.setupCompletedBy ?? null,
        permission_combination_mode: (inserted.permissionCombinationMode as PermissionCombinationMode) || 'union',
        require_2fa_for_owners: inserted.require2faForOwners,
        require_2fa_for_all: inserted.require2faForAll,
        max_failed_login_attempts: inserted.maxFailedLoginAttempts,
        lockout_duration_minutes: inserted.lockoutDurationMinutes,
        session_idle_timeout_minutes: inserted.sessionIdleTimeoutMinutes,
      };
    });
  }

  static async getPrimaryCompany(): Promise<ExtendedCompanyDoc | null> {
    return withSystemBypassRls(async (tx) => {
      const primary = await tx.select().from(companies).where(eq(companies.isPrimary, true)).limit(1);
      if (primary[0]) return mapExtendedCompany(primary[0]);

      const settings = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.singletonKey, 'default'))
        .limit(1);
      if (settings[0]?.primaryCompanyId) {
        const bySetting = await tx
          .select()
          .from(companies)
          .where(eq(companies.id, settings[0].primaryCompanyId))
          .limit(1);
        if (bySetting[0]) return mapExtendedCompany(bySetting[0]);
      }

      const shiv = await tx
        .select()
        .from(companies)
        .where(ilike(companies.name, 'shiv shambhu jute'))
        .limit(1);
      if (shiv[0]) return mapExtendedCompany(shiv[0]);

      const anyRow = await tx.select().from(companies).orderBy(asc(companies.createdAt)).limit(1);
      return anyRow[0] ? mapExtendedCompany(anyRow[0]) : null;
    });
  }

  static async countActiveOwners(companyId?: string): Promise<number> {
    return withSystemBypassRls(async (tx) => {
      if (companyId) {
        const companyUuid = await resolveCompanyPgUuid(companyId);
        if (companyUuid) {
          const roleRows = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(and(eq(roles.companyId, companyUuid), eq(roles.slug, 'owner'), eq(roles.isActive, true)))
            .limit(1);
          if (roleRows[0]) {
            const [cnt] = await tx
              .select({ count: sql<number>`count(distinct ${users.id})::int` })
              .from(userRoles)
              .innerJoin(users, eq(userRoles.userId, users.id))
              .where(
                and(
                  eq(userRoles.companyId, companyUuid),
                  eq(userRoles.roleId, roleRows[0].id),
                  eq(users.isActive, true)
                )
              );
            if ((cnt?.count ?? 0) > 0) {
              return cnt.count;
            }
          }
        }
      }
      const [fallbackCnt] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.role, 'owner'), eq(users.isActive, true)));
      return fallbackCnt?.count ?? 0;
    });
  }

  static async seedDefaultRolesForCompany(companyId: string): Promise<RoleRecord[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${companyId}`);
    return withTenantPgSession(companyUuid, async (tx) => {
      const now = new Date();
      const result: RoleRecord[] = [];
      for (const def of DEFAULT_ROLE_DEFINITIONS) {
        const existing = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.companyId, companyUuid), eq(roles.slug, def.slug)))
          .limit(1);
        if (existing[0]) {
          result.push(mapRoleRow(existing[0], companyId));
        } else {
          const [inserted] = await tx
            .insert(roles)
            .values({
              companyId: companyUuid,
              slug: def.slug,
              name: def.name,
              description: def.description,
              permissions: [...def.permissions],
              isSystem: def.is_system,
              isActive: true,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          result.push(mapRoleRow(inserted, companyId));
        }
      }
      return result;
    });
  }

  static async bootstrapInitializeSystem(
    data: BootstrapInputData
  ): Promise<{ company: ExtendedCompanyDoc; owner: ExtendedUserDoc; roles: RoleRecord[] }> {
    return withSystemBypassRls(async (tx) => {
      // Advisory lock to prevent concurrent bootstrap race
      await tx.execute(sql`SELECT pg_advisory_xact_lock(74829103)`);

      const existingSettings = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.singletonKey, 'default'))
        .limit(1);
      if (existingSettings[0]?.setupCompleted) {
        throw new Error('SETUP_ALREADY_COMPLETED');
      }

      const [activeOwnerCnt] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.role, 'owner'), eq(users.isActive, true)));
      if ((activeOwnerCnt?.count ?? 0) > 0) {
        throw new Error('SETUP_ALREADY_COMPLETED');
      }

      const now = new Date();
      let companyRow = (
        await tx.select().from(companies).where(eq(companies.isPrimary, true)).limit(1)
      )[0];
      if (!companyRow) {
        companyRow = (await tx.select().from(companies).orderBy(asc(companies.createdAt)).limit(1))[0];
      }

      if (!companyRow) {
        const compUuid = crypto.randomUUID();
        const [insertedComp] = await tx
          .insert(companies)
          .values({
            id: compUuid,
            legacyCompanyId: compUuid,
            name: data.companyName,
            businessType: 'Jute Manufacturing & Trading',
            isPrimary: true,
            timezone: data.timezone,
            currency: data.currency,
            invoicePrefix: 'INV',
            financialYearStartMonth: data.financialYearStartMonth,
            version: 1,
            address: data.address ?? null,
            gstNumber: data.gstNumber ?? null,
            email: data.companyEmail ?? data.ownerEmail,
            phone: data.companyPhone ?? data.ownerPhone ?? null,
            workspaceSettings: {
              ai_assistant_enabled: true,
              ai_order_intelligence_enabled: true,
              ai_notebook_enabled: true,
            },
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        companyRow = insertedComp;
      } else {
        const [updatedComp] = await tx
          .update(companies)
          .set({
            name: data.companyName,
            isPrimary: true,
            timezone: data.timezone,
            currency: data.currency,
            financialYearStartMonth: data.financialYearStartMonth,
            ...(data.address !== undefined ? { address: data.address } : {}),
            ...(data.gstNumber !== undefined ? { gstNumber: data.gstNumber } : {}),
            ...(data.companyEmail !== undefined ? { email: data.companyEmail } : {}),
            ...(data.companyPhone !== undefined ? { phone: data.companyPhone } : {}),
            updatedAt: now,
          })
          .where(eq(companies.id, companyRow.id))
          .returning();
        companyRow = updatedComp;
      }

      const seededRoles: RoleRecord[] = [];
      for (const def of DEFAULT_ROLE_DEFINITIONS) {
        const existingRole = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.companyId, companyRow.id), eq(roles.slug, def.slug)))
          .limit(1);
        if (existingRole[0]) {
          seededRoles.push(mapRoleRow(existingRole[0], companyRow.legacyCompanyId));
        } else {
          const [insRole] = await tx
            .insert(roles)
            .values({
              companyId: companyRow.id,
              slug: def.slug,
              name: def.name,
              description: def.description,
              permissions: [...def.permissions],
              isSystem: def.is_system,
              isActive: true,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          seededRoles.push(mapRoleRow(insRole, companyRow.legacyCompanyId));
        }
      }

      // Seed default approval rules
      for (const rule of [
        {
          actionType: 'LARGE_INVOICE',
          label: 'Large Invoice Approval',
          description: 'Require approval before creating or converting invoices above the configured amount.',
          enabled: false,
          thresholdAmount: '100000.00',
          requiredPermission: 'invoices.approve',
          approverRoleSlugs: ['owner', 'admin'],
        },
        {
          actionType: 'PAYMENT_REVERSAL',
          label: 'Payment & Ledger Reversal',
          description: 'Require approval before reversing posted ledger journal groups or payments.',
          enabled: true,
          thresholdAmount: null,
          requiredPermission: 'financial_ledger.approve',
          approverRoleSlugs: ['owner', 'accountant'],
        },
        {
          actionType: 'PRICE_CHANGE',
          label: 'Significant Price Change',
          description: 'Require approval when product selling or cost price changes beyond threshold.',
          enabled: false,
          thresholdAmount: '50000.00',
          requiredPermission: 'inventory.approve',
          approverRoleSlugs: ['owner', 'admin'],
        },
        {
          actionType: 'FINANCIAL_ADJUSTMENT',
          label: 'Sensitive Financial Adjustment',
          description: 'Require approval for manual profit overrides or expense adjustments above threshold.',
          enabled: false,
          thresholdAmount: '25000.00',
          requiredPermission: 'approvals.approve',
          approverRoleSlugs: ['owner'],
        },
      ]) {
        await tx
          .insert(approvalRules)
          .values({
            companyId: companyRow.id,
            ...rule,
          })
          .onConflictDoNothing();
      }

      const ownerUuid = crypto.randomUUID();
      const [ownerRow] = await tx
        .insert(users)
        .values({
          id: ownerUuid,
          companyId: companyRow.id,
          legacyCompanyId: companyRow.legacyCompanyId,
          name: data.ownerName,
          email: data.ownerEmail.trim().toLowerCase(),
          username: data.ownerUsername.trim().toLowerCase(),
          passwordHash: data.passwordHash,
          phone: data.ownerPhone ?? null,
          role: 'owner',
          subscription: 'internal',
          isActive: true,
          mustChangePassword: false,
          failedLoginAttempts: 0,
          tokenVersion: 1,
          twoFactorEnabled: false,
          notifications: { comments: true, weekly_summary: false, updates: true },
          createdAt: now,
          updatedAt: now,
          lastLogin: now,
        })
        .returning();

      await tx
        .insert(companyMemberships)
        .values({
          companyId: companyRow.id,
          userId: ownerRow.id,
          role: 'owner',
          isDefault: true,
        })
        .onConflictDoNothing();

      const ownerRole = seededRoles.find((r) => r.slug === 'owner')!;
      await tx.insert(userRoles).values({
        companyId: companyRow.id,
        userId: ownerRow.id,
        roleId: ownerRole.id,
        assignedBy: ownerRow.id,
      });

      if (existingSettings[0]) {
        await tx
          .update(systemSettings)
          .set({
            primaryCompanyId: companyRow.id,
            setupCompleted: true,
            setupCompletedAt: now,
            setupCompletedBy: ownerRow.id,
            updatedAt: now,
          })
          .where(eq(systemSettings.id, existingSettings[0].id));
      } else {
        await tx.insert(systemSettings).values({
          singletonKey: 'default',
          primaryCompanyId: companyRow.id,
          setupCompleted: true,
          setupCompletedAt: now,
          setupCompletedBy: ownerRow.id,
        });
      }

      return {
        company: mapExtendedCompany(companyRow),
        owner: mapExtendedUser(ownerRow),
        roles: seededRoles,
      };
    });
  }

  static async findUserByIdentifier(identifier: string): Promise<ExtendedUserDoc | null> {
    const clean = identifier.trim().toLowerCase();
    if (!clean) return null;
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(users)
        .where(or(eq(users.email, clean), sql`lower(${users.username}) = ${clean}`))
        .limit(1);
      return rows[0] ? mapExtendedUser(rows[0]) : null;
    });
  }

  static async findUserById(userId: string): Promise<ExtendedUserDoc | null> {
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(users)
        .where(buildIdMatchFilter(users.id, users.legacyMongoId, userId))
        .limit(1);
      return rows[0] ? mapExtendedUser(rows[0]) : null;
    });
  }

  static async listUsers(companyId: string): Promise<ExtendedUserDoc[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return [];
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(users)
        .where(eq(users.companyId, companyUuid))
        .orderBy(asc(users.createdAt));
      return rows.map(mapExtendedUser);
    });
  }

  static async createStaffUser(
    companyId: string,
    data: {
      name: string;
      email: string;
      username?: string | null;
      passwordHash: string;
      phone?: string | null;
      location?: string | null;
      primaryRoleSlug: UserRole;
      roleIds: string[];
      mustChangePassword: boolean;
      assignedBy?: string | null;
    }
  ): Promise<ExtendedUserDoc> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${companyId}`);
    const userUuid = crypto.randomUUID();
    const now = new Date();
    const assignedByUuid = data.assignedBy && isUuid(data.assignedBy) ? data.assignedBy.toLowerCase() : null;

    return withSystemBypassRls(async (tx) => {
      const [inserted] = await tx
        .insert(users)
        .values({
          id: userUuid,
          companyId: companyUuid,
          legacyCompanyId: companyId,
          name: data.name,
          email: data.email.trim().toLowerCase(),
          username: data.username ? data.username.trim().toLowerCase() : null,
          passwordHash: data.passwordHash,
          phone: data.phone ?? null,
          location: data.location ?? null,
          role: data.primaryRoleSlug,
          subscription: 'internal',
          isActive: true,
          mustChangePassword: data.mustChangePassword,
          failedLoginAttempts: 0,
          tokenVersion: 1,
          twoFactorEnabled: false,
          notifications: { comments: true, weekly_summary: false, updates: true },
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx
        .insert(companyMemberships)
        .values({
          companyId: companyUuid,
          userId: userUuid,
          role: data.primaryRoleSlug,
          isDefault: true,
        })
        .onConflictDoNothing();

      for (const roleId of data.roleIds) {
        if (isUuid(roleId)) {
          await tx
            .insert(userRoles)
            .values({
              companyId: companyUuid,
              userId: userUuid,
              roleId: roleId.toLowerCase(),
              assignedBy: assignedByUuid,
              createdAt: now,
            })
            .onConflictDoNothing();
        }
      }

      return mapExtendedUser(inserted);
    });
  }

  static async updateUserFields(
    userId: string,
    patch: Partial<ExtendedUserDoc>
  ): Promise<ExtendedUserDoc | null> {
    return withSystemBypassRls(async (tx) => {
      const setData: Record<string, unknown> = { updatedAt: new Date() };
      if (patch.name !== undefined) setData.name = patch.name;
      if (patch.email !== undefined) setData.email = patch.email.trim().toLowerCase();
      if (patch.username !== undefined) setData.username = patch.username ? patch.username.trim().toLowerCase() : null;
      if (patch.password !== undefined) setData.passwordHash = patch.password;
      if (patch.phone !== undefined) setData.phone = patch.phone;
      if (patch.location !== undefined) setData.location = patch.location;
      if (patch.role !== undefined) setData.role = patch.role;
      if (patch.is_active !== undefined) setData.isActive = patch.is_active;
      if (patch.must_change_password !== undefined) setData.mustChangePassword = patch.must_change_password;
      if (patch.failed_login_attempts !== undefined) setData.failedLoginAttempts = patch.failed_login_attempts;
      if (patch.locked_until !== undefined) setData.lockedUntil = patch.locked_until;
      if (patch.token_version !== undefined) setData.tokenVersion = patch.token_version;
      if (patch.two_factor_enabled !== undefined) setData.twoFactorEnabled = patch.two_factor_enabled;
      if (patch.two_factor_secret_encrypted !== undefined) {
        setData.twoFactorSecretEncrypted = patch.two_factor_secret_encrypted;
      }
      if (patch.two_factor_recovery_codes !== undefined) {
        setData.twoFactorRecoveryCodes = patch.two_factor_recovery_codes;
      }
      if (patch.deactivated_at !== undefined) setData.deactivatedAt = patch.deactivated_at;
      if (patch.deactivated_by !== undefined) {
        setData.deactivatedBy =
          patch.deactivated_by && isUuid(patch.deactivated_by) ? patch.deactivated_by.toLowerCase() : null;
      }
      if (patch.last_login !== undefined) setData.lastLogin = patch.last_login;

      const rows = await tx
        .update(users)
        .set(setData)
        .where(buildIdMatchFilter(users.id, users.legacyMongoId, userId))
        .returning();
      return rows[0] ? mapExtendedUser(rows[0]) : null;
    });
  }

  static async incrementTokenVersion(userId: string): Promise<number> {
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .update(users)
        .set({
          tokenVersion: sql`${users.tokenVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(buildIdMatchFilter(users.id, users.legacyMongoId, userId))
        .returning({ tokenVersion: users.tokenVersion });
      return rows[0]?.tokenVersion ?? 2;
    });
  }

  static async listRoles(companyId: string): Promise<RoleRecord[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return [];
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(roles)
        .where(eq(roles.companyId, companyUuid))
        .orderBy(desc(roles.isSystem), asc(roles.name));
      return rows.map((r) => mapRoleRow(r, companyId));
    });
  }

  static async findRoleById(companyId: string, roleId: string): Promise<RoleRecord | null> {
    if (!isUuid(roleId)) return null;
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.companyId, companyUuid), eq(roles.id, roleId.toLowerCase())))
        .limit(1);
      return rows[0] ? mapRoleRow(rows[0], companyId) : null;
    });
  }

  static async findRoleBySlug(companyId: string, slug: string): Promise<RoleRecord | null> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.companyId, companyUuid), eq(roles.slug, slug.toLowerCase())))
        .limit(1);
      return rows[0] ? mapRoleRow(rows[0], companyId) : null;
    });
  }

  static async createRole(
    companyId: string,
    data: { slug: string; name: string; description: string; permissions: PermissionKey[]; is_active?: boolean }
  ): Promise<RoleRecord> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${companyId}`);
    return withTenantPgSession(companyUuid, async (tx) => {
      const now = new Date();
      const [inserted] = await tx
        .insert(roles)
        .values({
          companyId: companyUuid,
          slug: data.slug,
          name: data.name,
          description: data.description,
          permissions: data.permissions,
          isSystem: false,
          isActive: data.is_active ?? true,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return mapRoleRow(inserted, companyId);
    });
  }

  static async updateRole(
    companyId: string,
    roleId: string,
    patch: Partial<Pick<RoleRecord, 'name' | 'description' | 'permissions' | 'is_active'>>
  ): Promise<RoleRecord | null> {
    if (!isUuid(roleId)) return null;
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .update(roles)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.permissions !== undefined ? { permissions: patch.permissions } : {}),
          ...(patch.is_active !== undefined ? { isActive: patch.is_active } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(roles.companyId, companyUuid), eq(roles.id, roleId.toLowerCase())))
        .returning();
      return rows[0] ? mapRoleRow(rows[0], companyId) : null;
    });
  }

  static async deleteRole(companyId: string, roleId: string): Promise<boolean> {
    if (!isUuid(roleId)) return false;
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return false;
    return withTenantPgSession(companyUuid, async (tx) => {
      const deleted = await tx
        .delete(roles)
        .where(and(eq(roles.companyId, companyUuid), eq(roles.id, roleId.toLowerCase())))
        .returning({ id: roles.id });
      return deleted.length > 0;
    });
  }

  static async countUsersWithRole(companyId: string, roleId: string): Promise<number> {
    if (!isUuid(roleId)) return 0;
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return 0;
    return withTenantPgSession(companyUuid, async (tx) => {
      const [cnt] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(userRoles)
        .where(and(eq(userRoles.companyId, companyUuid), eq(userRoles.roleId, roleId.toLowerCase())));
      return cnt?.count ?? 0;
    });
  }

  static async getUserRoles(companyId: string, userId: string): Promise<RoleRecord[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return [];
    const userUuid = await withSystemBypassRls((tx) => resolveUserPgUuid(tx, userId));
    if (!userUuid) return [];
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select({ role: roles })
        .from(userRoles)
        .innerJoin(roles, eq(userRoles.roleId, roles.id))
        .where(and(eq(userRoles.companyId, companyUuid), eq(userRoles.userId, userUuid)));
      return rows.map((r) => mapRoleRow(r.role, companyId));
    });
  }

  static async getAllUserRoleMappings(companyId: string): Promise<{ user_id: string; role_id: string }[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return [];
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select({ user_id: userRoles.userId, role_id: userRoles.roleId })
        .from(userRoles)
        .where(eq(userRoles.companyId, companyUuid));
      return rows;
    });
  }

  static async setUserRoles(
    companyId: string,
    userId: string,
    roleIds: string[],
    assignedBy?: string | null
  ): Promise<void> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    if (!companyUuid) return;
    const userUuid = await withSystemBypassRls((tx) => resolveUserPgUuid(tx, userId));
    if (!userUuid) return;
    const assignedByUuid = assignedBy ? await withSystemBypassRls((tx) => resolveUserPgUuid(tx, assignedBy)) : null;
    await withTenantPgSession(companyUuid, async (tx) => {
      await tx
        .delete(userRoles)
        .where(and(eq(userRoles.companyId, companyUuid), eq(userRoles.userId, userUuid)));
      const now = new Date();
      for (const roleId of roleIds) {
        if (isUuid(roleId)) {
          await tx
            .insert(userRoles)
            .values({
              companyId: companyUuid,
              userId: userUuid,
              roleId: roleId.toLowerCase(),
              assignedBy: assignedByUuid,
              createdAt: now,
            })
            .onConflictDoNothing();
        }
      }
    });
  }

  static async createSession(
    data: Omit<UserSessionRecord, 'id' | 'created_at' | 'last_used_at' | 'revoked_at' | 'revoked_reason'>
  ): Promise<UserSessionRecord> {
    const companyUuid = await resolveCompanyPgUuid(data.company_id);
    if (!companyUuid) throw new Error(`Company not found in PG: ${data.company_id}`);
    const userUuid = await withSystemBypassRls((tx) => resolveUserPgUuid(tx, data.user_id));
    if (!userUuid) throw new Error(`User not found in PG: ${data.user_id}`);
    return withTenantPgSession(companyUuid, async (tx) => {
      const now = new Date();
      const [inserted] = await tx
        .insert(userSessions)
        .values({
          companyId: companyUuid,
          userId: userUuid,
          refreshTokenHash: data.refresh_token_hash,
          ipAddress: data.ip_address ?? null,
          userAgent: data.user_agent ?? null,
          expiresAt: data.expires_at,
          lastUsedAt: now,
          createdAt: now,
        })
        .returning();
      return mapSessionRow(inserted, data.company_id);
    });
  }

  static async findSessionById(sessionId: string): Promise<UserSessionRecord | null> {
    if (!isUuid(sessionId)) return null;
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(userSessions)
        .where(eq(userSessions.id, sessionId.toLowerCase()))
        .limit(1);
      if (!rows[0]) return null;
      return mapSessionRow(rows[0], rows[0].companyId);
    });
  }

  static async rotateSessionRefreshToken(
    sessionId: string,
    newRefreshHash: string,
    expiresAt: Date
  ): Promise<UserSessionRecord | null> {
    if (!isUuid(sessionId)) return null;
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .update(userSessions)
        .set({
          refreshTokenHash: newRefreshHash,
          expiresAt,
          lastUsedAt: new Date(),
        })
        .where(and(eq(userSessions.id, sessionId.toLowerCase()), isNull(userSessions.revokedAt)))
        .returning();
      return rows[0] ? mapSessionRow(rows[0], rows[0].companyId) : null;
    });
  }

  static async revokeSession(sessionId: string, reason = 'logout'): Promise<void> {
    if (!isUuid(sessionId)) return;
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(userSessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(and(eq(userSessions.id, sessionId.toLowerCase()), isNull(userSessions.revokedAt)));
    });
  }

  static async revokeAllUserSessions(userId: string, reason = 'logout_all'): Promise<void> {
    await withSystemBypassRls(async (tx) => {
      const userUuid = await resolveUserPgUuid(tx, userId);
      if (!userUuid) return;
      await tx
        .update(userSessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(and(eq(userSessions.userId, userUuid), isNull(userSessions.revokedAt)));
    });
  }

  static async listUserSessions(userId: string): Promise<UserSessionRecord[]> {
    return withSystemBypassRls(async (tx) => {
      const userUuid = await resolveUserPgUuid(tx, userId);
      if (!userUuid) return [];
      const rows = await tx
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, userUuid))
        .orderBy(desc(userSessions.createdAt))
        .limit(30);
      return rows.map((r) => mapSessionRow(r, r.companyId));
    });
  }

  static async recordLoginEvent(
    event: Omit<LoginHistoryRecord, 'id' | 'created_at'>
  ): Promise<LoginHistoryRecord> {
    const companyUuid = event.company_id ? await resolveCompanyPgUuid(event.company_id) : null;
    const userUuid = event.user_id && isUuid(event.user_id) ? event.user_id.toLowerCase() : null;
    return withSystemBypassRls(async (tx) => {
      const [inserted] = await tx
        .insert(loginHistory)
        .values({
          companyId: companyUuid,
          userId: userUuid,
          identifier: event.identifier,
          eventType: event.event_type,
          success: event.success,
          failureReason: event.failure_reason ?? null,
          ipAddress: event.ip_address ?? null,
          userAgent: event.user_agent ?? null,
          requestId: event.request_id ?? null,
          createdAt: new Date(),
        })
        .returning();
      return {
        id: inserted.id,
        company_id: inserted.companyId ?? null,
        user_id: inserted.userId ?? null,
        identifier: inserted.identifier,
        event_type: inserted.eventType,
        success: inserted.success,
        failure_reason: inserted.failureReason ?? null,
        ip_address: inserted.ipAddress ?? null,
        user_agent: inserted.userAgent ?? null,
        request_id: inserted.requestId ?? null,
        created_at: inserted.createdAt,
      };
    });
  }

  static async listLoginHistory(
    companyId: string,
    userId?: string,
    limit = 50
  ): Promise<LoginHistoryRecord[]> {
    const companyUuid = await resolveCompanyPgUuid(companyId);
    return withSystemBypassRls(async (tx) => {
      const conds = [
        companyUuid ? or(eq(loginHistory.companyId, companyUuid), isNull(loginHistory.companyId)) : isNull(loginHistory.companyId),
      ];
      if (userId && isUuid(userId)) {
        conds.push(eq(loginHistory.userId, userId.toLowerCase()));
      }
      const rows = await tx
        .select()
        .from(loginHistory)
        .where(and(...conds))
        .orderBy(desc(loginHistory.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        company_id: r.companyId ?? null,
        user_id: r.userId ?? null,
        identifier: r.identifier,
        event_type: r.eventType,
        success: r.success,
        failure_reason: r.failureReason ?? null,
        ip_address: r.ipAddress ?? null,
        user_agent: r.userAgent ?? null,
        request_id: r.requestId ?? null,
        created_at: r.createdAt,
      }));
    });
  }

  static async createPasswordResetToken(data: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    createdBy?: string | null;
  }): Promise<PasswordResetTokenRecord> {
    return withSystemBypassRls(async (tx) => {
      const userUuid = await resolveUserPgUuid(tx, data.userId);
      if (!userUuid) throw new Error(`User not found in PG: ${data.userId}`);
      const createdByUuid = data.createdBy ? await resolveUserPgUuid(tx, data.createdBy) : null;
      const [inserted] = await tx
        .insert(passwordResetTokens)
        .values({
          userId: userUuid,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          createdBy: createdByUuid,
          createdAt: new Date(),
        })
        .returning();
      return {
        id: inserted.id,
        user_id: inserted.userId,
        token_hash: inserted.tokenHash,
        expires_at: inserted.expiresAt,
        used_at: inserted.usedAt ?? null,
        created_by: inserted.createdBy ?? null,
        created_at: inserted.createdAt,
      };
    });
  }

  static async findValidPasswordResetToken(tokenHash: string): Promise<PasswordResetTokenRecord | null> {
    return withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.tokenHash, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date())
          )
        )
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        user_id: r.userId,
        token_hash: r.tokenHash,
        expires_at: r.expiresAt,
        used_at: r.usedAt ?? null,
        created_by: r.createdBy ?? null,
        created_at: r.createdAt,
      };
    });
  }

  static async markPasswordResetTokenUsed(id: string): Promise<void> {
    if (!isUuid(id)) return;
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(eq(passwordResetTokens.id, id.toLowerCase()));
    });
  }
}

import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import {
  DEFAULT_ROLE_DEFINITIONS,
  type PermissionCombinationMode,
  type PermissionKey,
  type UserRole,
} from '@insightloop/shared';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgRbacRepository } from '../../db/pg/rbac.pg.js';
import type { CompanyDoc, UserDoc } from '../auth/auth.repository.js';

export interface SystemSettingsRecord {
  id: string;
  primary_company_id: string | null;
  setup_completed: boolean;
  setup_completed_at: Date | null;
  setup_completed_by: string | null;
  permission_combination_mode: PermissionCombinationMode;
  require_2fa_for_owners: boolean;
  require_2fa_for_all: boolean;
  max_failed_login_attempts: number;
  lockout_duration_minutes: number;
  session_idle_timeout_minutes: number;
}

export interface ExtendedCompanyDoc extends CompanyDoc {
  is_primary?: boolean;
  timezone?: string;
  currency?: string;
  invoice_prefix?: string;
  financial_year_start_month?: number;
  version?: number;
}

export interface ExtendedUserDoc extends UserDoc {
  is_active?: boolean;
  must_change_password?: boolean;
  failed_login_attempts?: number;
  locked_until?: Date | null;
  token_version?: number;
  two_factor_enabled?: boolean;
  two_factor_secret_encrypted?: string | null;
  two_factor_recovery_codes?: string[] | null;
  deactivated_at?: Date | null;
  deactivated_by?: string | null;
  updated_at?: Date;
}

export interface RoleRecord {
  id: string;
  company_id: string;
  slug: string;
  name: string;
  description: string;
  permissions: PermissionKey[];
  is_system: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface UserSessionRecord {
  id: string;
  company_id: string;
  user_id: string;
  refresh_token_hash: string;
  ip_address: string | null;
  user_agent: string | null;
  expires_at: Date;
  last_used_at: Date;
  revoked_at: Date | null;
  revoked_reason: string | null;
  created_at: Date;
}

export interface LoginHistoryRecord {
  id: string;
  company_id: string | null;
  user_id: string | null;
  identifier: string;
  event_type: string;
  success: boolean;
  failure_reason: string | null;
  ip_address: string | null;
  user_agent: string | null;
  request_id: string | null;
  created_at: Date;
}

export interface PasswordResetTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  used_at: Date | null;
  created_by: string | null;
  created_at: Date;
}

export interface BootstrapInputData {
  ownerName: string;
  ownerEmail: string;
  ownerUsername: string;
  ownerPhone?: string;
  passwordHash: string;
  companyName: string;
  timezone: string;
  currency: string;
  financialYearStartMonth: number;
  address?: string;
  gstNumber?: string;
  companyEmail?: string;
  companyPhone?: string;
}

class MongoRbacRepository {
  static async getSystemSettings(): Promise<SystemSettingsRecord | null> {
    const col = getCollection<SystemSettingsRecord & { _id?: ObjectId; singleton_key?: string }>('system_settings');
    const doc = await col.findOne({ singleton_key: 'default' });
    if (!doc) return null;
    return {
      ...doc,
      id: doc.id ?? doc._id?.toString() ?? 'default',
    };
  }

  static async upsertSystemSettings(
    patch: Partial<Omit<SystemSettingsRecord, 'id'>>
  ): Promise<SystemSettingsRecord> {
    const col = getCollection<SystemSettingsRecord & { _id?: ObjectId; singleton_key: string }>('system_settings');
    const existing = await col.findOne({ singleton_key: 'default' });
    const now = new Date();
    if (existing) {
      const updated = { ...existing, ...patch, updated_at: now };
      await col.updateOne({ singleton_key: 'default' }, { $set: { ...patch, updated_at: now } });
      return { ...updated, id: existing.id ?? existing._id?.toString() ?? 'default' };
    }
    const id = crypto.randomUUID();
    const record: SystemSettingsRecord & { singleton_key: string } = {
      id,
      singleton_key: 'default',
      primary_company_id: patch.primary_company_id ?? null,
      setup_completed: patch.setup_completed ?? false,
      setup_completed_at: patch.setup_completed_at ?? null,
      setup_completed_by: patch.setup_completed_by ?? null,
      permission_combination_mode: patch.permission_combination_mode ?? 'union',
      require_2fa_for_owners: patch.require_2fa_for_owners ?? false,
      require_2fa_for_all: patch.require_2fa_for_all ?? false,
      max_failed_login_attempts: patch.max_failed_login_attempts ?? 5,
      lockout_duration_minutes: patch.lockout_duration_minutes ?? 15,
      session_idle_timeout_minutes: patch.session_idle_timeout_minutes ?? 480,
    };
    await col.insertOne(record);
    return record;
  }

  static async getPrimaryCompany(): Promise<ExtendedCompanyDoc | null> {
    const col = getCollection<ExtendedCompanyDoc>('company');
    const primary = await col.findOne({ is_primary: true });
    if (primary) return primary;
    const shiv = await col.findOne({ name: { $regex: /^shiv shambhu jute$/i } });
    if (shiv) return shiv;
    const all = await col.find({}).limit(2).toArray();
    return all.length >= 1 ? all[0] : null;
  }

  static async countActiveOwners(companyId?: string): Promise<number> {
    const usersCol = getCollection<ExtendedUserDoc>('user');
    const rolesCol = getCollection<RoleRecord>('roles');
    const userRolesCol = getCollection<{ user_id: string; role_id: string; company_id: string }>('user_roles');

    if (companyId) {
      const ownerRole = await rolesCol.findOne({ company_id: companyId, slug: 'owner', is_active: true });
      if (ownerRole) {
        const assignments = await userRolesCol.find({ company_id: companyId, role_id: ownerRole.id }).toArray();
        if (assignments.length > 0) {
          const userIds = assignments.map((a) => new ObjectId(a.user_id));
          return usersCol.countDocuments({
            _id: { $in: userIds },
            is_active: { $ne: false },
          });
        }
      }
    }
    return usersCol.countDocuments({
      $or: [{ role: 'owner' }, { role: { $exists: false } }],
      is_active: { $ne: false },
    });
  }

  static async seedDefaultRolesForCompany(companyId: string): Promise<RoleRecord[]> {
    const col = getCollection<RoleRecord>('roles');
    const now = new Date();
    const seeded: RoleRecord[] = [];
    for (const def of DEFAULT_ROLE_DEFINITIONS) {
      const existing = await col.findOne({ company_id: companyId, slug: def.slug });
      if (existing) {
        seeded.push(existing);
      } else {
        const rec: RoleRecord = {
          id: crypto.randomUUID(),
          company_id: companyId,
          slug: def.slug,
          name: def.name,
          description: def.description,
          permissions: [...def.permissions],
          is_system: def.is_system,
          is_active: true,
          created_at: now,
          updated_at: now,
        };
        await col.insertOne(rec);
        seeded.push(rec);
      }
    }
    return seeded;
  }

  static async bootstrapInitializeSystem(
    data: BootstrapInputData
  ): Promise<{ company: ExtendedCompanyDoc; owner: ExtendedUserDoc; roles: RoleRecord[] }> {
    const settingsCol = getCollection<
      SystemSettingsRecord & { _id?: ObjectId; singleton_key: string; bootstrap_lock?: boolean }
    >('system_settings');
    await settingsCol.createIndex({ singleton_key: 1 }, { unique: true });
    const lockClaim = await settingsCol.findOneAndUpdate(
      {
        singleton_key: 'default',
        setup_completed: { $ne: true },
        bootstrap_lock: { $ne: true },
      },
      {
        $set: { bootstrap_lock: true },
        $setOnInsert: {
          id: crypto.randomUUID(),
          singleton_key: 'default',
          primary_company_id: null,
          setup_completed: false,
          setup_completed_at: null,
          setup_completed_by: null,
          permission_combination_mode: 'union',
          require_2fa_for_owners: false,
          require_2fa_for_all: false,
          max_failed_login_attempts: 5,
          lockout_duration_minutes: 15,
          session_idle_timeout_minutes: 480,
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).catch(() => null);

    if (!lockClaim) {
      throw new Error('SETUP_ALREADY_COMPLETED');
    }

    try {
      const companiesCol = getCollection<ExtendedCompanyDoc>('company');
      const usersCol = getCollection<ExtendedUserDoc>('user');
      const userRolesCol = getCollection<{ id: string; company_id: string; user_id: string; role_id: string; created_at: Date }>('user_roles');

      const existingOwners = await this.countActiveOwners();
      if (existingOwners > 0) {
        throw new Error('SETUP_ALREADY_COMPLETED');
      }

    const now = new Date();
    let company = await this.getPrimaryCompany();
    if (!company) {
      const compUuid = crypto.randomUUID();
      const compId = new ObjectId();
      const newCompany: ExtendedCompanyDoc = {
        _id: compId,
        company_id: compUuid,
        name: data.companyName,
        business_type: 'Jute Manufacturing & Trading',
        is_primary: true,
        timezone: data.timezone,
        currency: data.currency,
        invoice_prefix: 'INV',
        financial_year_start_month: data.financialYearStartMonth,
        version: 1,
        address: data.address,
        gst_number: data.gstNumber,
        email: data.companyEmail ?? data.ownerEmail,
        phone: data.companyPhone ?? data.ownerPhone,
        workspace_settings: {
          ai_assistant_enabled: true,
          ai_order_intelligence_enabled: true,
          ai_notebook_enabled: true,
        },
        created_at: now,
        updated_at: now,
      };
      await companiesCol.insertOne(newCompany);
      company = newCompany;
    } else {
      await companiesCol.updateOne(
        { _id: company._id },
        {
          $set: {
            name: data.companyName,
            is_primary: true,
            timezone: data.timezone,
            currency: data.currency,
            financial_year_start_month: data.financialYearStartMonth,
            ...(data.address !== undefined ? { address: data.address } : {}),
            ...(data.gstNumber !== undefined ? { gst_number: data.gstNumber } : {}),
            ...(data.companyEmail !== undefined ? { email: data.companyEmail } : {}),
            ...(data.companyPhone !== undefined ? { phone: data.companyPhone } : {}),
            updated_at: now,
          },
        }
      );
      company = (await companiesCol.findOne({ _id: company._id }))!;
    }

    const seededRoles = await this.seedDefaultRolesForCompany(company.company_id);
    const ownerRole = seededRoles.find((r) => r.slug === 'owner')!;

    const ownerId = new ObjectId();
    const ownerDoc: ExtendedUserDoc = {
      _id: ownerId,
      company: company._id,
      company_id: company.company_id,
      name: data.ownerName,
      email: data.ownerEmail.trim().toLowerCase(),
      username: data.ownerUsername.trim().toLowerCase(),
      password: data.passwordHash,
      phone: data.ownerPhone,
      role: 'owner',
      subscription: 'internal',
      is_active: true,
      must_change_password: false,
      failed_login_attempts: 0,
      locked_until: null,
      token_version: 1,
      two_factor_enabled: false,
      notifications: { comments: true, weekly_summary: false, updates: true },
      created_at: now,
      updated_at: now,
      last_login: now,
    };
    await usersCol.insertOne(ownerDoc);
    await userRolesCol.insertOne({
      id: crypto.randomUUID(),
      company_id: company.company_id,
      user_id: ownerId.toString(),
      role_id: ownerRole.id,
      created_at: now,
    });

      await this.upsertSystemSettings({
        primary_company_id: company.company_id,
        setup_completed: true,
        setup_completed_at: now,
        setup_completed_by: ownerId.toString(),
      });
      await settingsCol.updateOne({ singleton_key: 'default' }, { $unset: { bootstrap_lock: '' } });

      return { company, owner: ownerDoc, roles: seededRoles };
    } catch (err) {
      await settingsCol.updateOne({ singleton_key: 'default' }, { $unset: { bootstrap_lock: '' } }).catch(() => undefined);
      throw err;
    }
  }

  static async findUserByIdentifier(identifier: string): Promise<ExtendedUserDoc | null> {
    const clean = identifier.trim().toLowerCase();
    if (!clean) return null;
    const col = getCollection<ExtendedUserDoc>('user');
    return col.findOne({
      $or: [{ email: clean }, { username: clean }],
    });
  }

  static async findUserById(userId: string): Promise<ExtendedUserDoc | null> {
    if (!ObjectId.isValid(userId)) return null;
    return getCollection<ExtendedUserDoc>('user').findOne({ _id: new ObjectId(userId) });
  }

  static async listUsers(companyId: string): Promise<ExtendedUserDoc[]> {
    const col = getCollection<ExtendedUserDoc>('user');
    const comp = await getCollection<ExtendedCompanyDoc>('company').findOne({ company_id: companyId });
    return col
      .find({
        $or: [
          { company_id: companyId },
          ...(comp ? [{ company: comp._id }] : []),
        ],
      })
      .sort({ created_at: 1 })
      .toArray();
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
    const usersCol = getCollection<ExtendedUserDoc>('user');
    const userRolesCol = getCollection<{ id: string; company_id: string; user_id: string; role_id: string; assigned_by?: string | null; created_at: Date }>('user_roles');
    const comp = await getCollection<ExtendedCompanyDoc>('company').findOne({ company_id: companyId });
    const now = new Date();
    const userId = new ObjectId();
    const doc: ExtendedUserDoc = {
      _id: userId,
      company: comp?._id,
      company_id: companyId,
      name: data.name,
      email: data.email.trim().toLowerCase(),
      username: data.username ? data.username.trim().toLowerCase() : undefined,
      password: data.passwordHash,
      phone: data.phone ?? undefined,
      location: data.location ?? undefined,
      role: data.primaryRoleSlug,
      subscription: 'internal',
      is_active: true,
      must_change_password: data.mustChangePassword,
      failed_login_attempts: 0,
      locked_until: null,
      token_version: 1,
      two_factor_enabled: false,
      notifications: { comments: true, weekly_summary: false, updates: true },
      created_at: now,
      updated_at: now,
    };
    await usersCol.insertOne(doc);
    for (const roleId of data.roleIds) {
      await userRolesCol.insertOne({
        id: crypto.randomUUID(),
        company_id: companyId,
        user_id: userId.toString(),
        role_id: roleId,
        assigned_by: data.assignedBy ?? null,
        created_at: now,
      });
    }
    return doc;
  }

  static async updateUserFields(
    userId: string,
    patch: Partial<ExtendedUserDoc>
  ): Promise<ExtendedUserDoc | null> {
    if (!ObjectId.isValid(userId)) return null;
    const col = getCollection<ExtendedUserDoc>('user');
    return col.findOneAndUpdate(
      { _id: new ObjectId(userId) },
      { $set: { ...patch, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async incrementTokenVersion(userId: string): Promise<number> {
    if (!ObjectId.isValid(userId)) return 1;
    const col = getCollection<ExtendedUserDoc>('user');
    const updated = await col.findOneAndUpdate(
      { _id: new ObjectId(userId) },
      { $inc: { token_version: 1 }, $set: { updated_at: new Date() } },
      { returnDocument: 'after' }
    );
    return updated?.token_version ?? 2;
  }

  static async listRoles(companyId: string): Promise<RoleRecord[]> {
    return getCollection<RoleRecord>('roles')
      .find({ company_id: companyId })
      .sort({ is_system: -1, name: 1 })
      .toArray();
  }

  static async findRoleById(companyId: string, roleId: string): Promise<RoleRecord | null> {
    return getCollection<RoleRecord>('roles').findOne({ company_id: companyId, id: roleId });
  }

  static async findRoleBySlug(companyId: string, slug: string): Promise<RoleRecord | null> {
    return getCollection<RoleRecord>('roles').findOne({ company_id: companyId, slug: slug.toLowerCase() });
  }

  static async createRole(
    companyId: string,
    data: { slug: string; name: string; description: string; permissions: PermissionKey[]; is_active?: boolean }
  ): Promise<RoleRecord> {
    const now = new Date();
    const rec: RoleRecord = {
      id: crypto.randomUUID(),
      company_id: companyId,
      slug: data.slug,
      name: data.name,
      description: data.description,
      permissions: data.permissions,
      is_system: false,
      is_active: data.is_active ?? true,
      created_at: now,
      updated_at: now,
    };
    await getCollection<RoleRecord>('roles').insertOne(rec);
    return rec;
  }

  static async updateRole(
    companyId: string,
    roleId: string,
    patch: Partial<Pick<RoleRecord, 'name' | 'description' | 'permissions' | 'is_active'>>
  ): Promise<RoleRecord | null> {
    return getCollection<RoleRecord>('roles').findOneAndUpdate(
      { company_id: companyId, id: roleId },
      { $set: { ...patch, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async deleteRole(companyId: string, roleId: string): Promise<boolean> {
    const res = await getCollection<RoleRecord>('roles').deleteOne({ company_id: companyId, id: roleId });
    await getCollection('user_roles').deleteMany({ company_id: companyId, role_id: roleId });
    return res.deletedCount > 0;
  }

  static async countUsersWithRole(companyId: string, roleId: string): Promise<number> {
    return getCollection('user_roles').countDocuments({ company_id: companyId, role_id: roleId });
  }

  static async getUserRoles(companyId: string, userId: string): Promise<RoleRecord[]> {
    const assignments = await getCollection<{ user_id: string; role_id: string }>('user_roles')
      .find({ company_id: companyId, user_id: userId })
      .toArray();
    if (assignments.length === 0) return [];
    const roleIds = assignments.map((a) => a.role_id);
    return getCollection<RoleRecord>('roles')
      .find({ company_id: companyId, id: { $in: roleIds } })
      .toArray();
  }

  static async getAllUserRoleMappings(companyId: string): Promise<{ user_id: string; role_id: string }[]> {
    return getCollection<{ user_id: string; role_id: string }>('user_roles')
      .find({ company_id: companyId })
      .toArray();
  }

  static async setUserRoles(
    companyId: string,
    userId: string,
    roleIds: string[],
    assignedBy?: string | null
  ): Promise<void> {
    const col = getCollection('user_roles');
    await col.deleteMany({ company_id: companyId, user_id: userId });
    const now = new Date();
    for (const roleId of roleIds) {
      await col.insertOne({
        id: crypto.randomUUID(),
        company_id: companyId,
        user_id: userId,
        role_id: roleId,
        assigned_by: assignedBy ?? null,
        created_at: now,
      });
    }
  }

  static async createSession(data: Omit<UserSessionRecord, 'id' | 'created_at' | 'last_used_at' | 'revoked_at' | 'revoked_reason'>): Promise<UserSessionRecord> {
    const now = new Date();
    const rec: UserSessionRecord = {
      id: crypto.randomUUID(),
      ...data,
      last_used_at: now,
      revoked_at: null,
      revoked_reason: null,
      created_at: now,
    };
    await getCollection<UserSessionRecord>('user_sessions').insertOne(rec);
    return rec;
  }

  static async findSessionById(sessionId: string): Promise<UserSessionRecord | null> {
    return getCollection<UserSessionRecord>('user_sessions').findOne({ id: sessionId });
  }

  static async rotateSessionRefreshToken(
    sessionId: string,
    newRefreshHash: string,
    expiresAt: Date
  ): Promise<UserSessionRecord | null> {
    return getCollection<UserSessionRecord>('user_sessions').findOneAndUpdate(
      { id: sessionId, revoked_at: null },
      { $set: { refresh_token_hash: newRefreshHash, expires_at: expiresAt, last_used_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async revokeSession(sessionId: string, reason = 'logout'): Promise<void> {
    await getCollection<UserSessionRecord>('user_sessions').updateOne(
      { id: sessionId, revoked_at: null },
      { $set: { revoked_at: new Date(), revoked_reason: reason } }
    );
  }

  static async revokeAllUserSessions(userId: string, reason = 'logout_all'): Promise<void> {
    await getCollection<UserSessionRecord>('user_sessions').updateMany(
      { user_id: userId, revoked_at: null },
      { $set: { revoked_at: new Date(), revoked_reason: reason } }
    );
  }

  static async listUserSessions(userId: string): Promise<UserSessionRecord[]> {
    return getCollection<UserSessionRecord>('user_sessions')
      .find({ user_id: userId })
      .sort({ created_at: -1 })
      .limit(30)
      .toArray();
  }

  static async recordLoginEvent(
    event: Omit<LoginHistoryRecord, 'id' | 'created_at'>
  ): Promise<LoginHistoryRecord> {
    const rec: LoginHistoryRecord = {
      id: crypto.randomUUID(),
      ...event,
      created_at: new Date(),
    };
    await getCollection<LoginHistoryRecord>('login_history').insertOne(rec);
    return rec;
  }

  static async listLoginHistory(
    companyId: string,
    userId?: string,
    limit = 50
  ): Promise<LoginHistoryRecord[]> {
    const filter: Record<string, unknown> = {
      $or: [{ company_id: companyId }, { company_id: null }],
    };
    if (userId) filter.user_id = userId;
    return getCollection<LoginHistoryRecord>('login_history')
      .find(filter)
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();
  }

  static async createPasswordResetToken(data: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    createdBy?: string | null;
  }): Promise<PasswordResetTokenRecord> {
    const rec: PasswordResetTokenRecord = {
      id: crypto.randomUUID(),
      user_id: data.userId,
      token_hash: data.tokenHash,
      expires_at: data.expiresAt,
      used_at: null,
      created_by: data.createdBy ?? null,
      created_at: new Date(),
    };
    await getCollection<PasswordResetTokenRecord>('password_reset_tokens').insertOne(rec);
    return rec;
  }

  static async findValidPasswordResetToken(tokenHash: string): Promise<PasswordResetTokenRecord | null> {
    return getCollection<PasswordResetTokenRecord>('password_reset_tokens').findOne({
      token_hash: tokenHash,
      used_at: null,
      expires_at: { $gt: new Date() },
    });
  }

  static async markPasswordResetTokenUsed(id: string): Promise<void> {
    await getCollection<PasswordResetTokenRecord>('password_reset_tokens').updateOne(
      { id },
      { $set: { used_at: new Date() } }
    );
  }
}

export const RbacRepository = createModuleRepoProxy('rbac', MongoRbacRepository, PgRbacRepository);

import crypto from 'node:crypto';
import type { UserRole } from '@insightloop/shared';
import { desc, eq, or } from 'drizzle-orm';
import type { ObjectId } from 'mongodb';
import type { CompanyDoc, UserDoc } from '../../modules/auth/auth.repository.js';
import type { ContactMessageDoc } from '../../modules/contact/contact.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { isUuid, resolveCompanyPgUuid } from '../migration/idMap.js';
import { withSystemBypassRls } from '../postgres.js';
import { companies, companyMemberships, contactMessages, users } from '../schema/index.js';
import { buildIdMatchFilter, idToString, toIdLike } from './compat.js';

function mapCompanyRow(row: typeof companies.$inferSelect): CompanyDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: row.legacyCompanyId,
    name: row.name,
    business_type: row.businessType ?? undefined,
    created_at: row.createdAt,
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

function mapUserRow(row: typeof users.$inferSelect): UserDoc {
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
    company_id: row.legacyCompanyId ?? undefined,
    role: row.role as UserRole,
    subscription: row.subscription,
    notifications: row.notifications ?? undefined,
    created_at: row.createdAt,
    last_login: row.lastLogin ?? undefined,
  };
}

export class PgContactRepository {
  static async insertMessage(doc: Omit<ContactMessageDoc, '_id'>): Promise<ObjectId> {
    const id = crypto.randomUUID();
    await withSystemBypassRls(async (tx) => {
      await tx.insert(contactMessages).values({
        id,
        name: doc.name,
        email: doc.email,
        message: doc.message,
        createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
      });
    });
    return toIdLike(id);
  }

  static async findRecentMessages(limit = 10): Promise<ContactMessageDoc[]> {
    const rows = await withSystemBypassRls((tx) =>
      tx.select().from(contactMessages).orderBy(desc(contactMessages.createdAt)).limit(limit)
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      name: r.name,
      email: r.email,
      message: r.message,
      created_at: r.createdAt,
    }));
  }
}

export class PgAuthRepository {
  static async findUserByEmail(email: string): Promise<UserDoc | null> {
    const normalized = email.trim().toLowerCase();
    const rows = await withSystemBypassRls((tx) =>
      tx.select().from(users).where(eq(users.email, normalized)).limit(1)
    );
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  static async findUserById(id: string | ObjectId): Promise<UserDoc | null> {
    const rows = await withSystemBypassRls((tx) =>
      tx.select().from(users).where(buildIdMatchFilter(users.id, users.legacyMongoId, id)).limit(1)
    );
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  static async updateLastLogin(id: ObjectId | string, newPasswordHash?: string): Promise<void> {
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(users)
        .set({
          lastLogin: new Date(),
          ...(newPasswordHash ? { passwordHash: newPasswordHash } : {}),
        })
        .where(buildIdMatchFilter(users.id, users.legacyMongoId, id));
    });
  }

  static async findCompany(query: { _id?: ObjectId | string; company_id?: string }): Promise<CompanyDoc | null> {
    const rows = await withSystemBypassRls((tx) => {
      if (query._id) {
        return tx
          .select()
          .from(companies)
          .where(buildIdMatchFilter(companies.id, companies.legacyMongoId, query._id))
          .limit(1);
      }
      if (query.company_id) {
        const cid = query.company_id.trim();
        return tx
          .select()
          .from(companies)
          .where(
            isUuid(cid)
              ? or(eq(companies.id, cid.toLowerCase()), eq(companies.legacyCompanyId, cid), eq(companies.legacyMongoId, cid))
              : or(eq(companies.legacyCompanyId, cid), eq(companies.legacyMongoId, cid))
          )
          .limit(1);
      }
      return Promise.resolve([]);
    });
    return rows[0] ? mapCompanyRow(rows[0]) : null;
  }

  static async createCompany(doc: Omit<CompanyDoc, '_id'>): Promise<ObjectId> {
    const pgUuid = crypto.randomUUID();
    const legacyCompanyId = doc.company_id || pgUuid;
    await withSystemBypassRls(async (tx) => {
      await tx.insert(companies).values({
        id: pgUuid,
        legacyCompanyId,
        name: doc.name,
        businessType: doc.business_type ?? null,
        workspaceSettings: doc.workspace_settings ?? null,
        address: doc.address ?? null,
        email: doc.email ?? null,
        phone: doc.phone ?? null,
        gstNumber: doc.gst_number ?? null,
        logoUrl: doc.logo_url ?? null,
        stampUrl: doc.stamp_url ?? null,
        signatureUrl: doc.signature_url ?? null,
        bankAccountNumber: doc.bank_account_number ?? null,
        ifscCode: doc.ifsc_code ?? null,
        bankName: doc.bank_name ?? null,
        branchName: doc.branch_name ?? null,
        createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        updatedAt: new Date(),
      });
    });
    return toIdLike(pgUuid);
  }

  static async createUser(doc: Omit<UserDoc, '_id'>): Promise<ObjectId> {
    const userUuid = crypto.randomUUID();
    const companyRef = idToString(doc.company) || doc.company_id || '';
    const companyUuid = companyRef ? await resolveCompanyPgUuid(companyRef) : null;
    await withSystemBypassRls(async (tx) => {
      await tx.insert(users).values({
        id: userUuid,
        companyId: companyUuid,
        legacyCompanyId: doc.company_id ?? null,
        name: doc.name ?? null,
        email: doc.email.trim().toLowerCase(),
        username: doc.username ?? null,
        passwordHash: doc.password ?? null,
        phone: doc.phone ?? null,
        location: doc.location ?? null,
        profilePic: doc.profile_pic ?? null,
        role: doc.role ?? 'owner',
        subscription: doc.subscription ?? 'free',
        notifications: doc.notifications ?? null,
        createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        lastLogin: doc.last_login instanceof Date ? doc.last_login : null,
      });
      if (companyUuid) {
        await tx
          .insert(companyMemberships)
          .values({
            companyId: companyUuid,
            userId: userUuid,
            role: doc.role ?? 'owner',
            isDefault: true,
          })
          .onConflictDoNothing();
      }
    });
    return toIdLike(userUuid);
  }

  static async deleteCompanyById(id: ObjectId | string): Promise<void> {
    await withSystemBypassRls(async (tx) => {
      await tx.delete(companies).where(buildIdMatchFilter(companies.id, companies.legacyMongoId, id));
    });
  }
}

export class PgProfileRepository {
  static async getUserById(userId: string): Promise<UserDoc | null> {
    return PgAuthRepository.findUserById(userId);
  }

  static async getCompany(scope: TenantScope): Promise<CompanyDoc | null> {
    return PgAuthRepository.findCompany({ company_id: getScopeCompanyId(scope) });
  }

  static async updateUser(userId: string, update: Partial<UserDoc>): Promise<void> {
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(users)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.phone !== undefined ? { phone: update.phone } : {}),
          ...(update.location !== undefined ? { location: update.location } : {}),
          ...(update.profile_pic !== undefined ? { profilePic: update.profile_pic } : {}),
          ...(update.password !== undefined ? { passwordHash: update.password } : {}),
          ...(update.notifications !== undefined ? { notifications: update.notifications } : {}),
          ...(update.subscription !== undefined ? { subscription: update.subscription } : {}),
        })
        .where(buildIdMatchFilter(users.id, users.legacyMongoId, userId));
    });
  }

  static async updateCompany(scope: TenantScope, update: Partial<CompanyDoc>): Promise<void> {
    const cid = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(cid);
    if (!companyUuid) return;
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(companies)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.business_type !== undefined ? { businessType: update.business_type } : {}),
          ...(update.workspace_settings !== undefined ? { workspaceSettings: update.workspace_settings } : {}),
          ...(update.address !== undefined ? { address: update.address } : {}),
          ...(update.email !== undefined ? { email: update.email } : {}),
          ...(update.phone !== undefined ? { phone: update.phone } : {}),
          ...(update.gst_number !== undefined ? { gstNumber: update.gst_number } : {}),
          ...(update.logo_url !== undefined ? { logoUrl: update.logo_url } : {}),
          ...(update.stamp_url !== undefined ? { stampUrl: update.stamp_url } : {}),
          ...(update.signature_url !== undefined ? { signatureUrl: update.signature_url } : {}),
          ...(update.bank_account_number !== undefined ? { bankAccountNumber: update.bank_account_number } : {}),
          ...(update.ifsc_code !== undefined ? { ifscCode: update.ifsc_code } : {}),
          ...(update.bank_name !== undefined ? { bankName: update.bank_name } : {}),
          ...(update.branch_name !== undefined ? { branchName: update.branch_name } : {}),
          updatedAt: new Date(),
        })
        .where(eq(companies.id, companyUuid));
    });
  }
}

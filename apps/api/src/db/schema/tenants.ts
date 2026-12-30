import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const companies = pgTable(
  'companies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyCompanyId: text('legacy_company_id').notNull(),
    legacyMongoId: text('legacy_mongo_id'),
    name: text('name').notNull(),
    businessType: text('business_type'),
    isPrimary: boolean('is_primary').notNull().default(false),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    currency: text('currency').notNull().default('INR'),
    invoicePrefix: text('invoice_prefix').notNull().default('INV'),
    financialYearStartMonth: integer('financial_year_start_month').notNull().default(4),
    version: integer('version').notNull().default(1),
    workspaceSettings: jsonb('workspace_settings').$type<Record<string, boolean>>(),
    address: text('address'),
    email: text('email'),
    phone: text('phone'),
    gstNumber: text('gst_number'),
    logoUrl: text('logo_url'),
    stampUrl: text('stamp_url'),
    signatureUrl: text('signature_url'),
    bankAccountNumber: text('bank_account_number'),
    ifscCode: text('ifsc_code'),
    bankName: text('bank_name'),
    branchName: text('branch_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('companies_legacy_company_id_uidx').on(t.legacyCompanyId),
    uniqueIndex('companies_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
  ]
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'restrict' }),
    legacyCompanyId: text('legacy_company_id'),
    name: text('name'),
    email: text('email').notNull(),
    username: text('username'),
    passwordHash: text('password_hash'),
    phone: text('phone'),
    location: text('location'),
    profilePic: text('profile_pic'),
    role: text('role').notNull().default('owner'),
    subscription: text('subscription').notNull().default('free'),
    isActive: boolean('is_active').notNull().default(true),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    tokenVersion: integer('token_version').notNull().default(1),
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    twoFactorSecretEncrypted: text('two_factor_secret_encrypted'),
    twoFactorRecoveryCodes: jsonb('two_factor_recovery_codes').$type<string[]>(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    deactivatedBy: uuid('deactivated_by'),
    notifications: jsonb('notifications').$type<Record<string, boolean>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    lastLogin: timestamp('last_login', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('users_email_uidx').on(t.email),
    uniqueIndex('users_username_lower_uidx')
      .on(sql`lower(username)`)
      .where(sql`username IS NOT NULL AND username <> ''`),
    uniqueIndex('users_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('users_company_id_idx').on(t.companyId),
    index('users_is_active_idx').on(t.isActive),
  ]
);

export const companyMemberships = pgTable(
  'company_memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('owner'),
    isDefault: boolean('is_default').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('company_memberships_company_user_uidx').on(t.companyId, t.userId),
    index('company_memberships_user_idx').on(t.userId),
  ]
);

export const companySequences = pgTable(
  'company_sequences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    sequenceKey: text('sequence_key').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('company_sequences_company_key_uidx').on(t.companyId, t.sequenceKey)]
);

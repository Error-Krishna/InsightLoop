import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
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
    notifications: jsonb('notifications').$type<Record<string, boolean>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    lastLogin: timestamp('last_login', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('users_email_uidx').on(t.email),
    uniqueIndex('users_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('users_company_id_idx').on(t.companyId),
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

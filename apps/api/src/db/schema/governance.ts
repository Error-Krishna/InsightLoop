import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { companies, users } from './tenants.js';

export const systemSettings = pgTable(
  'system_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    singletonKey: text('singleton_key').notNull().default('default'),
    primaryCompanyId: uuid('primary_company_id').references(() => companies.id, { onDelete: 'restrict' }),
    setupCompleted: boolean('setup_completed').notNull().default(false),
    setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
    setupCompletedBy: uuid('setup_completed_by'),
    permissionCombinationMode: text('permission_combination_mode').notNull().default('union'),
    require2faForOwners: boolean('require_2fa_for_owners').notNull().default(false),
    require2faForAll: boolean('require_2fa_for_all').notNull().default(false),
    maxFailedLoginAttempts: integer('max_failed_login_attempts').notNull().default(5),
    lockoutDurationMinutes: integer('lockout_duration_minutes').notNull().default(15),
    sessionIdleTimeoutMinutes: integer('session_idle_timeout_minutes').notNull().default(480),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('system_settings_singleton_key_uidx').on(t.singletonKey)]
);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('roles_company_slug_uidx').on(t.companyId, t.slug),
    index('roles_company_active_idx').on(t.companyId, t.isActive),
  ]
);

export const userRoles = pgTable(
  'user_roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    assignedBy: uuid('assigned_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('user_roles_user_role_uidx').on(t.userId, t.roleId),
    index('user_roles_company_user_idx').on(t.companyId, t.userId),
    index('user_roles_role_idx').on(t.roleId),
  ]
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('user_sessions_user_active_idx').on(t.userId, t.revokedAt, t.expiresAt),
    index('user_sessions_company_idx').on(t.companyId),
  ]
);

export const loginHistory = pgTable(
  'login_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    identifier: text('identifier').notNull(),
    eventType: text('event_type').notNull(),
    success: boolean('success').notNull(),
    failureReason: text('failure_reason'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('login_history_user_created_idx').on(t.userId, t.createdAt),
    index('login_history_company_created_idx').on(t.companyId, t.createdAt),
  ]
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('password_reset_tokens_hash_uidx').on(t.tokenHash),
    index('password_reset_tokens_user_idx').on(t.userId),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    actorUserId: uuid('actor_user_id'),
    actorEmail: text('actor_email').notNull(),
    actorName: text('actor_name'),
    action: text('action').notNull(),
    module: text('module').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    previousValues: jsonb('previous_values').$type<Record<string, unknown> | null>(),
    newValues: jsonb('new_values').$type<Record<string, unknown> | null>(),
    requestId: text('request_id'),
    ipAddress: text('ip_address'),
    metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('audit_logs_company_created_idx').on(t.companyId, t.createdAt),
    index('audit_logs_company_module_idx').on(t.companyId, t.module, t.createdAt),
    index('audit_logs_company_actor_idx').on(t.companyId, t.actorUserId, t.createdAt),
    index('audit_logs_company_entity_idx').on(t.companyId, t.entityType, t.entityId),
  ]
);

export const approvalRules = pgTable(
  'approval_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    actionType: text('action_type').notNull(),
    label: text('label').notNull(),
    description: text('description').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    thresholdAmount: numeric('threshold_amount', { precision: 14, scale: 2 }),
    requiredPermission: text('required_permission').notNull().default('approvals.approve'),
    approverRoleSlugs: jsonb('approver_role_slugs').$type<string[]>().notNull().default(['owner']),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('approval_rules_company_action_uidx').on(t.companyId, t.actionType),
    index('approval_rules_company_enabled_idx').on(t.companyId, t.enabled),
  ]
);

import { sql } from 'drizzle-orm';
import type {
  WhatsAppAdminPermissions,
  WhatsAppBusinessProfile,
} from '@insightloop/shared';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export interface WhatsAppAdminSessionContext {
  last_topic?: string | null;
  last_customer_name?: string | null;
  last_customer_phone?: string | null;
  last_bill_id?: string | null;
  last_bill_number?: string | null;
  last_report_type?: string | null;
  pending_confirmation?: {
    action_id: string;
    action_type: string;
    summary: string;
    proposal_id?: string | null;
    payload: Record<string, unknown>;
    created_at: string;
  } | null;
  recent_turns?: { role: 'user' | 'assistant'; text: string; timestamp: string }[];
}

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
  fromDriver(value: Buffer | Uint8Array): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
});
import { companies, users } from './tenants.js';
import { bills, workers } from './operations.js';

export const businessNotes = pgTable(
  'business_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    originalText: text('original_text').notNull(),
    channel: text('channel').notNull(),
    authorEmail: text('author_email').notNull(),
    sourceMessageId: text('source_message_id'),
    sourcePhone: text('source_phone'),
    interpretationVersion: integer('interpretation_version').notNull().default(0),
    interpretationStatus: text('interpretation_status').notNull(),
    aiIntent: text('ai_intent'),
    aiConfidence: numeric('ai_confidence', { precision: 5, scale: 4 }),
    aiRationale: text('ai_rationale'),
    clarificationQuestion: text('clarification_question'),
    errorMessage: text('error_message'),
    proposalIds: jsonb('proposal_ids').$type<string[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('business_notes_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('business_notes_company_created_idx').on(t.companyId, t.createdAt),
    index('business_notes_company_source_msg_idx').on(t.companyId, t.sourceMessageId),
  ]
);

export const whatsappConnections = pgTable(
  'whatsapp_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    onboardingMode: text('onboarding_mode').notNull(),
    wabaId: text('waba_id').notNull(),
    phoneNumberId: text('phone_number_id').notNull(),
    displayNumber: text('display_number').notNull(),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    permissions: jsonb('permissions').$type<string[]>().notNull(),
    status: text('status').notNull(),
    connectedBy: text('connected_by').notNull(),
    lastWebhookAt: timestamp('last_webhook_at', { withTimezone: true }),
    lastSendAt: timestamp('last_send_at', { withTimezone: true }),
    lastReceiveAt: timestamp('last_receive_at', { withTimezone: true }),
    lastError: text('last_error'),
    verifiedName: text('verified_name'),
    qualityRating: text('quality_rating'),
    messagingLimitTier: text('messaging_limit_tier'),
    isOfficialBusinessAccount: boolean('is_official_business_account').notNull().default(false),
    coexistenceStatus: text('coexistence_status'),
    businessProfile: jsonb('business_profile').$type<WhatsAppBusinessProfile | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_connections_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('whatsapp_connections_company_uidx').on(t.companyId),
    uniqueIndex('whatsapp_connections_active_provider_phone_uidx')
      .on(t.provider, t.phoneNumberId)
      .where(sql`status IN ('CONNECTED', 'PENDING_SETUP', 'DEGRADED', 'REAUTH_REQUIRED')`),
  ]
);

export const whatsappContacts = pgTable(
  'whatsapp_contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    normalizedPhone: text('normalized_phone').notNull(),
    displayName: text('display_name'),
    linkedCustomerName: text('linked_customer_name'),
    linkedWorkerId: uuid('linked_worker_id').references(() => workers.id, { onDelete: 'set null' }),
    optInStatus: text('opt_in_status'),
    optInSource: text('opt_in_source'),
    optInAt: timestamp('opt_in_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_contacts_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('whatsapp_contacts_company_phone_uidx').on(t.companyId, t.normalizedPhone),
    index('whatsapp_contacts_company_updated_idx').on(t.companyId, t.updatedAt),
  ]
);

export const whatsappConversations = pgTable(
  'whatsapp_conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => whatsappContacts.id, { onDelete: 'cascade' }),
    normalizedPhone: text('normalized_phone').notNull(),
    displayName: text('display_name'),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    lastMessageDirection: text('last_message_direction').notNull().default('inbound'),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).defaultNow().notNull(),
    lastCustomerMessageAt: timestamp('last_customer_message_at', { withTimezone: true }),
    lastIntent: text('last_intent'),
    lastProcessingStatus: text('last_processing_status'),
    unreadCount: integer('unread_count').notNull().default(0),
    hasCustomerMatch: boolean('has_customer_match').notNull().default(false),
    status: text('status').notNull().default('open'),
    automationPaused: boolean('automation_paused').notNull().default(false),
    pausedBy: text('paused_by'),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    assignedTo: text('assigned_to'),
    needsHuman: boolean('needs_human').notNull().default(false),
    isAdminThread: boolean('is_admin_thread').notNull().default(false),
    adminSessionContext: jsonb('admin_session_context').$type<WhatsAppAdminSessionContext | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_conversations_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('whatsapp_conversations_company_phone_uidx').on(t.companyId, t.normalizedPhone),
    index('whatsapp_conversations_company_last_msg_idx').on(t.companyId, t.lastMessageAt),
    index('whatsapp_conversations_company_unread_idx').on(t.companyId, t.unreadCount),
  ]
);

export const whatsappMessages = pgTable(
  'whatsapp_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    conversationId: uuid('conversation_id').references(() => whatsappConversations.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    providerMessageId: text('provider_message_id'),
    direction: text('direction').notNull(),
    fromPhone: text('from_phone').notNull(),
    toPhone: text('to_phone').notNull(),
    contactName: text('contact_name'),
    type: text('type').notNull(),
    textBody: text('text_body'),
    mediaRef: jsonb('media_ref').$type<{
      provider_media_id?: string | null;
      storage_key?: string | null;
      media_status?: 'pending' | 'stored' | 'flagged_unsupported' | 'failed';
      mime_type?: string | null;
      filename?: string | null;
      size_bytes?: number | null;
      transcript?: string | null;
      extracted_summary?: string | null;
    }>(),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    correlationId: text('correlation_id'),
    providerStatus: text('provider_status').notNull(),
    processingStatus: text('processing_status').notNull(),
    failureReason: text('failure_reason'),
    aiClassification: jsonb('ai_classification').$type<{
      intent: string;
      confidence: number;
      reason: string;
      classified_at: string;
      error?: string | null;
    }>(),
    linkedProposalId: uuid('linked_proposal_id'),
    linkedNoteId: uuid('linked_note_id'),
    messageTimestamp: timestamp('message_timestamp', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_messages_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('whatsapp_messages_company_provider_msg_uidx')
      .on(t.companyId, t.provider, t.providerMessageId)
      .where(sql`provider_message_id IS NOT NULL`),
    index('whatsapp_messages_company_bill_created_idx').on(t.companyId, t.billId, t.createdAt),
    index('whatsapp_messages_company_created_idx').on(t.companyId, t.createdAt),
    index('whatsapp_messages_company_conv_ts_idx').on(t.companyId, t.conversationId, t.messageTimestamp),
  ]
);

export const whatsappWebhookEvents = pgTable(
  'whatsapp_webhook_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    eventKey: text('event_key').notNull(),
    eventType: text('event_type').notNull(),
    phoneNumberId: text('phone_number_id'),
    wabaId: text('waba_id'),
    processingState: text('processing_state').notNull(),
    retries: integer('retries').notNull().default(0),
    safeDiagnostic: text('safe_diagnostic'),
    rawPayload: jsonb('raw_payload'),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('whatsapp_webhook_events_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('whatsapp_webhook_events_event_key_uidx').on(t.eventKey),
    index('whatsapp_webhook_events_company_received_idx').on(t.companyId, t.receivedAt),
  ]
);

export const whatsappProcessingJobs = pgTable(
  'whatsapp_processing_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    jobType: text('job_type').notNull(),
    status: text('status').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_processing_jobs_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('whatsapp_processing_jobs_status_next_idx').on(t.status, t.nextAttemptAt),
    index('whatsapp_processing_jobs_company_created_idx').on(t.companyId, t.createdAt),
  ]
);

export const whatsappTemplates = pgTable(
  'whatsapp_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    wabaId: text('waba_id').notNull(),
    metaTemplateId: text('meta_template_id'),
    name: text('name').notNull(),
    category: text('category').notNull().default('UTILITY'),
    language: text('language').notNull().default('en_US'),
    status: text('status').notNull().default('PENDING'),
    rejectedReason: text('rejected_reason'),
    components: jsonb('components').$type<Record<string, unknown>[]>().notNull().default([]),
    usageCount: integer('usage_count').notNull().default(0),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_templates_company_name_lang_uidx').on(t.companyId, t.name, t.language),
    index('whatsapp_templates_company_status_idx').on(t.companyId, t.status),
  ]
);

export const whatsappAutomationRules = pgTable(
  'whatsapp_automation_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    eventKey: text('event_key').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    mode: text('mode').notNull().default('auto_send'),
    templateName: text('template_name').notNull().default('bill_share'),
    languageCode: text('language_code').notNull().default('en_US'),
    attachPdf: boolean('attach_pdf').notNull().default(true),
    customNote: text('custom_note'),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_automation_rules_company_event_uidx').on(t.companyId, t.eventKey),
  ]
);

export const whatsappAdminUsers = pgTable(
  'whatsapp_admin_users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    normalizedPhone: text('normalized_phone').notNull(),
    displayName: text('display_name').notNull(),
    email: text('email'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    role: text('role').notNull().default('staff'),
    permissions: jsonb('permissions').$type<WhatsAppAdminPermissions>().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('whatsapp_admin_users_company_phone_uidx').on(t.companyId, t.normalizedPhone),
    index('whatsapp_admin_users_company_active_idx').on(t.companyId, t.isActive),
  ]
);

export const whatsappOutboxJobs = pgTable(
  'whatsapp_outbox_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    eventKey: text('event_key').notNull(),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => whatsappConversations.id, { onDelete: 'set null' }),
    recipientPhone: text('recipient_phone').notNull(),
    recipientName: text('recipient_name'),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    providerMessageId: text('provider_message_id'),
    messageId: uuid('message_id'),
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('whatsapp_outbox_jobs_company_status_idx').on(t.companyId, t.status, t.createdAt),
    index('whatsapp_outbox_jobs_company_bill_idx').on(t.companyId, t.billId),
  ]
);

export const whatsappAssistantLogs = pgTable(
  'whatsapp_assistant_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    conversationId: uuid('conversation_id').references(() => whatsappConversations.id, { onDelete: 'set null' }),
    actorPhone: text('actor_phone').notNull(),
    actorName: text('actor_name'),
    actorRole: text('actor_role').notNull(),
    messageType: text('message_type').notNull().default('text'),
    inputText: text('input_text').notNull(),
    intent: text('intent').notNull(),
    actionTaken: text('action_taken').notNull(),
    status: text('status').notNull().default('completed'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('whatsapp_assistant_logs_company_created_idx').on(t.companyId, t.createdAt),
  ]
);

export const contactMessages = pgTable(
  'contact_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    name: text('name').notNull(),
    email: text('email').notNull(),
    message: text('message').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('contact_messages_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('contact_messages_created_idx').on(t.createdAt),
  ]
);

export const deadLetterJobs = pgTable(
  'dead_letter_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
    queue: text('queue').notNull(),
    jobId: text('job_id'),
    payload: jsonb('payload'),
    failedReason: text('failed_reason'),
    attemptsMade: integer('attempts_made').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('dead_letter_jobs_queue_created_idx').on(t.queue, t.createdAt)]
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
    storageKey: text('storage_key').notNull(),
    bucket: text('bucket').notNull().default('r2'),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    sha256: text('sha256').notNull(),
    source: text('source').notNull().default('r2'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('media_assets_storage_key_uidx').on(t.storageKey),
    index('media_assets_company_idx').on(t.companyId),
  ]
);

export const storageObjects = pgTable(
  'storage_objects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    sha256: text('sha256').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('storage_objects_storage_key_uidx').on(t.storageKey),
    index('storage_objects_company_idx').on(t.companyId),
  ]
);

export const migrationIdMappings = pgTable(
  'migration_id_mappings',
  {
    collectionName: text('collection_name').notNull(),
    mongoId: text('mongo_id').notNull(),
    legacyStringId: text('legacy_string_id'),
    pgUuid: uuid('pg_uuid').notNull(),
    companyId: uuid('company_id'),
    migratedAt: timestamp('migrated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionName, t.mongoId] }),
    index('migration_id_mappings_pg_uuid_idx').on(t.pgUuid),
    index('migration_id_mappings_legacy_str_idx').on(t.collectionName, t.legacyStringId),
  ]
);

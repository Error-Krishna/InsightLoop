import { sql } from 'drizzle-orm';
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
import { companies } from './tenants.js';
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

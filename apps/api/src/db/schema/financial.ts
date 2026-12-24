import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  jsonb,
} from 'drizzle-orm/pg-core';
import type { JournalEntryLine } from '@insightloop/shared';
import type { ProposalOperationItem } from '../../modules/approvals/approvals.repository.js';
import { companies } from './tenants.js';
import { bills, materialAssignments, workers } from './operations.js';

export const payRecords = pgTable(
  'pay_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    sourceAssignmentId: uuid('source_assignment_id').references(() => materialAssignments.id, {
      onDelete: 'set null',
    }),
    productName: text('product_name'),
    unitsProduced: numeric('units_produced', { precision: 14, scale: 3 }).notNull().default('0.000'),
    ratePerUnit: numeric('rate_per_unit', { precision: 14, scale: 2 }).notNull().default('0.00'),
    amountPaid: numeric('amount_paid', { precision: 14, scale: 2 }).notNull().default('0.00'),
    paid: boolean('paid').notNull().default(false),
    notes: text('notes'),
    recordDate: timestamp('record_date', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('pay_records_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('pay_records_company_worker_idx').on(t.companyId, t.workerId),
    index('pay_records_company_date_idx').on(t.companyId, t.recordDate),
    check('pay_records_non_negative_paid_chk', sql`amount_paid >= 0`),
  ]
);

export const financialJournalEntries = pgTable(
  'financial_journal_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    journalGroupId: uuid('journal_group_id').notNull(),
    idempotencyKey: text('idempotency_key'),
    eventDate: timestamp('event_date', { withTimezone: true }).notNull(),
    classification: text('classification').notNull(),
    linesJson: jsonb('lines_json').$type<JournalEntryLine[]>().notNull(),
    totalDebit: numeric('total_debit', { precision: 14, scale: 2 }).notNull(),
    totalCredit: numeric('total_credit', { precision: 14, scale: 2 }).notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    proposalId: uuid('proposal_id'),
    actionId: text('action_id'),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    payRecordId: uuid('pay_record_id').references(() => payRecords.id, { onDelete: 'set null' }),
    reversalOfGroupId: uuid('reversal_of_group_id'),
    notes: text('notes'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('financial_journal_entries_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('financial_journal_entries_company_idem_uidx')
      .on(t.companyId, t.idempotencyKey)
      .where(sql`idempotency_key IS NOT NULL`),
    index('financial_journal_entries_company_group_idx').on(t.companyId, t.journalGroupId),
    index('financial_journal_entries_company_event_date_idx').on(t.companyId, t.eventDate),
    index('financial_journal_entries_company_source_idx').on(t.companyId, t.sourceType, t.sourceId),
    check('journal_entry_balanced_chk', sql`total_debit >= 0 AND total_credit >= 0 AND total_debit = total_credit`),
  ]
);

export const financialJournalLines = pgTable(
  'financial_journal_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => financialJournalEntries.id, { onDelete: 'cascade' }),
    journalGroupId: uuid('journal_group_id').notNull(),
    lineIndex: integer('line_index').notNull(),
    accountCode: text('account_code').notNull(),
    accountName: text('account_name').notNull(),
    debit: numeric('debit', { precision: 14, scale: 2 }).notNull().default('0.00'),
    credit: numeric('credit', { precision: 14, scale: 2 }).notNull().default('0.00'),
    narration: text('narration'),
  },
  (t) => [
    index('financial_journal_lines_entry_idx').on(t.entryId, t.lineIndex),
    index('financial_journal_lines_company_group_idx').on(t.companyId, t.journalGroupId),
    check(
      'journal_line_single_side_chk',
      sql`debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0)`
    ),
  ]
);

export const businessActionProposals = pgTable(
  'business_action_proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    version: integer('version').notNull().default(1),
    status: text('status').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    conversationId: text('conversation_id'),
    sourceChannel: text('source_channel').notNull(),
    actorLabel: text('actor_label').notNull(),
    originalText: text('original_text').notNull(),
    intent: text('intent').notNull(),
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull().default('0.0000'),
    missingFields: jsonb('missing_fields').$type<string[]>().notNull(),
    clarificationQuestion: text('clarification_question'),
    rationale: text('rationale').notNull(),
    warnings: jsonb('warnings').$type<string[]>().notNull(),
    operations: jsonb('operations').$type<ProposalOperationItem[]>().notNull(),
    executedRecordIds: jsonb('executed_record_ids')
      .$type<{ action_id: string; type: string; record_id: string }[]>()
      .notNull(),
    journalGroupId: uuid('journal_group_id'),
    approvedBy: text('approved_by'),
    rejectedBy: text('rejected_by'),
    rejectionReason: text('rejection_reason'),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('business_action_proposals_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('business_action_proposals_company_status_created_idx').on(t.companyId, t.status, t.createdAt),
    index('business_action_proposals_company_source_idx').on(t.companyId, t.sourceType, t.sourceId),
  ]
);

export const businessActionExecutions = pgTable(
  'business_action_executions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => businessActionProposals.id, { onDelete: 'cascade' }),
    actionId: text('action_id').notNull(),
    resultType: text('result_type').notNull(),
    resultRecordId: text('result_record_id').notNull(),
    journalGroupId: uuid('journal_group_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('business_action_executions_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('business_action_executions_company_prop_action_uidx').on(t.companyId, t.proposalId, t.actionId),
  ]
);

export const businessActionLogs = pgTable(
  'business_action_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => businessActionProposals.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(),
    beforeSnapshot: jsonb('before_snapshot'),
    afterSnapshot: jsonb('after_snapshot'),
    resultRefs: jsonb('result_refs'),
    correlationId: text('correlation_id').notNull(),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('business_action_logs_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('business_action_logs_company_prop_ts_idx').on(t.companyId, t.proposalId, t.timestamp),
    index('business_action_logs_company_ts_idx').on(t.companyId, t.timestamp),
  ]
);

import crypto from 'node:crypto';
import type { AccountingClassification, ProposalStatus, UserRole } from '@insightloop/shared';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type {
  BusinessActionExecutionDoc,
  BusinessActionLogDoc,
  BusinessActionProposalDoc,
} from '../../modules/approvals/approvals.repository.js';
import type { BillDoc } from '../../modules/bills/bills.repository.js';
import type { FinancialJournalEntryDoc } from '../../modules/ledger/ledger.repository.js';
import type { PayRecordDoc } from '../../modules/workers/workers.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { assertBalancedJournalLines, fromNumeric, toMoneyString } from '../../utils/decimal.js';
import { deterministicPgUuid, resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import {
  businessActionExecutions,
  businessActionLogs,
  businessActionProposals,
  financialJournalEntries,
  financialJournalLines,
} from '../schema/index.js';
import { buildIdMatchFilter, toIdLike } from './compat.js';
import { PgBillsRepository } from './bills.pg.js';
import { PgWorkersRepository } from './workers.pg.js';

function mapEntryRow(row: typeof financialJournalEntries.$inferSelect, legacyCompanyId: string): FinancialJournalEntryDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    journal_group_id: row.journalGroupId,
    idempotency_key: row.idempotencyKey ?? '',
    event_date: row.eventDate,
    classification: row.classification as AccountingClassification,
    lines: row.linesJson,
    total_debit: fromNumeric(row.totalDebit),
    total_credit: fromNumeric(row.totalCredit),
    source_type: row.sourceType,
    source_id: row.sourceId,
    proposal_id: row.proposalId ?? null,
    action_id: row.actionId ?? null,
    bill_id: row.billId ?? null,
    pay_record_id: row.payRecordId ?? null,
    reversal_of_group_id: row.reversalOfGroupId ?? null,
    notes: row.notes ?? undefined,
    created_by: row.createdBy,
    created_at: row.createdAt,
  };
}

function mapProposalRow(row: typeof businessActionProposals.$inferSelect, legacyCompanyId: string): BusinessActionProposalDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    version: row.version,
    status: row.status as ProposalStatus,
    source_type: row.sourceType as 'whatsapp_message' | 'business_note',
    source_id: row.sourceId,
    conversation_id: row.conversationId ?? null,
    source_channel: row.sourceChannel as 'whatsapp' | 'website',
    actor_label: row.actorLabel,
    original_text: row.originalText,
    intent: row.intent,
    confidence: fromNumeric(row.confidence),
    missing_fields: row.missingFields,
    clarification_question: row.clarificationQuestion ?? null,
    rationale: row.rationale,
    warnings: row.warnings,
    operations: row.operations,
    executed_record_ids: row.executedRecordIds,
    journal_group_id: row.journalGroupId ?? null,
    approved_by: row.approvedBy ?? null,
    rejected_by: row.rejectedBy ?? null,
    rejection_reason: row.rejectionReason ?? null,
    failure_reason: row.failureReason ?? null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export class PgLedgerRepository {
  private static async requireCompanyUuid(scope: TenantScope): Promise<{ companyUuid: string; legacyCompanyId: string }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async insertEntryIdempotent(
    scope: TenantScope,
    doc: Omit<FinancialJournalEntryDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; entry: FinancialJournalEntryDoc }> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    // Strict double-entry assertion BEFORE inserting into DB
    const balanced = assertBalancedJournalLines(doc.lines);

    const groupUuid = deterministicPgUuid('journal_groups', doc.journal_group_id);
    const billUuid = doc.bill_id ? await resolveMigratedEntityUuid('bills', doc.bill_id) : null;
    const payUuid = doc.pay_record_id ? await resolveMigratedEntityUuid('pay_records', doc.pay_record_id) : null;
    const propUuid = doc.proposal_id ? await resolveMigratedEntityUuid('business_action_proposals', doc.proposal_id) : null;
    const revUuid = doc.reversal_of_group_id
      ? deterministicPgUuid('journal_groups', doc.reversal_of_group_id)
      : null;

    return withTenantPgSession(companyUuid, async (tx) => {
      if (doc.idempotency_key) {
        const existing = await tx
          .select()
          .from(financialJournalEntries)
          .where(
            and(
              eq(financialJournalEntries.companyId, companyUuid),
              eq(financialJournalEntries.idempotencyKey, doc.idempotency_key)
            )
          )
          .limit(1);
        if (existing[0]) {
          return { inserted: false, entry: mapEntryRow(existing[0], legacyCompanyId) };
        }
      }

      const entryUuid = crypto.randomUUID();
      const [inserted] = await tx
        .insert(financialJournalEntries)
        .values({
          id: entryUuid,
          companyId: companyUuid,
          journalGroupId: groupUuid,
          idempotencyKey: doc.idempotency_key || null,
          eventDate: doc.event_date instanceof Date ? doc.event_date : new Date(),
          classification: doc.classification,
          linesJson: doc.lines,
          totalDebit: balanced.totalDebit,
          totalCredit: balanced.totalCredit,
          sourceType: doc.source_type,
          sourceId: doc.source_id,
          proposalId: propUuid,
          actionId: doc.action_id ?? null,
          billId: billUuid,
          payRecordId: payUuid,
          reversalOfGroupId: revUuid,
          notes: doc.notes ?? null,
          createdBy: doc.created_by,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        })
        .returning();

      await tx.insert(financialJournalLines).values(
        doc.lines.map((line, idx) => ({
          companyId: companyUuid,
          entryId: entryUuid,
          journalGroupId: groupUuid,
          lineIndex: idx,
          accountCode: line.account_type,
          accountName: line.account_label,
          debit: toMoneyString(line.debit),
          credit: toMoneyString(line.credit),
          narration: line.party_ref ?? null,
        }))
      );

      return { inserted: true, entry: mapEntryRow(inserted, legacyCompanyId) };
    });
  }

  static async listEntries(scope: TenantScope, limit = 100): Promise<FinancialJournalEntryDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(financialJournalEntries)
        .where(eq(financialJournalEntries.companyId, companyUuid))
        .orderBy(desc(financialJournalEntries.eventDate), desc(financialJournalEntries.createdAt))
        .limit(limit)
    );
    return rows.map((r) => mapEntryRow(r, legacyCompanyId));
  }

  static async findByGroupId(scope: TenantScope, groupId: string): Promise<FinancialJournalEntryDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const groupUuid = deterministicPgUuid('journal_groups', groupId);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(financialJournalEntries)
        .where(and(eq(financialJournalEntries.companyId, companyUuid), eq(financialJournalEntries.journalGroupId, groupUuid)))
        .orderBy(asc(financialJournalEntries.createdAt))
    );
    return rows.map((r) => mapEntryRow(r, legacyCompanyId));
  }

  static async findReversalsForGroup(scope: TenantScope, groupId: string): Promise<FinancialJournalEntryDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const groupUuid = deterministicPgUuid('journal_groups', groupId);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(financialJournalEntries)
        .where(and(eq(financialJournalEntries.companyId, companyUuid), eq(financialJournalEntries.reversalOfGroupId, groupUuid)))
    );
    return rows.map((r) => mapEntryRow(r, legacyCompanyId));
  }

  static async findBillById(scope: TenantScope, billId: string): Promise<BillDoc | null> {
    return PgBillsRepository.findBillById(scope, billId);
  }

  static async findPayRecordById(scope: TenantScope, payRecordId: string): Promise<PayRecordDoc | null> {
    return PgWorkersRepository.findPaymentById(scope, payRecordId);
  }
}

export class PgApprovalsRepository {
  private static async requireCompanyUuid(scope: TenantScope): Promise<{ companyUuid: string; legacyCompanyId: string }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async insertProposal(
    scope: TenantScope,
    doc: Omit<BusinessActionProposalDoc, '_id' | 'company_id'>
  ): Promise<BusinessActionProposalDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(businessActionProposals)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          version: doc.version,
          status: doc.status,
          sourceType: doc.source_type,
          sourceId: doc.source_id,
          conversationId: doc.conversation_id ?? null,
          sourceChannel: doc.source_channel,
          actorLabel: doc.actor_label,
          originalText: doc.original_text,
          intent: doc.intent,
          confidence: Number(doc.confidence ?? 0).toFixed(4),
          missingFields: doc.missing_fields,
          clarificationQuestion: doc.clarification_question ?? null,
          rationale: doc.rationale,
          warnings: doc.warnings,
          operations: doc.operations,
          executedRecordIds: doc.executed_record_ids,
          journalGroupId: doc.journal_group_id
            ? deterministicPgUuid('journal_groups', doc.journal_group_id)
            : null,
          approvedBy: doc.approved_by ?? null,
          rejectedBy: doc.rejected_by ?? null,
          rejectionReason: doc.rejection_reason ?? null,
          failureReason: doc.failure_reason ?? null,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning()
    );
    return mapProposalRow(inserted, legacyCompanyId);
  }

  static async findProposalById(scope: TenantScope, id: string): Promise<BusinessActionProposalDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(businessActionProposals)
        .where(
          and(
            eq(businessActionProposals.companyId, companyUuid),
            buildIdMatchFilter(businessActionProposals.id, businessActionProposals.legacyMongoId, id)
          )
        )
        .limit(1)
    );
    return rows[0] ? mapProposalRow(rows[0], legacyCompanyId) : null;
  }

  static async listProposals(
    scope: TenantScope,
    filters: { status?: string; sourceType?: string; limit?: number } = {}
  ): Promise<BusinessActionProposalDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(businessActionProposals.companyId, companyUuid)];
      if (filters.status) clauses.push(eq(businessActionProposals.status, filters.status));
      if (filters.sourceType) clauses.push(eq(businessActionProposals.sourceType, filters.sourceType));
      return tx
        .select()
        .from(businessActionProposals)
        .where(and(...clauses))
        .orderBy(desc(businessActionProposals.createdAt))
        .limit(filters.limit ?? 100);
    });
    return rows.map((r) => mapProposalRow(r, legacyCompanyId));
  }

  static async getStatusCounts(scope: TenantScope): Promise<Record<string, number>> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({
          status: businessActionProposals.status,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(businessActionProposals)
        .where(eq(businessActionProposals.companyId, companyUuid))
        .groupBy(businessActionProposals.status)
    );
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.status] = row.count;
    return counts;
  }

  static async findOpenOrderDraftsByConversation(
    scope: TenantScope,
    conversationId: string
  ): Promise<BusinessActionProposalDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(businessActionProposals)
        .where(
          and(
            eq(businessActionProposals.companyId, companyUuid),
            eq(businessActionProposals.conversationId, conversationId),
            inArray(businessActionProposals.intent, ['ORDER_INTENT', 'CREATE_ORDER_DRAFT', 'AMEND_ORDER_DRAFT']),
            inArray(businessActionProposals.status, ['DRAFT', 'NEEDS_CLARIFICATION', 'PENDING_APPROVAL'])
          )
        )
        .orderBy(desc(businessActionProposals.createdAt))
    );
    return rows.map((r) => mapProposalRow(r, legacyCompanyId));
  }

  static async updateProposalVersioned(
    scope: TenantScope,
    id: string,
    expectedVersion: number,
    update: Partial<BusinessActionProposalDoc>
  ): Promise<BusinessActionProposalDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(businessActionProposals)
        .set({
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.missing_fields !== undefined ? { missingFields: update.missing_fields } : {}),
          ...(update.clarification_question !== undefined
            ? { clarificationQuestion: update.clarification_question }
            : {}),
          ...(update.rationale !== undefined ? { rationale: update.rationale } : {}),
          ...(update.warnings !== undefined ? { warnings: update.warnings } : {}),
          ...(update.operations !== undefined ? { operations: update.operations } : {}),
          version: sql`${businessActionProposals.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(businessActionProposals.companyId, companyUuid),
            buildIdMatchFilter(businessActionProposals.id, businessActionProposals.legacyMongoId, id),
            eq(businessActionProposals.version, expectedVersion),
            inArray(businessActionProposals.status, ['DRAFT', 'NEEDS_CLARIFICATION', 'PENDING_APPROVAL', 'EXECUTION_FAILED'])
          )
        )
        .returning()
    );
    return rows[0] ? mapProposalRow(rows[0], legacyCompanyId) : null;
  }

  static async acquireExecutionLock(
    scope: TenantScope,
    id: string,
    expectedVersion: number,
    actorEmail: string
  ): Promise<BusinessActionProposalDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(businessActionProposals)
        .set({
          status: 'EXECUTING',
          approvedBy: actorEmail,
          failureReason: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(businessActionProposals.companyId, companyUuid),
            buildIdMatchFilter(businessActionProposals.id, businessActionProposals.legacyMongoId, id),
            eq(businessActionProposals.version, expectedVersion),
            eq(businessActionProposals.status, 'PENDING_APPROVAL')
          )
        )
        .returning()
    );
    return rows[0] ? mapProposalRow(rows[0], legacyCompanyId) : null;
  }

  static async updateProposalStatus(
    scope: TenantScope,
    id: string,
    update: Partial<BusinessActionProposalDoc>
  ): Promise<BusinessActionProposalDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(businessActionProposals)
        .set({
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.executed_record_ids !== undefined ? { executedRecordIds: update.executed_record_ids } : {}),
          ...(update.journal_group_id !== undefined
            ? {
                journalGroupId: update.journal_group_id
                  ? deterministicPgUuid('journal_groups', update.journal_group_id)
                  : null,
              }
            : {}),
          ...(update.approved_by !== undefined ? { approvedBy: update.approved_by } : {}),
          ...(update.rejected_by !== undefined ? { rejectedBy: update.rejected_by } : {}),
          ...(update.rejection_reason !== undefined ? { rejectionReason: update.rejection_reason } : {}),
          ...(update.failure_reason !== undefined ? { failureReason: update.failure_reason } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(businessActionProposals.companyId, companyUuid),
            buildIdMatchFilter(businessActionProposals.id, businessActionProposals.legacyMongoId, id)
          )
        )
        .returning()
    );
    return rows[0] ? mapProposalRow(rows[0], legacyCompanyId) : null;
  }

  static async insertExecutionIdempotent(
    scope: TenantScope,
    doc: Omit<BusinessActionExecutionDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; execution: BusinessActionExecutionDoc }> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const propUuid = await resolveMigratedEntityUuid('business_action_proposals', doc.proposal_id);
    if (!propUuid) throw new Error('Invalid proposal_id');

    return withTenantPgSession(companyUuid, async (tx) => {
      const existing = await tx
        .select()
        .from(businessActionExecutions)
        .where(
          and(
            eq(businessActionExecutions.companyId, companyUuid),
            eq(businessActionExecutions.proposalId, propUuid),
            eq(businessActionExecutions.actionId, doc.action_id)
          )
        )
        .limit(1);
      if (existing[0]) {
        return {
          inserted: false,
          execution: {
            _id: toIdLike(existing[0].id, existing[0].legacyMongoId),
            company_id: legacyCompanyId,
            proposal_id: doc.proposal_id,
            action_id: existing[0].actionId,
            result_type: existing[0].resultType,
            result_record_id: existing[0].resultRecordId,
            journal_group_id: existing[0].journalGroupId ?? null,
            created_at: existing[0].createdAt,
          },
        };
      }

      const [inserted] = await tx
        .insert(businessActionExecutions)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          proposalId: propUuid,
          actionId: doc.action_id,
          resultType: doc.result_type,
          resultRecordId: doc.result_record_id,
          journalGroupId: doc.journal_group_id ? deterministicPgUuid('journal_groups', doc.journal_group_id) : null,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        })
        .returning();

      return {
        inserted: true,
        execution: {
          _id: toIdLike(inserted.id),
          company_id: legacyCompanyId,
          proposal_id: doc.proposal_id,
          action_id: inserted.actionId,
          result_type: inserted.resultType,
          result_record_id: inserted.resultRecordId,
          journal_group_id: inserted.journalGroupId ?? null,
          created_at: inserted.createdAt,
        },
      };
    });
  }

  static async appendAuditLog(
    scope: TenantScope,
    doc: Omit<BusinessActionLogDoc, '_id' | 'company_id'>
  ): Promise<BusinessActionLogDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const propUuid = await resolveMigratedEntityUuid('business_action_proposals', doc.proposal_id);
    if (!propUuid) throw new Error('Invalid proposal_id for audit log');
    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(businessActionLogs)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          proposalId: propUuid,
          eventType: doc.event_type,
          actorEmail: doc.actor_email,
          actorRole: doc.actor_role,
          beforeSnapshot: doc.before_snapshot ?? null,
          afterSnapshot: doc.after_snapshot ?? null,
          resultRefs: doc.result_refs ?? null,
          correlationId: doc.correlation_id,
          timestamp: doc.timestamp instanceof Date ? doc.timestamp : new Date(),
        })
        .returning()
    );
    return {
      _id: toIdLike(inserted.id),
      company_id: legacyCompanyId,
      proposal_id: doc.proposal_id,
      event_type: inserted.eventType as BusinessActionLogDoc['event_type'],
      actor_email: inserted.actorEmail,
      actor_role: inserted.actorRole as UserRole | 'system',
      before_snapshot: inserted.beforeSnapshot,
      after_snapshot: inserted.afterSnapshot,
      result_refs: inserted.resultRefs,
      correlation_id: inserted.correlationId,
      timestamp: inserted.timestamp,
    };
  }

  static async listAuditLogs(scope: TenantScope, proposalId: string): Promise<BusinessActionLogDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const propUuid = await resolveMigratedEntityUuid('business_action_proposals', proposalId);
    if (!propUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(businessActionLogs)
        .where(and(eq(businessActionLogs.companyId, companyUuid), eq(businessActionLogs.proposalId, propUuid)))
        .orderBy(asc(businessActionLogs.timestamp))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      company_id: legacyCompanyId,
      proposal_id: proposalId,
      event_type: r.eventType as BusinessActionLogDoc['event_type'],
      actor_email: r.actorEmail,
      actor_role: r.actorRole as UserRole | 'system',
      before_snapshot: r.beforeSnapshot,
      after_snapshot: r.afterSnapshot,
      result_refs: r.resultRefs,
      correlation_id: r.correlationId,
      timestamp: r.timestamp,
    }));
  }
}

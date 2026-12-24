import { ObjectId } from 'mongodb';
import type { AccountingClassification, JournalEntryLine } from '@insightloop/shared';
import type { BillDoc } from '../bills/bills.repository.js';
import type { PayRecordDoc } from '../workers/workers.repository.js';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgLedgerRepository } from '../../db/pg/ledgerAndApprovals.pg.js';
import type { TenantScope } from '../../types/tenant.js';

export interface FinancialJournalEntryDoc {
  _id: ObjectId;
  company_id: string;
  journal_group_id: string;
  idempotency_key: string;
  event_date: Date;
  classification: AccountingClassification;
  lines: JournalEntryLine[];
  total_debit: number;
  total_credit: number;
  source_type: string;
  source_id: string;
  proposal_id?: string | null;
  action_id?: string | null;
  bill_id?: string | null;
  pay_record_id?: string | null;
  reversal_of_group_id?: string | null;
  notes?: string;
  created_by: string;
  created_at: Date;
}

function isDupKey(err: unknown): boolean {
  return (
    (err as { code?: number })?.code === 11000 ||
    /E11000|duplicate key/i.test((err as Error)?.message || '')
  );
}

class MongoLedgerRepository {
  static async insertEntryIdempotent(
    scope: TenantScope,
    doc: Omit<FinancialJournalEntryDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; entry: FinancialJournalEntryDoc }> {
    const col = getCollection<FinancialJournalEntryDoc>('financial_journal_entries');
    const fullDoc = { ...doc, company_id: scope.companyId } as FinancialJournalEntryDoc;
    try {
      const res = await col.insertOne(fullDoc);
      return { inserted: true, entry: { ...fullDoc, _id: res.insertedId } };
    } catch (err: unknown) {
      if (isDupKey(err) && doc.idempotency_key) {
        const existing = await col.findOne({
          company_id: scope.companyId,
          idempotency_key: doc.idempotency_key,
        });
        if (existing) {
          return { inserted: false, entry: existing };
        }
      }
      throw err;
    }
  }

  static async listEntries(scope: TenantScope, limit = 100): Promise<FinancialJournalEntryDoc[]> {
    return getCollection<FinancialJournalEntryDoc>('financial_journal_entries')
      .find({ company_id: scope.companyId })
      .sort({ event_date: -1, created_at: -1 })
      .limit(limit)
      .toArray();
  }

  static async findByGroupId(
    scope: TenantScope,
    groupId: string
  ): Promise<FinancialJournalEntryDoc[]> {
    return getCollection<FinancialJournalEntryDoc>('financial_journal_entries')
      .find({ company_id: scope.companyId, journal_group_id: groupId })
      .sort({ created_at: 1 })
      .toArray();
  }

  static async findReversalsForGroup(
    scope: TenantScope,
    groupId: string
  ): Promise<FinancialJournalEntryDoc[]> {
    return getCollection<FinancialJournalEntryDoc>('financial_journal_entries')
      .find({ company_id: scope.companyId, reversal_of_group_id: groupId })
      .toArray();
  }

  static async findBillById(scope: TenantScope, billId: string): Promise<BillDoc | null> {
    if (!ObjectId.isValid(billId)) return null;
    return getCollection<BillDoc>('bills').findOne({
      _id: new ObjectId(billId),
      company_id: scope.companyId,
    });
  }

  static async findPayRecordById(scope: TenantScope, payRecordId: string): Promise<PayRecordDoc | null> {
    if (!ObjectId.isValid(payRecordId)) return null;
    return getCollection<PayRecordDoc>('pay_records').findOne({
      _id: new ObjectId(payRecordId),
      company_id: scope.companyId,
    });
  }
}

export const LedgerRepository = createModuleRepoProxy('ledger', MongoLedgerRepository, PgLedgerRepository);

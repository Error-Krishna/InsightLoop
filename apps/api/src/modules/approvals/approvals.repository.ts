import { ObjectId } from 'mongodb';
import type {
  AccountingClassification,
  ActionCode,
  ProposalStatus,
  UserRole,
} from '@insightloop/shared';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgApprovalsRepository } from '../../db/pg/ledgerAndApprovals.pg.js';
import type { TenantScope } from '../../types/tenant.js';

export interface ProposalProductLine {
  name: string;
  inventory_item_id?: string | null;
  quantity: number;
  unit: string;
  size?: string | null;
  rate: number;
}

export interface ProposalOperationItem {
  action_id: string;
  action_code: ActionCode;
  classification: AccountingClassification;
  bill_type?: 'kacha' | 'pakka';
  buyer_name?: string;
  buyer_phone?: string;
  buyer_address?: string;
  gst_number?: string | null;
  gst_percentage?: number;
  products?: ProposalProductLine[];
  bill_id?: string | null;
  bill_number?: string | null;
  worker_id?: string | null;
  worker_name?: string | null;
  worker_phone?: string;
  worker_address?: string;
  worker_age?: number;
  worker_is_active?: boolean;
  pay_record_id?: string | null;
  inventory_item_id?: string | null;
  inventory_type?: 'finished' | 'semi_finished' | 'raw';
  inventory_name?: string;
  inventory_unit?: string;
  quantity?: number;
  selling_price?: number;
  cost_price?: number;
  reorder_level?: number;
  warehouse_id?: string | null;
  warehouse_name?: string;
  warehouse_location?: string;
  assignment_id?: string | null;
  material_name?: string;
  raw_item_id?: string | null;
  raw_per_unit?: number;
  issue_quantity?: number;
  price_per_unit?: number;
  wage_amount?: number;
  raw_returned_quantity?: number;
  ship_all?: boolean;
  ledger_group_id?: string | null;
  reason?: string;
  report_type?: string;
  navigate_to?: string;
  settings_patch?: Record<string, unknown>;
  followup_history?: { role: 'user' | 'assistant'; text: string }[];
  amount?: number;
  date?: string;
  account_name?: string;
  destination_account?: string;
  expense_category?: 'transportation' | 'misc' | 'other';
  notes?: string;
  before_summary?: string | null;
  after_summary?: string | null;
}

export interface BusinessActionProposalDoc {
  _id: ObjectId;
  company_id: string;
  version: number;
  status: ProposalStatus;
  source_type: 'whatsapp_message' | 'business_note';
  source_id: string;
  conversation_id?: string | null;
  source_channel: 'whatsapp' | 'website';
  actor_label: string;
  original_text: string;
  intent: string;
  confidence: number;
  missing_fields: string[];
  clarification_question?: string | null;
  rationale: string;
  warnings: string[];
  operations: ProposalOperationItem[];
  executed_record_ids: { action_id: string; type: string; record_id: string }[];
  journal_group_id?: string | null;
  approved_by?: string | null;
  rejected_by?: string | null;
  rejection_reason?: string | null;
  failure_reason?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface BusinessActionExecutionDoc {
  _id: ObjectId;
  company_id: string;
  proposal_id: string;
  action_id: string;
  result_type: string;
  result_record_id: string;
  journal_group_id: string | null;
  created_at: Date;
}

export interface BusinessActionLogDoc {
  _id: ObjectId;
  company_id: string;
  proposal_id: string;
  event_type:
    | 'CREATED'
    | 'EDITED'
    | 'REVALIDATED'
    | 'APPROVED'
    | 'EXECUTION_STARTED'
    | 'EXECUTED'
    | 'EXECUTION_FAILED'
    | 'REJECTED'
    | 'SUPERSEDED';
  actor_email: string;
  actor_role: UserRole | 'system';
  before_snapshot: unknown;
  after_snapshot: unknown;
  result_refs?: unknown;
  correlation_id: string;
  timestamp: Date;
}

function isDupKey(err: unknown): boolean {
  return (
    (err as { code?: number })?.code === 11000 ||
    /E11000|duplicate key/i.test((err as Error)?.message || '')
  );
}

class MongoApprovalsRepository {
  static async insertProposal(
    scope: TenantScope,
    doc: Omit<BusinessActionProposalDoc, '_id' | 'company_id'>
  ): Promise<BusinessActionProposalDoc> {
    const col = getCollection<BusinessActionProposalDoc>('business_action_proposals');
    const fullDoc = { ...doc, company_id: scope.companyId } as BusinessActionProposalDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async findProposalById(
    scope: TenantScope,
    id: string
  ): Promise<BusinessActionProposalDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessActionProposalDoc>('business_action_proposals').findOne({
      _id: new ObjectId(id),
      company_id: scope.companyId,
    });
  }

  static async listProposals(
    scope: TenantScope,
    filters: { status?: string; sourceType?: string; limit?: number } = {}
  ): Promise<BusinessActionProposalDoc[]> {
    const query: Record<string, unknown> = { company_id: scope.companyId };
    if (filters.status) query.status = filters.status;
    if (filters.sourceType) query.source_type = filters.sourceType;
    return getCollection<BusinessActionProposalDoc>('business_action_proposals')
      .find(query)
      .sort({ created_at: -1 })
      .limit(filters.limit ?? 100)
      .toArray();
  }

  static async getStatusCounts(scope: TenantScope): Promise<Record<string, number>> {
    const agg = await getCollection<BusinessActionProposalDoc>('business_action_proposals')
      .aggregate<{ _id: string; count: number }>([
        { $match: { company_id: scope.companyId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .toArray();
    const counts: Record<string, number> = {};
    for (const row of agg) {
      counts[row._id] = row.count;
    }
    return counts;
  }

  static async findOpenOrderDraftsByConversation(
    scope: TenantScope,
    conversationId: string
  ): Promise<BusinessActionProposalDoc[]> {
    return getCollection<BusinessActionProposalDoc>('business_action_proposals')
      .find({
        company_id: scope.companyId,
        conversation_id: conversationId,
        intent: { $in: ['ORDER_INTENT', 'CREATE_ORDER_DRAFT', 'AMEND_ORDER_DRAFT'] },
        status: { $in: ['DRAFT', 'NEEDS_CLARIFICATION', 'PENDING_APPROVAL'] },
      })
      .sort({ created_at: -1 })
      .toArray();
  }

  static async updateProposalVersioned(
    scope: TenantScope,
    id: string,
    expectedVersion: number,
    update: Partial<BusinessActionProposalDoc>
  ): Promise<BusinessActionProposalDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessActionProposalDoc>('business_action_proposals').findOneAndUpdate(
      {
        _id: new ObjectId(id),
        company_id: scope.companyId,
        version: expectedVersion,
        status: { $in: ['DRAFT', 'NEEDS_CLARIFICATION', 'PENDING_APPROVAL', 'EXECUTION_FAILED'] },
      },
      {
        $set: { ...update, updated_at: new Date() },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' }
    );
  }

  static async acquireExecutionLock(
    scope: TenantScope,
    id: string,
    expectedVersion: number,
    actorEmail: string
  ): Promise<BusinessActionProposalDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessActionProposalDoc>('business_action_proposals').findOneAndUpdate(
      {
        _id: new ObjectId(id),
        company_id: scope.companyId,
        version: expectedVersion,
        status: 'PENDING_APPROVAL',
      },
      {
        $set: {
          status: 'EXECUTING',
          approved_by: actorEmail,
          failure_reason: null,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
  }

  static async updateProposalStatus(
    scope: TenantScope,
    id: string,
    update: Partial<BusinessActionProposalDoc>
  ): Promise<BusinessActionProposalDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessActionProposalDoc>('business_action_proposals').findOneAndUpdate(
      { _id: new ObjectId(id), company_id: scope.companyId },
      { $set: { ...update, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async insertExecutionIdempotent(
    scope: TenantScope,
    doc: Omit<BusinessActionExecutionDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; execution: BusinessActionExecutionDoc }> {
    const col = getCollection<BusinessActionExecutionDoc>('business_action_executions');
    const fullDoc = { ...doc, company_id: scope.companyId } as BusinessActionExecutionDoc;
    try {
      const res = await col.insertOne(fullDoc);
      return { inserted: true, execution: { ...fullDoc, _id: res.insertedId } };
    } catch (err: unknown) {
      if (isDupKey(err)) {
        const existing = await col.findOne({
          company_id: scope.companyId,
          proposal_id: doc.proposal_id,
          action_id: doc.action_id,
        });
        if (existing) {
          return { inserted: false, execution: existing };
        }
      }
      throw err;
    }
  }

  static async appendAuditLog(
    scope: TenantScope,
    doc: Omit<BusinessActionLogDoc, '_id' | 'company_id'>
  ): Promise<BusinessActionLogDoc> {
    const col = getCollection<BusinessActionLogDoc>('business_action_logs');
    const fullDoc = { ...doc, company_id: scope.companyId } as BusinessActionLogDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async listAuditLogs(
    scope: TenantScope,
    proposalId: string
  ): Promise<BusinessActionLogDoc[]> {
    return getCollection<BusinessActionLogDoc>('business_action_logs')
      .find({ company_id: scope.companyId, proposal_id: proposalId })
      .sort({ timestamp: 1 })
      .toArray();
  }
}

export const ApprovalsRepository = createModuleRepoProxy('approvals', MongoApprovalsRepository, PgApprovalsRepository);

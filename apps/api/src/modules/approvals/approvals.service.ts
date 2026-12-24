import crypto from 'node:crypto';
import type {
  ActionCode,
  ApproveProposalInput,
  EditProposalInput,
  ProposalStatus,
  RejectProposalInput,
  UserRole,
} from '@insightloop/shared';
import { withOptionalTransaction } from '../../db/transaction.js';
import type { TenantScope } from '../../types/tenant.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { appMetrics } from '../../utils/metrics.js';
import { wsEvents } from '../../ws/gateway.js';
import { BillsRepository } from '../bills/bills.repository.js';
import { InventoryRepository } from '../inventory/inventory.repository.js';
import { WorkersRepository } from '../workers/workers.repository.js';
import {
  ApprovalsRepository,
  type BusinessActionProposalDoc,
  type ProposalOperationItem,
} from './approvals.repository.js';
import { BusinessActionExecutor } from './businessActionExecutor.service.js';

const REQUIRED_OPERATION_RULES: Partial<
  Record<ActionCode, [string, (op: ProposalOperationItem) => boolean][]>
> = {
  UPDATE_BILL: [
    ['bill_id', (op) => Boolean(op.bill_id)],
    ['bill_changes', (op) => Boolean(op.buyer_name || op.buyer_phone || op.buyer_address || op.products?.length || op.gst_percentage !== undefined)],
  ],
  CONVERT_BILL_TO_PAKKA: [
    ['bill_id', (op) => Boolean(op.bill_id)],
    ['gst_number', (op) => Boolean(op.gst_number?.trim())],
    ['gst_percentage', (op) => op.gst_percentage !== undefined && Number.isFinite(Number(op.gst_percentage))],
  ],
  DELETE_BILL: [['bill_id', (op) => Boolean(op.bill_id)]],
  SEND_BILL_WHATSAPP: [['bill_id', (op) => Boolean(op.bill_id)]],
  DOWNLOAD_BILL_PDF: [['bill_id', (op) => Boolean(op.bill_id)]],
  CREATE_SHIPMENT: [
    ['bill_id', (op) => Boolean(op.bill_id)],
    ['products', (op) => Boolean(op.ship_all || op.products?.length)],
  ],
  CREATE_WORKER: [['worker_name', (op) => Boolean(op.worker_name?.trim())]],
  UPDATE_WORKER: [
    ['worker_id', (op) => Boolean(op.worker_id)],
    ['worker_changes', (op) => [op.worker_name, op.worker_phone, op.worker_address, op.worker_age, op.worker_is_active].some((v) => v !== undefined)],
  ],
  DELETE_WORKER: [['worker_id', (op) => Boolean(op.worker_id)]],
  CREATE_INVENTORY_ITEM: [
    ['inventory_type', (op) => Boolean(op.inventory_type)],
    ['inventory_name', (op) => Boolean(op.inventory_name?.trim())],
    ['inventory_unit', (op) => Boolean(op.inventory_unit?.trim())],
  ],
  UPDATE_INVENTORY_ITEM: [
    ['inventory_item_id', (op) => Boolean(op.inventory_item_id)],
    ['inventory_changes', (op) => [op.inventory_name, op.quantity, op.selling_price, op.cost_price, op.reorder_level, op.warehouse_id].some((v) => v !== undefined)],
  ],
  DELETE_INVENTORY_ITEM: [['inventory_item_id', (op) => Boolean(op.inventory_item_id)]],
  CREATE_WAREHOUSE: [['warehouse_name', (op) => Boolean(op.warehouse_name?.trim())]],
  UPDATE_WAREHOUSE: [['warehouse_id', (op) => Boolean(op.warehouse_id)]],
  DELETE_WAREHOUSE: [['warehouse_id', (op) => Boolean(op.warehouse_id)]],
  ASSIGN_MATERIAL: [
    ['worker_id', (op) => Boolean(op.worker_id)],
    ['bill_id', (op) => Boolean(op.bill_id)],
    ['raw_item_id', (op) => Boolean(op.raw_item_id)],
    ['material_name', (op) => Boolean(op.material_name?.trim())],
    ['quantity', (op) => Number.isFinite(Number(op.quantity)) && Number(op.quantity) > 0],
  ],
  COMPLETE_ASSIGNMENT: [['assignment_id', (op) => Boolean(op.assignment_id)]],
  CANCEL_ASSIGNMENT: [['assignment_id', (op) => Boolean(op.assignment_id)]],
  REVERSE_LEDGER_GROUP: [
    ['ledger_group_id', (op) => Boolean(op.ledger_group_id?.trim())],
    ['reason', (op) => Boolean(op.reason?.trim())],
  ],
  UPDATE_PROFILE_SETTINGS: [
    ['settings_patch', (op) => Boolean(op.settings_patch && Object.keys(op.settings_patch).length > 0)],
  ],
  RECORD_PURCHASE_DRAFT: [['supported_workflow', () => false]],
  UPDATE_RECEIVABLE: [['supported_workflow', () => false]],
  UPDATE_PAYABLE: [['supported_workflow', () => false]],
  CREATE_REMINDER: [['supported_workflow', () => false]],
};

function validateOperationReadiness(op: ProposalOperationItem): string[] {
  const missing: string[] = [];

  if (op.action_code === 'CREATE_ORDER_DRAFT' || op.action_code === 'CONFIRM_ORDER') {
    if (!op.buyer_name?.trim() && !op.buyer_phone?.trim()) {
      missing.push('customer');
    }
    if (!op.products || op.products.length === 0) {
      missing.push('products');
    } else {
      for (const p of op.products) {
        if (!p.name?.trim()) missing.push('product');
        if (!Number.isFinite(p.quantity) || p.quantity <= 0) missing.push('quantity');
        if (!Number.isFinite(p.rate) || p.rate <= 0) missing.push('rate');
      }
    }
  } else if (op.action_code === 'RECORD_CUSTOMER_RECEIPT') {
    if (!Number.isFinite(Number(op.amount)) || Number(op.amount) <= 0) missing.push('amount');
    if (op.classification === 'INVOICE_RECEIPT' && !op.bill_id) missing.push('bill_id');
    if (op.classification !== 'INVOICE_RECEIPT' && op.classification !== 'CUSTOMER_ADVANCE') {
      missing.push('classification');
    }
  } else if (op.action_code === 'RECORD_WORKER_PAYMENT') {
    if (!Number.isFinite(Number(op.amount)) || Number(op.amount) <= 0) missing.push('amount');
    if (op.classification === 'WORKER_SETTLEMENT' && !op.pay_record_id) missing.push('pay_record_id');
    if (op.classification === 'WORKER_WAGE_EXPENSE' && !op.worker_id) missing.push('worker_id');
    if (op.classification === 'WORKER_ADVANCE' && !op.worker_id) missing.push('worker_id');
    if (
      op.classification !== 'WORKER_SETTLEMENT' &&
      op.classification !== 'WORKER_WAGE_EXPENSE' &&
      op.classification !== 'WORKER_ADVANCE'
    ) {
      missing.push('classification');
    }
  } else if (op.action_code === 'RECORD_EXPENSE') {
    if (!Number.isFinite(Number(op.amount)) || Number(op.amount) <= 0) missing.push('amount');
    if (!op.bill_id) missing.push('bill_id');
  } else if (op.action_code === 'RECORD_TRANSFER') {
    if (!Number.isFinite(Number(op.amount)) || Number(op.amount) <= 0) missing.push('amount');
    if (!op.account_name?.trim() || !op.destination_account?.trim()) missing.push('accounts');
  } else {
    const rules = REQUIRED_OPERATION_RULES[op.action_code];
    if (rules) {
      for (const [field, check] of rules) {
        if (!check(op)) missing.push(field);
      }
    }
  }

  return Array.from(new Set(missing));
}

function serializeProposal(doc: BusinessActionProposalDoc) {
  return {
    id: doc._id.toString(),
    version: doc.version,
    status: doc.status,
    source_type: doc.source_type,
    source_id: doc.source_id,
    conversation_id: doc.conversation_id ?? null,
    source_channel: doc.source_channel,
    actor_label: doc.actor_label,
    original_text: doc.original_text,
    intent: doc.intent,
    confidence: doc.confidence,
    missing_fields: doc.missing_fields,
    clarification_question: doc.clarification_question ?? null,
    rationale: doc.rationale,
    warnings: doc.warnings,
    operations: doc.operations,
    executed_record_ids: doc.executed_record_ids,
    journal_group_id: doc.journal_group_id ?? null,
    approved_by: doc.approved_by ?? null,
    rejected_by: doc.rejected_by ?? null,
    rejection_reason: doc.rejection_reason ?? null,
    failure_reason: doc.failure_reason ?? null,
    created_at: doc.created_at.toISOString(),
    updated_at: doc.updated_at.toISOString(),
  };
}

export class ApprovalsService {
  static evaluateStatus(operations: ProposalOperationItem[], confidence: number, extraMissing: string[] = []): {
    status: ProposalStatus;
    missingFields: string[];
  } {
    const missing = new Set<string>(extraMissing);
    for (const op of operations) {
      for (const m of validateOperationReadiness(op)) {
        missing.add(m);
      }
    }
    const missingList = Array.from(missing);
    const status: ProposalStatus =
      missingList.length > 0 || confidence < 0.4 ? 'NEEDS_CLARIFICATION' : 'PENDING_APPROVAL';
    return { status, missingFields: missingList };
  }

  static async createProposal(
    scope: TenantScope,
    input: {
      sourceType: 'whatsapp_message' | 'business_note';
      sourceId: string;
      conversationId?: string | null;
      sourceChannel: 'whatsapp' | 'website';
      actorLabel: string;
      originalText: string;
      intent: string;
      confidence: number;
      extraMissingFields?: string[];
      clarificationQuestion?: string | null;
      rationale: string;
      warnings?: string[];
      operations: ProposalOperationItem[];
      supersedeProposalIds?: string[];
    }
  ) {
    const { status, missingFields } = this.evaluateStatus(
      input.operations,
      input.confidence,
      input.extraMissingFields
    );
    const now = new Date();

    const created = await ApprovalsRepository.insertProposal(scope, {
      version: 1,
      status,
      source_type: input.sourceType,
      source_id: input.sourceId,
      conversation_id: input.conversationId ?? null,
      source_channel: input.sourceChannel,
      actor_label: input.actorLabel,
      original_text: input.originalText,
      intent: input.intent,
      confidence: input.confidence,
      missing_fields: missingFields,
      clarification_question: input.clarificationQuestion ?? null,
      rationale: input.rationale,
      warnings: input.warnings ?? [],
      operations: input.operations,
      executed_record_ids: [],
      journal_group_id: null,
      created_at: now,
      updated_at: now,
    });

    if (input.supersedeProposalIds?.length) {
      for (const prevId of input.supersedeProposalIds) {
        const prev = await ApprovalsRepository.updateProposalStatus(scope, prevId, {
          status: 'SUPERSEDED',
        });
        if (prev) {
          await ApprovalsRepository.appendAuditLog(scope, {
            proposal_id: prevId,
            event_type: 'SUPERSEDED',
            actor_email: 'system',
            actor_role: 'system',
            before_snapshot: { status: prev.status },
            after_snapshot: { status: 'SUPERSEDED', superseded_by: created._id.toString() },
            correlation_id: crypto.randomUUID(),
            timestamp: new Date(),
          });
        }
      }
    }

    await ApprovalsRepository.appendAuditLog(scope, {
      proposal_id: created._id.toString(),
      event_type: 'CREATED',
      actor_email: input.actorLabel,
      actor_role: 'system',
      before_snapshot: null,
      after_snapshot: { status: created.status, version: created.version, operations: created.operations },
      correlation_id: crypto.randomUUID(),
      timestamp: now,
    });

    appMetrics.proposalsCreatedTotal += 1;
    wsEvents.emit('whatsapp.event', {
      companyId: scope.companyId,
      type: 'whatsapp.proposal_updated',
      proposalId: created._id.toString(),
      conversationId: created.conversation_id ?? null,
      status: created.status,
    });

    return serializeProposal(created);
  }

  static async listProposals(scope: TenantScope, filters: { status?: string; sourceType?: string }) {
    const [items, counts] = await Promise.all([
      ApprovalsRepository.listProposals(scope, filters),
      ApprovalsRepository.getStatusCounts(scope),
    ]);
    return {
      counts,
      items: items.map(serializeProposal),
    };
  }

  static async getProposalDetail(scope: TenantScope, id: string) {
    const doc = await ApprovalsRepository.findProposalById(scope, id);
    if (!doc) throw new NotFoundError('Proposal not found.');
    const auditLogs = await ApprovalsRepository.listAuditLogs(scope, doc._id.toString());
    return {
      proposal: serializeProposal(doc),
      auditLogs: auditLogs.map((l) => ({
        id: l._id.toString(),
        event_type: l.event_type,
        actor_email: l.actor_email,
        actor_role: l.actor_role,
        before_snapshot: l.before_snapshot,
        after_snapshot: l.after_snapshot,
        result_refs: l.result_refs ?? null,
        correlation_id: l.correlation_id,
        timestamp: l.timestamp.toISOString(),
      })),
    };
  }

  static async editProposal(
    scope: TenantScope,
    id: string,
    input: EditProposalInput,
    actor: { email: string; role: UserRole }
  ) {
    const existing = await ApprovalsRepository.findProposalById(scope, id);
    if (!existing) throw new NotFoundError('Proposal not found.');

    if (
      existing.status === 'EXECUTED' ||
      existing.status === 'EXECUTING' ||
      existing.status === 'REJECTED' ||
      existing.status === 'SUPERSEDED'
    ) {
      throw new ConflictError(`Cannot edit proposal in "${existing.status}" state.`);
    }
    if (existing.version !== input.version) {
      throw new ConflictError('Proposal version mismatch. Refresh before saving edits.');
    }

    const mergedOps: ProposalOperationItem[] = input.operations.map((op) => ({
      ...op,
      classification: op.classification ?? 'INFO_NOTE',
      products: op.products?.map((p) => ({
        ...p,
        unit: p.unit || 'pcs',
      })),
    }));

    const { status, missingFields } = this.evaluateStatus(mergedOps, Math.max(existing.confidence, 0.9));

    const updated = await ApprovalsRepository.updateProposalVersioned(scope, id, input.version, {
      operations: mergedOps,
      status,
      missing_fields: missingFields,
      warnings: missingFields.length === 0 ? [] : existing.warnings,
      clarification_question: missingFields.length === 0 ? null : existing.clarification_question,
      failure_reason: null,
    });

    if (!updated) {
      throw new ConflictError('Proposal was modified concurrently. Refresh and retry.');
    }

    await ApprovalsRepository.appendAuditLog(scope, {
      proposal_id: updated._id.toString(),
      event_type: 'EDITED',
      actor_email: actor.email,
      actor_role: actor.role,
      before_snapshot: { version: existing.version, status: existing.status, operations: existing.operations },
      after_snapshot: { version: updated.version, status: updated.status, operations: updated.operations },
      correlation_id: crypto.randomUUID(),
      timestamp: new Date(),
    });

    wsEvents.emit('whatsapp.event', {
      companyId: scope.companyId,
      type: 'whatsapp.proposal_updated',
      proposalId: updated._id.toString(),
      status: updated.status,
    });

    return serializeProposal(updated);
  }

  static async approveAndExecute(
    scope: TenantScope,
    id: string,
    input: ApproveProposalInput,
    actor: { email: string; role: UserRole; userId?: string }
  ) {
    const existing = await ApprovalsRepository.findProposalById(scope, id);
    if (!existing) throw new NotFoundError('Proposal not found.');
    if (existing.status === 'NEEDS_CLARIFICATION' || existing.status === 'DRAFT') {
      throw new ValidationError('Complete missing fields and save edits before approving.');
    }
    if (existing.version !== input.version) {
      throw new ConflictError('Proposal version mismatch. Refresh to inspect the latest proposal.');
    }

    const locked = await ApprovalsRepository.acquireExecutionLock(scope, id, input.version, actor.email);
    if (!locked) {
      throw new ConflictError('Proposal cannot be approved (already executing, executed, or modified).');
    }

    const correlationId = crypto.randomUUID();
    await ApprovalsRepository.appendAuditLog(scope, {
      proposal_id: id,
      event_type: 'EXECUTION_STARTED',
      actor_email: actor.email,
      actor_role: actor.role,
      before_snapshot: { status: 'PENDING_APPROVAL', version: input.version },
      after_snapshot: { status: 'EXECUTING', version: input.version },
      correlation_id: correlationId,
      timestamp: new Date(),
    });

    try {
      // Revalidate live domain targets immediately before execution
      for (const op of locked.operations) {
        if (op.bill_id && !(await BillsRepository.findBillById(scope, op.bill_id))) {
          throw new ValidationError('Linked bill no longer exists in this company workspace.');
        }
        if (op.worker_id && !(await WorkersRepository.findWorkerById(scope, op.worker_id))) {
          throw new ValidationError('Linked worker no longer exists in this company workspace.');
        }
        if (op.pay_record_id && !(await WorkersRepository.findPaymentById(scope, op.pay_record_id))) {
          throw new ValidationError('Linked payment record no longer exists in this company workspace.');
        }
        if (op.inventory_item_id && !(await InventoryRepository.findItemById(scope, op.inventory_item_id))) {
          throw new ValidationError('Linked inventory item no longer exists in this company workspace.');
        }
        if (op.warehouse_id && !(await InventoryRepository.findWarehouseById(scope, op.warehouse_id))) {
          throw new ValidationError('Linked warehouse no longer exists in this company workspace.');
        }
      }

      const { result } = await withOptionalTransaction(() =>
        BusinessActionExecutor.executeProposal(scope, locked, actor.email, actor.role, actor.userId)
      );

      const finalized = await ApprovalsRepository.updateProposalStatus(scope, id, {
        status: 'EXECUTED',
        executed_record_ids: result.executedRecords,
        journal_group_id: result.journalGroupId,
        failure_reason: null,
      });

      await ApprovalsRepository.appendAuditLog(scope, {
        proposal_id: id,
        event_type: 'EXECUTED',
        actor_email: actor.email,
        actor_role: actor.role,
        before_snapshot: { status: 'EXECUTING' },
        after_snapshot: {
          status: 'EXECUTED',
          executed_record_ids: result.executedRecords,
          journal_group_id: result.journalGroupId,
        },
        result_refs: result.executedRecords,
        correlation_id: correlationId,
        timestamp: new Date(),
      });

      appMetrics.proposalsApprovedTotal += 1;
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.proposal_updated',
        proposalId: id,
        status: 'EXECUTED',
      });
      wsEvents.emit('dashboard.update', { companyId: scope.companyId });

      return serializeProposal(finalized ?? locked);
    } catch (err: unknown) {
      appMetrics.proposalsFailedTotal += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      await ApprovalsRepository.updateProposalStatus(scope, id, {
        status: 'EXECUTION_FAILED',
        failure_reason: errMsg,
      });
      await ApprovalsRepository.appendAuditLog(scope, {
        proposal_id: id,
        event_type: 'EXECUTION_FAILED',
        actor_email: actor.email,
        actor_role: actor.role,
        before_snapshot: { status: 'EXECUTING' },
        after_snapshot: { status: 'EXECUTION_FAILED', failure_reason: errMsg },
        correlation_id: correlationId,
        timestamp: new Date(),
      });
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.proposal_updated',
        proposalId: id,
        status: 'EXECUTION_FAILED',
      });
      throw err;
    }
  }

  static async rejectProposal(
    scope: TenantScope,
    id: string,
    input: RejectProposalInput,
    actor: { email: string; role: UserRole }
  ) {
    const existing = await ApprovalsRepository.findProposalById(scope, id);
    if (!existing) throw new NotFoundError('Proposal not found.');

    if (existing.status === 'EXECUTED' || existing.status === 'EXECUTING') {
      throw new ConflictError(`Cannot reject proposal in "${existing.status}" state.`);
    }
    if (input.version !== undefined && existing.version !== input.version) {
      throw new ConflictError('Proposal version mismatch.');
    }

    const updated = await ApprovalsRepository.updateProposalStatus(scope, id, {
      status: 'REJECTED',
      rejected_by: actor.email,
      rejection_reason: input.reason || '',
    });

    await ApprovalsRepository.appendAuditLog(scope, {
      proposal_id: id,
      event_type: 'REJECTED',
      actor_email: actor.email,
      actor_role: actor.role,
      before_snapshot: { status: existing.status, version: existing.version },
      after_snapshot: { status: 'REJECTED', rejection_reason: input.reason || '' },
      correlation_id: crypto.randomUUID(),
      timestamp: new Date(),
    });

    appMetrics.proposalsRejectedTotal += 1;
    wsEvents.emit('whatsapp.event', {
      companyId: scope.companyId,
      type: 'whatsapp.proposal_updated',
      proposalId: id,
      status: 'REJECTED',
    });

    return serializeProposal(updated ?? existing);
  }

  static async getAuditHistory(scope: TenantScope, id: string) {
    const existing = await ApprovalsRepository.findProposalById(scope, id);
    if (!existing) throw new NotFoundError('Proposal not found.');
    const logs = await ApprovalsRepository.listAuditLogs(scope, id);
    return logs.map((l) => ({
      id: l._id.toString(),
      event_type: l.event_type,
      actor_email: l.actor_email,
      actor_role: l.actor_role,
      before_snapshot: l.before_snapshot,
      after_snapshot: l.after_snapshot,
      result_refs: l.result_refs ?? null,
      correlation_id: l.correlation_id,
      timestamp: l.timestamp.toISOString(),
    }));
  }
}

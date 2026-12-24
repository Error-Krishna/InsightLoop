import crypto from 'node:crypto';
import type { LlmNotebookOperation, NoteInterpretationStatus } from '@insightloop/shared';
import { env } from '../../config/env.js';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { AiService } from '../ai/ai.service.js';
import { AiIntelligenceService, registerWhatsAppNoteIngestHandler } from '../ai-intelligence/aiIntelligence.service.js';
import { EntityResolverService } from '../ai-intelligence/entityResolver.service.js';
import { type ProposalOperationItem } from '../approvals/approvals.repository.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { NotebookRepository, type BusinessNoteDoc } from './notebook.repository.js';
import { enqueueAiNotebookJob, isQueueSystemEnabled } from '../../queues/queue.config.js';
import { wsEvents } from '../../ws/gateway.js';

export interface AssistantReplyPayload {
  action: 'display' | 'download' | 'download_pdf' | 'navigate' | 'message';
  content?: string;
  file_url?: string;
  url?: string;
  message?: string;
  bill_id?: string;
  bill_number?: string;
}

const MISSING_FIELD_PROMPTS: Record<string, string> = {
  customer: 'customer name or phone number',
  bill_id: 'target invoice / bill number (or customer name)',
  bill_type: 'bill type (kacha or pakka)',
  products: 'product name, quantity, unit, and rate',
  rate: 'unit rate for each product',
  quantity: 'item quantity',
  gst_number: 'buyer/company GST number',
  gst_percentage: 'GST percentage (e.g. 5, 12, or 18)',
  worker_name: 'worker name',
  worker_id: 'which exact worker to update/remove',
  worker_changes: 'what worker details should be updated',
  pay_record_id: 'which unpaid pay record (or mark as Worker Advance / Standalone Wage)',
  inventory_type: 'inventory category (finished, semi_finished, or raw)',
  inventory_name: 'inventory item name',
  inventory_unit: 'measurement unit (e.g. pcs, kg, m)',
  inventory_item_id: 'exact inventory item name/category to update or delete',
  inventory_changes: 'which fields to update (quantity, price, reorder level, etc.)',
  warehouse_name: 'warehouse name',
  warehouse_id: 'which exact warehouse to update or delete',
  raw_item_id: 'raw material name to issue',
  material_name: 'material / production task name',
  assignment_id: 'which open material assignment to complete or cancel',
  amount: 'exact amount',
  classification: 'whether this is an invoice receipt, advance, or wage expense',
  accounts: 'source and destination cash/bank account names',
  bill_changes: 'which bill fields or products should be modified',
  ledger_group_id: 'target journal group ID to reverse',
  reason: 'reason for the ledger reversal',
  settings_patch: 'which workspace or company profile setting to change',
  clarification: 'exact operation and details you want performed',
};

function isDirectReadCommand(normalized: string): boolean {
  const prefixes = [
    'export business',
    'export sales',
    'export revenue',
    'export worker',
    'export labor',
    'export staff',
    'export salary',
    'export payment',
    'export payroll',
    'export complete',
    'export all',
    'export full',
    'show revenue',
    'show me revenue',
    'show profit',
    'show me profit',
    'show worker',
    'show me worker',
    'display revenue',
    'display profit',
    'display worker',
    'go to dashboard',
    'go to workers',
    'go to bills',
    'go to inventory',
    'navigate to dashboard',
    'navigate to workers',
    'navigate to bills',
    'navigate to inventory',
  ];
  return prefixes.some((p) => normalized.startsWith(p));
}

function buildClarificationPrompt(missingFields: string[], warnings: string[]): string | null {
  const unique = Array.from(new Set(missingFields.filter((f) => f !== 'supported_workflow')));
  if (unique.length === 0) return null;
  const readable = unique.map((f) => MISSING_FIELD_PROMPTS[f] ?? f.replaceAll('_', ' '));
  const warningNote = warnings.length > 0 ? ` (${warnings[0]})` : '';
  return `Before I proceed, please clarify: ${readable.join(', ')}.${warningNote}`;
}

function serializeNote(doc: BusinessNoteDoc) {
  return {
    id: doc._id.toString(),
    original_text: doc.original_text,
    channel: doc.channel,
    author_email: doc.author_email,
    source_message_id: doc.source_message_id ?? null,
    source_phone: doc.source_phone ?? null,
    interpretation_version: doc.interpretation_version,
    interpretation_status: doc.interpretation_status,
    ai_intent: doc.ai_intent ?? null,
    ai_confidence: doc.ai_confidence ?? null,
    ai_rationale: doc.ai_rationale ?? null,
    clarification_question: doc.clarification_question ?? null,
    error_message: doc.error_message ?? null,
    proposal_ids: doc.proposal_ids,
    created_at: doc.created_at.toISOString(),
    updated_at: doc.updated_at.toISOString(),
  };
}

export class NotebookService {
  static async createWebsiteNote(scope: TenantScope, authorEmail: string, text: string) {
    const company = await AuthRepository.findCompany({ company_id: scope.companyId });
    if (company?.workspace_settings?.ai_notebook_enabled === false) {
      throw new ForbiddenError('AI Business Notebook is disabled for this workspace.');
    }

    const useQueue = isQueueSystemEnabled();
    const now = new Date();
    const note = await NotebookRepository.insertNote(scope, {
      original_text: text,
      channel: 'website',
      author_email: authorEmail,
      source_message_id: null,
      source_phone: null,
      interpretation_version: 0,
      interpretation_status: useQueue ? 'INTERPRETING' : 'RECEIVED',
      proposal_ids: [],
      created_at: now,
      updated_at: now,
    });

    if (useQueue) {
      await enqueueAiNotebookJob(
        {
          companyId: getScopeCompanyId(scope),
          noteId: note._id.toString(),
          conversationId: null,
          cleanText: text,
        },
        note.interpretation_version
      );
      return {
        note: serializeNote(note),
        proposal: null,
        queued: true,
      };
    }

    return this.interpretAndPropose(scope, note, null);
  }

  static async ingestWhatsAppNote(
    scope: TenantScope,
    params: {
      originalText: string;
      sourceMessageId: string;
      conversationId: string | null;
      actorPhone: string;
    }
  ): Promise<{ noteId: string; proposalId: string | null }> {
    const cleanText = AiIntelligenceService.stripNoteCommandPrefix(params.originalText) || params.originalText;
    const now = new Date();
    const note = await NotebookRepository.insertNote(scope, {
      original_text: params.originalText,
      channel: 'whatsapp',
      author_email: params.actorPhone,
      source_message_id: params.sourceMessageId,
      source_phone: params.actorPhone,
      interpretation_version: 0,
      interpretation_status: 'RECEIVED',
      proposal_ids: [],
      created_at: now,
      updated_at: now,
    });

    const result = await this.interpretAndPropose(scope, note, params.conversationId, cleanText);
    return {
      noteId: result.note.id,
      proposalId: result.proposal?.id ?? null,
    };
  }

  static async retryNote(scope: TenantScope, noteId: string) {
    const note = await NotebookRepository.findNoteById(scope, noteId);
    if (!note) throw new NotFoundError('Business note not found.');
    const cleanText =
      note.channel === 'whatsapp'
        ? AiIntelligenceService.stripNoteCommandPrefix(note.original_text) || note.original_text
        : note.original_text;

    if (isQueueSystemEnabled()) {
      const updated = await NotebookRepository.updateInterpretation(scope, noteId, {
        interpretation_status: 'INTERPRETING',
        error_message: null,
      });
      await enqueueAiNotebookJob(
        {
          companyId: getScopeCompanyId(scope),
          noteId,
          conversationId: null,
          cleanText,
        },
        updated?.interpretation_version ?? note.interpretation_version + 1
      );
      return {
        note: serializeNote(updated ?? note),
        proposal: null,
        queued: true,
      };
    }

    return this.interpretAndPropose(scope, note, null, cleanText);
  }

  static async followupNote(scope: TenantScope, noteId: string, answer: string, _actorEmail: string) {
    const company = await AuthRepository.findCompany({ company_id: scope.companyId });
    if (company?.workspace_settings?.ai_notebook_enabled === false) {
      throw new ForbiddenError('AI Business Notebook is disabled for this workspace.');
    }

    const note = await NotebookRepository.findNoteById(scope, noteId);
    if (!note) throw new NotFoundError('Business note not found.');

    const history: { role: 'user' | 'assistant'; text: string }[] = [];
    const supersedeProposalIds: string[] = [];

    for (const pid of note.proposal_ids) {
      try {
        const detail = await ApprovalsService.getProposalDetail(scope, pid);
        const prop = detail.proposal;
        if (prop.status === 'NEEDS_CLARIFICATION' || prop.status === 'DRAFT' || prop.status === 'PENDING_APPROVAL') {
          supersedeProposalIds.push(prop.id);
        }
        const savedHist = prop.operations?.[0]?.followup_history;
        if (Array.isArray(savedHist)) {
          for (const entry of savedHist) {
            history.push(entry);
          }
        }
      } catch {
        // SILENT-FALLBACK-REASON: Superseded or removed proposal detail is skipped gracefully
      }
    }

    if (note.clarification_question && !history.some((h) => h.text === note.clarification_question)) {
      history.push({ role: 'assistant', text: note.clarification_question });
    }
    history.push({ role: 'user', text: answer.trim() });

    return this.interpretAndPropose(scope, note, null, note.original_text, {
      conversationHistory: history,
      supersedeProposalIds,
    });
  }

  static async processQueuedNote(
    scope: TenantScope,
    noteId: string,
    conversationId: string | null,
    cleanText?: string
  ) {
    const note = await NotebookRepository.findNoteById(scope, noteId);
    if (!note) return null;
    const result = await this.interpretAndPropose(scope, note, conversationId, cleanText);
    wsEvents.emit('whatsapp.event', {
      companyId: scope.companyId,
      type: 'notebook.note_processed',
      noteId: result.note.id,
      interpretationStatus: result.note.interpretation_status,
      proposalId: result.proposal?.id ?? null,
    });
    return result;
  }

  static async listNotes(
    scope: TenantScope,
    filters: { channel?: string; status?: string; intent?: string; search?: string }
  ) {
    const notes = await NotebookRepository.listNotes(scope, filters);
    return notes.map(serializeNote);
  }

  static async getNoteDetail(scope: TenantScope, noteId: string) {
    const note = await NotebookRepository.findNoteById(scope, noteId);
    if (!note) throw new NotFoundError('Business note not found.');

    const proposals = [];
    for (const pid of note.proposal_ids) {
      try {
        const detail = await ApprovalsService.getProposalDetail(scope, pid);
        proposals.push(detail.proposal);
      } catch {
        // SILENT-FALLBACK-REASON: Linked proposal may have been archived or omitted cleanly
      }
    }

    return {
      note: serializeNote(note),
      proposals,
    };
  }

  private static async resolveOperation(
    scope: TenantScope,
    op: LlmNotebookOperation,
    warnings: string[],
    extraMissing: Set<string>
  ): Promise<ProposalOperationItem> {
    const item: ProposalOperationItem = {
      action_id: crypto.randomUUID(),
      action_code: op.actionCode,
      classification: op.classification,
      bill_type: op.billType ?? undefined,
      buyer_address: op.buyerAddress ?? undefined,
      gst_number: op.gstNumber ?? undefined,
      gst_percentage: op.gstPercentage ?? undefined,
      worker_phone: op.workerPhone ?? undefined,
      worker_address: op.workerAddress ?? undefined,
      worker_age: op.workerAge ?? undefined,
      worker_is_active: op.workerIsActive ?? undefined,
      inventory_type: op.inventoryType ?? undefined,
      inventory_name: op.inventoryNameHint ?? undefined,
      inventory_unit: op.inventoryUnit ?? undefined,
      quantity: op.quantity ?? undefined,
      selling_price: op.sellingPrice ?? undefined,
      cost_price: op.costPrice ?? undefined,
      reorder_level: op.reorderLevel ?? undefined,
      warehouse_name: op.warehouseNameHint ?? undefined,
      warehouse_location: op.warehouseLocation ?? undefined,
      material_name: op.materialName ?? undefined,
      raw_per_unit: op.rawPerUnit ?? undefined,
      issue_quantity: op.issueQuantity ?? undefined,
      price_per_unit: op.pricePerUnit ?? undefined,
      wage_amount: op.wageAmount ?? undefined,
      raw_returned_quantity: op.rawReturnedQuantity ?? undefined,
      ship_all: op.shipAll ?? undefined,
      ledger_group_id: op.ledgerGroupId ?? undefined,
      reason: op.reason ?? undefined,
      report_type: op.reportType ?? undefined,
      navigate_to: op.navigateTo ?? undefined,
      settings_patch: op.settingsPatch ?? undefined,
      amount: op.amount ?? undefined,
      date: op.date ?? undefined,
      account_name: op.accountHint ?? 'Cash / Bank Account',
      expense_category: op.expenseCategory ?? undefined,
      notes: op.notes ?? undefined,
    };

    if (op.products?.length) {
      item.products = [];
      for (const rawLine of op.products) {
        const resolvedProd = await EntityResolverService.resolveProduct(scope, rawLine.productText);
        if (rawLine.rate == null && resolvedProd.sellingPrice == null) {
          extraMissing.add('rate');
        }
        item.products.push({
          name: resolvedProd.name ?? rawLine.productText,
          inventory_item_id: resolvedProd.inventoryItemId,
          quantity: rawLine.quantity,
          unit: rawLine.unit || resolvedProd.unit || 'pcs',
          size: rawLine.size ?? null,
          rate: rawLine.rate ?? resolvedProd.sellingPrice ?? 0,
        });
      }
    }

    const needsAnyStatusBill =
      op.actionCode === 'UPDATE_BILL' ||
      op.actionCode === 'CONVERT_BILL_TO_PAKKA' ||
      op.actionCode === 'DELETE_BILL' ||
      op.actionCode === 'CREATE_SHIPMENT' ||
      op.actionCode === 'DOWNLOAD_BILL_PDF' ||
      op.actionCode === 'SEND_BILL_WHATSAPP' ||
      op.actionCode === 'ASSIGN_MATERIAL';

    if (needsAnyStatusBill && (op.billNumberHint || op.partyNameHint || op.partyPhoneHint)) {
      const billMatch = await EntityResolverService.resolveBillAnyStatus(
        scope,
        op.billNumberHint,
        op.partyNameHint,
        op.partyPhoneHint
      );
      warnings.push(...billMatch.warnings);
      if (billMatch.matched && !billMatch.ambiguous && billMatch.billId) {
        item.bill_id = billMatch.billId;
        item.bill_number = billMatch.billNumber;
        item.buyer_name = op.partyNameHint ?? billMatch.buyerName ?? undefined;
        item.before_summary = `Invoice ${billMatch.billNumber} (${billMatch.buyerName || 'Customer'})`;
      } else {
        extraMissing.add('bill_id');
      }
    } else if (op.partyNameHint || op.partyPhoneHint || op.billNumberHint) {
      const cust = await EntityResolverService.resolveCustomer(
        scope,
        op.partyPhoneHint,
        op.partyNameHint,
        op.billNumberHint
      );
      warnings.push(...cust.warnings);
      item.buyer_name = cust.customerName ?? op.partyNameHint ?? undefined;
      item.buyer_phone = cust.customerPhone ?? op.partyPhoneHint ?? undefined;

      if (cust.ambiguous) {
        extraMissing.add('customer');
      } else if (cust.openBills.length === 1) {
        item.bill_id = cust.openBills[0].billId;
        item.bill_number = cust.openBills[0].invoiceNumber;
        item.before_summary = `Invoice ${cust.openBills[0].invoiceNumber} balance due: ₹${cust.openBills[0].balanceDue}`;
        if (op.actionCode === 'RECORD_CUSTOMER_RECEIPT' && op.amount) {
          const after = Math.max(cust.openBills[0].balanceDue - op.amount, 0);
          item.after_summary = `Remaining balance after ₹${op.amount}: ₹${after}`;
        }
      } else if (op.actionCode === 'RECORD_CUSTOMER_RECEIPT' && op.classification === 'INVOICE_RECEIPT') {
        extraMissing.add('bill_id');
        if (cust.openBills.length > 1) {
          warnings.push(
            `${cust.openBills.length} open invoices exist for ${item.buyer_name || 'customer'}; select target invoice or mark as Customer Advance.`
          );
        }
      }
    }

    if (op.workerNameHint) {
      if (op.actionCode === 'CREATE_WORKER') {
        item.worker_name = op.workerNameHint;
      } else {
        const worker = await EntityResolverService.resolveWorker(scope, op.workerNameHint);
        warnings.push(...worker.warnings);
        item.worker_id = worker.workerId;
        item.worker_name = worker.workerName ?? op.workerNameHint;

        if (worker.ambiguous || !worker.matched) {
          extraMissing.add('worker_id');
        } else if (worker.openPayRecords.length === 1 && op.classification === 'WORKER_SETTLEMENT') {
          item.pay_record_id = worker.openPayRecords[0].payRecordId;
          item.before_summary = `Pay record "${worker.openPayRecords[0].productName}" due: ₹${worker.openPayRecords[0].balanceDue}`;
          if (op.amount) {
            const after = Math.max(worker.openPayRecords[0].balanceDue - op.amount, 0);
            item.after_summary = `Remaining payable after ₹${op.amount}: ₹${after}`;
          }
        } else if (op.actionCode === 'RECORD_WORKER_PAYMENT' && op.classification === 'WORKER_SETTLEMENT') {
          extraMissing.add('pay_record_id');
          if (worker.openPayRecords.length === 0) {
            warnings.push(
              `No open pay_record found for ${worker.workerName}; classify as Worker Advance or Standalone Wage Expense before approving.`
            );
          } else if (worker.openPayRecords.length > 1) {
            warnings.push(
              `${worker.openPayRecords.length} unpaid pay records found for ${worker.workerName}; select target pay record.`
            );
          }
        } else if ((op.actionCode === 'COMPLETE_ASSIGNMENT' || op.actionCode === 'CANCEL_ASSIGNMENT') && worker.workerId) {
          const assign = await EntityResolverService.resolveOpenAssignment(scope, worker.workerId, op.materialName);
          warnings.push(...assign.warnings);
          if (assign.matched && !assign.ambiguous && assign.assignmentId) {
            item.assignment_id = assign.assignmentId;
            item.material_name = assign.materialName ?? item.material_name;
          } else {
            extraMissing.add('assignment_id');
          }
        }
      }
    }

    if (
      (op.actionCode === 'UPDATE_INVENTORY_ITEM' || op.actionCode === 'DELETE_INVENTORY_ITEM') &&
      op.inventoryNameHint
    ) {
      const inv = await EntityResolverService.resolveInventoryItemByHint(
        scope,
        op.inventoryNameHint,
        op.inventoryType ?? null
      );
      warnings.push(...inv.warnings);
      if (inv.matched && !inv.ambiguous && inv.itemId) {
        item.inventory_item_id = inv.itemId;
        item.inventory_type = inv.itemType ?? item.inventory_type;
        item.inventory_name = inv.name ?? item.inventory_name;
        item.inventory_unit = inv.unit ?? item.inventory_unit;
        item.before_summary = `${inv.name} (${inv.itemType}): ${inv.quantity} ${inv.unit}`;
      } else {
        extraMissing.add('inventory_item_id');
      }
    }

    if (op.actionCode === 'ASSIGN_MATERIAL' && (op.materialName || op.inventoryNameHint)) {
      const rawInv = await EntityResolverService.resolveInventoryItemByHint(
        scope,
        op.inventoryNameHint || op.materialName,
        'raw'
      );
      warnings.push(...rawInv.warnings);
      if (rawInv.matched && !rawInv.ambiguous && rawInv.itemId) {
        item.raw_item_id = rawInv.itemId;
      } else {
        extraMissing.add('raw_item_id');
      }
    }

    if (op.warehouseNameHint && op.actionCode !== 'CREATE_WAREHOUSE') {
      const wh = await EntityResolverService.resolveWarehouseByHint(scope, op.warehouseNameHint);
      warnings.push(...wh.warnings);
      if (wh.matched && !wh.ambiguous && wh.warehouseId) {
        item.warehouse_id = wh.warehouseId;
        item.warehouse_name = wh.name ?? item.warehouse_name;
      } else if (op.actionCode === 'UPDATE_WAREHOUSE' || op.actionCode === 'DELETE_WAREHOUSE') {
        extraMissing.add('warehouse_id');
      }
    }

    if (
      op.actionCode === 'DELETE_BILL' ||
      op.actionCode === 'DELETE_WORKER' ||
      op.actionCode === 'DELETE_INVENTORY_ITEM' ||
      op.actionCode === 'DELETE_WAREHOUSE' ||
      op.actionCode === 'REVERSE_LEDGER_GROUP'
    ) {
      warnings.push('Destructive action: confirm permanently before approving.');
    }

    return item;
  }

  private static async buildDirectReadReply(
    scope: TenantScope,
    authorEmail: string,
    op: ProposalOperationItem,
    rawText: string
  ): Promise<AssistantReplyPayload | null> {
    if (op.action_code === 'ANALYTICS_QUERY') {
      const metric = op.report_type || 'revenue_trends';
      const data = await AiService.getAnalyticsData(scope, metric);
      return {
        action: 'display',
        content: JSON.stringify({ type: metric, data }),
      };
    }
    if (op.action_code === 'EXPORT_REPORT') {
      const validExports = new Set(['business_trends', 'worker_management', 'salary_payments', 'complete_analytics']);
      const reportType = op.report_type && validExports.has(op.report_type) ? op.report_type : 'business_trends';
      const fileUrl = await DashboardService.generateExportFile(scope, reportType);
      return {
        action: 'download',
        file_url: fileUrl,
        message: `Your ${reportType.replaceAll('_', ' ')} export is ready!`,
      };
    }
    if (op.action_code === 'NAVIGATE_PAGE' && op.navigate_to) {
      return {
        action: 'navigate',
        url: op.navigate_to,
        message: `Navigate to ${op.navigate_to}`,
      };
    }
    if (op.action_code === 'DOWNLOAD_BILL_PDF' && op.bill_id) {
      return {
        action: 'download_pdf',
        bill_id: op.bill_id,
        bill_number: op.bill_number ?? undefined,
        file_url: `/bills/${op.bill_id}/pdf`,
        message: `PDF for invoice ${op.bill_number || op.bill_id} is ready to download.`,
      };
    }
    const normalized = rawText.trim().toLowerCase();
    if (isDirectReadCommand(normalized)) {
      const res = await AiService.processAiCommand(scope, authorEmail, rawText);
      return {
        action: (res.action as AssistantReplyPayload['action']) || 'message',
        content: res.content as string | undefined,
        file_url: res.file_url as string | undefined,
        url: res.url as string | undefined,
        message: res.message as string | undefined,
      };
    }
    return null;
  }

  private static async interpretAndPropose(
    scope: TenantScope,
    note: BusinessNoteDoc,
    conversationId: string | null,
    overrideText?: string,
    options?: {
      conversationHistory?: { role: 'user' | 'assistant'; text: string }[];
      supersedeProposalIds?: string[];
    }
  ) {
    const inputText = overrideText ?? note.original_text;
    try {
      const trimmedLower = inputText.trim().toLowerCase();
      const isDirectAssistantRead =
        !options?.conversationHistory?.length && isDirectReadCommand(trimmedLower);

      if (isDirectAssistantRead) {
        const directReply = await this.buildDirectReadReply(
          scope,
          note.author_email,
          { action_id: crypto.randomUUID(), action_code: 'ADD_NOTE', classification: 'ANALYTICS_READ' },
          inputText
        );
        const updated = await NotebookRepository.updateInterpretation(scope, note._id.toString(), {
          interpretation_status: 'PROPOSAL_CREATED',
          ai_intent: trimmedLower.includes('go to') || trimmedLower.includes('navigate') ? 'NAVIGATION' : 'ANALYTICS_OR_EXPORT',
          ai_confidence: 1,
          ai_rationale: 'Executed read/export/navigation command directly',
          clarification_question: null,
          error_message: null,
        });
        return {
          note: serializeNote(updated ?? note),
          proposal: null,
          assistant_reply: directReply,
        };
      }

      const interpreted = await AiIntelligenceService.interpretNotebook(
        inputText,
        env.APP_TIME_ZONE,
        options?.conversationHistory
      );
      const warnings: string[] = [];
      const extraMissing = new Set<string>(interpreted.missingFields);
      const resolvedOps: ProposalOperationItem[] = [];

      const opsInput =
        interpreted.operations.length > 0
          ? interpreted.operations
          : [
              {
                actionCode: 'ADD_NOTE' as const,
                classification: 'INFO_NOTE' as const,
                notes: inputText,
              },
            ];

      for (const rawOp of opsInput) {
        const resolved = await this.resolveOperation(scope, rawOp, warnings, extraMissing);
        if (options?.conversationHistory?.length && resolvedOps.length === 0) {
          resolved.followup_history = options.conversationHistory;
        }
        resolvedOps.push(resolved);
      }

      if (interpreted.intent === 'UNKNOWN') {
        extraMissing.add('clarification');
      }

      const primaryOp = resolvedOps[0];
      const isReadOnlyIntent =
        resolvedOps.length === 1 &&
        (primaryOp.action_code === 'ANALYTICS_QUERY' ||
          primaryOp.action_code === 'EXPORT_REPORT' ||
          primaryOp.action_code === 'NAVIGATE_PAGE' ||
          primaryOp.action_code === 'DOWNLOAD_BILL_PDF');

      if (isReadOnlyIntent && extraMissing.size === 0) {
        const assistantReply = await this.buildDirectReadReply(scope, note.author_email, primaryOp, inputText);
        if (assistantReply) {
          const updated = await NotebookRepository.updateInterpretation(scope, note._id.toString(), {
            interpretation_status: 'PROPOSAL_CREATED',
            ai_intent: interpreted.intent,
            ai_confidence: interpreted.confidence,
            ai_rationale: interpreted.rationale,
            clarification_question: null,
            error_message: null,
          });
          return {
            note: serializeNote(updated ?? note),
            proposal: null,
            assistant_reply: assistantReply,
          };
        }
      }

      const { missingFields: evaluatedMissing } = ApprovalsService.evaluateStatus(
        resolvedOps,
        interpreted.confidence,
        Array.from(extraMissing)
      );
      const clarificationPrompt =
        interpreted.clarificationQuestion?.trim() ||
        buildClarificationPrompt(evaluatedMissing, warnings);

      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'business_note',
        sourceId: note._id.toString(),
        conversationId,
        sourceChannel: note.channel,
        actorLabel: note.author_email,
        originalText: note.original_text,
        intent: interpreted.intent,
        confidence: interpreted.confidence,
        extraMissingFields: evaluatedMissing,
        clarificationQuestion: evaluatedMissing.length > 0 || interpreted.confidence < 0.4 ? clarificationPrompt : null,
        rationale: interpreted.rationale || `Interpreted note (${interpreted.intent})`,
        warnings,
        operations: resolvedOps,
        supersedeProposalIds: options?.supersedeProposalIds,
      });

      const interpStatus: NoteInterpretationStatus =
        proposal.status === 'NEEDS_CLARIFICATION' ? 'NEEDS_CLARIFICATION' : 'PROPOSAL_CREATED';

      const updated = await NotebookRepository.updateInterpretation(scope, note._id.toString(), {
        interpretation_status: interpStatus,
        ai_intent: interpreted.intent,
        ai_confidence: interpreted.confidence,
        ai_rationale: interpreted.rationale,
        clarification_question: proposal.clarification_question ?? null,
        error_message: null,
        proposal_ids: Array.from(new Set([...note.proposal_ids, proposal.id])),
      });

      return {
        note: serializeNote(updated ?? note),
        proposal,
        assistant_reply:
          proposal.status === 'NEEDS_CLARIFICATION'
            ? {
                action: 'message' as const,
                content: proposal.clarification_question || 'Please provide additional details so I can prepare this action.',
              }
            : {
                action: 'message' as const,
                content: `Prepared action proposal (${proposal.intent}) for your confirmation.`,
              },
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err, companyId: scope.companyId, noteId: note._id.toString() }, 'Notebook AI interpretation failed; note retained');
      const updated = await NotebookRepository.updateInterpretation(scope, note._id.toString(), {
        interpretation_status: 'FAILED',
        error_message: errMsg,
      });
      return {
        note: serializeNote(updated ?? note),
        proposal: null,
      };
    }
  }
}

export function wireNotebookHooks(): void {
  registerWhatsAppNoteIngestHandler((scope, params) => NotebookService.ingestWhatsAppNote(scope, params));
}

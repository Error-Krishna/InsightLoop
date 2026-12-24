import crypto from 'node:crypto';
import type { LlmNotebookOperation, NoteInterpretationStatus } from '@insightloop/shared';
import { env } from '../../config/env.js';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { AiIntelligenceService, registerWhatsAppNoteIngestHandler } from '../ai-intelligence/aiIntelligence.service.js';
import { EntityResolverService } from '../ai-intelligence/entityResolver.service.js';
import { type ProposalOperationItem } from '../approvals/approvals.repository.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { NotebookRepository, type BusinessNoteDoc } from './notebook.repository.js';
import { enqueueAiNotebookJob, isQueueSystemEnabled } from '../../queues/queue.config.js';
import { wsEvents } from '../../ws/gateway.js';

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
      amount: op.amount ?? undefined,
      date: op.date ?? undefined,
      account_name: op.accountHint ?? 'Cash / Bank Account',
      expense_category: op.expenseCategory ?? undefined,
      notes: op.notes ?? undefined,
    };

    if (op.partyNameHint || op.partyPhoneHint || op.billNumberHint) {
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
      }
    }

    return item;
  }

  private static async interpretAndPropose(
    scope: TenantScope,
    note: BusinessNoteDoc,
    conversationId: string | null,
    overrideText?: string
  ) {
    const inputText = overrideText ?? note.original_text;
    try {
      const interpreted = await AiIntelligenceService.interpretNotebook(inputText, env.APP_TIME_ZONE);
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
        resolvedOps.push(resolved);
      }

      if (interpreted.intent === 'UNKNOWN') {
        extraMissing.add('clarification');
      }

      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'business_note',
        sourceId: note._id.toString(),
        conversationId,
        sourceChannel: note.channel,
        actorLabel: note.author_email,
        originalText: note.original_text,
        intent: interpreted.intent,
        confidence: interpreted.confidence,
        extraMissingFields: Array.from(extraMissing),
        clarificationQuestion: interpreted.clarificationQuestion ?? null,
        rationale: interpreted.rationale || `Interpreted note (${interpreted.intent})`,
        warnings,
        operations: resolvedOps,
      });

      const interpStatus: NoteInterpretationStatus =
        proposal.status === 'NEEDS_CLARIFICATION' ? 'NEEDS_CLARIFICATION' : 'PROPOSAL_CREATED';

      const updated = await NotebookRepository.updateInterpretation(scope, note._id.toString(), {
        interpretation_status: interpStatus,
        ai_intent: interpreted.intent,
        ai_confidence: interpreted.confidence,
        ai_rationale: interpreted.rationale,
        clarification_question: interpreted.clarificationQuestion ?? null,
        error_message: null,
        proposal_ids: Array.from(new Set([...note.proposal_ids, proposal.id])),
      });

      return {
        note: serializeNote(updated ?? note),
        proposal,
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

import crypto from 'node:crypto';
import {
  LlmMessageClassificationSchema,
  LlmNotebookInterpretationSchema,
  LlmOrderExtractionSchema,
  normalizePhoneNumber,
  type LlmMessageClassification,
  type LlmNotebookInterpretation,
  type LlmOrderExtraction,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { logger } from '../../utils/logger.js';
import { ApprovalsRepository, type ProposalOperationItem } from '../approvals/approvals.repository.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { WhatsAppInboxRepository } from '../whatsapp/inbox.repository.js';
import { type WhatsAppMessageDoc } from '../whatsapp/whatsapp.repository.js';
import { registerWhatsAppPostIngestHook } from '../whatsapp/whatsapp.service.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { WhatsAppAdminAssistantService } from '../whatsapp/adminAssistant.service.js';
import { WhatsAppCustomerAgentService } from '../whatsapp/customerAgent.service.js';
import { WhatsAppFoundationService } from '../whatsapp/whatsapp.service.js';
import { EntityResolverService } from './entityResolver.service.js';
import { LlmClient } from './llm.client.js';

type WhatsAppNoteIngestHandler = (
  scope: TenantScope,
  params: {
    originalText: string;
    sourceMessageId: string;
    conversationId: string | null;
    actorPhone: string;
  }
) => Promise<{ noteId: string; proposalId: string | null }>;

let whatsAppNoteHandler: WhatsAppNoteIngestHandler | null = null;

export function registerWhatsAppNoteIngestHandler(handler: WhatsAppNoteIngestHandler | null): void {
  whatsAppNoteHandler = handler;
}

const CLASSIFY_SYSTEM_PROMPT = `You are a manufacturing operations classifier. Return strictly JSON with:
{ "intent": one of [ORDER_INTENT, PRODUCT_ENQUIRY, INVOICE_REQUEST, PAYMENT_NOTIFICATION, DELIVERY_ENQUIRY, COMPLAINT_OR_RETURN, GENERAL, NOTE_COMMAND, UNKNOWN], "confidence": 0..1, "reason": string, "suggestedBillNumber": string|null }.
Classify greetings, small talk, or unclear chat as GENERAL/UNKNOWN. Do not assume order intent without clear purchase request.`;

const EXTRACT_ORDER_SYSTEM_PROMPT = `You extract draft customer order fields into strictly JSON:
{ "intent": "CREATE_ORDER_DRAFT"|"AMEND_ORDER_DRAFT"|"UNKNOWN", "confidence": 0..1, "customerNameHint": string|null, "customerPhone": string|null, "items": [{"productText": string, "quantity": number, "unit": string, "size": string|null, "rate": number|null}], "requestedDeliveryDate": string|null, "missingFields": string[], "clarificationQuestion": string|null, "rationale": string, "requiresOwnerApproval": true }.
Never invent IDs, rates or sizes not in the message.`;

const INTERPRET_NOTE_SYSTEM_PROMPT = `You are InsightLoop's ERP Operations Agent & Business Notebook Interpreter. Return strictly JSON matching:
{
  "intent": one of [RECEIVE_PAYMENT, WORKER_PAYMENT, FINANCIAL_SETTLEMENT, RECORD_PURCHASE, RECORD_EXPENSE, UPDATE_RECEIVABLE, UPDATE_PAYABLE, CREATE_REMINDER, ADD_NOTE, BILL_MANAGEMENT, WORKER_MANAGEMENT, INVENTORY_MANAGEMENT, WAREHOUSE_MANAGEMENT, ASSIGNMENT_MANAGEMENT, LEDGER_MANAGEMENT, SETTINGS_MANAGEMENT, ANALYTICS_OR_EXPORT, NAVIGATION, UNKNOWN],
  "confidence": 0..1,
  "operations": [{
    "actionCode": one of [CREATE_ORDER_DRAFT, CONFIRM_ORDER, UPDATE_BILL, CONVERT_BILL_TO_PAKKA, DELETE_BILL, CREATE_SHIPMENT, DOWNLOAD_BILL_PDF, SEND_BILL_WHATSAPP, CREATE_WORKER, UPDATE_WORKER, DELETE_WORKER, ASSIGN_MATERIAL, COMPLETE_ASSIGNMENT, CANCEL_ASSIGNMENT, CREATE_INVENTORY_ITEM, UPDATE_INVENTORY_ITEM, DELETE_INVENTORY_ITEM, CREATE_WAREHOUSE, UPDATE_WAREHOUSE, DELETE_WAREHOUSE, RECORD_CUSTOMER_RECEIPT, RECORD_WORKER_PAYMENT, RECORD_PURCHASE_DRAFT, RECORD_EXPENSE, RECORD_TRANSFER, UPDATE_RECEIVABLE, UPDATE_PAYABLE, REVERSE_LEDGER_GROUP, UPDATE_PROFILE_SETTINGS, CREATE_REMINDER, ANALYTICS_QUERY, EXPORT_REPORT, NAVIGATE_PAGE, ADD_NOTE],
    "classification": one of [INVOICE_RECEIPT, CUSTOMER_ADVANCE, WORKER_SETTLEMENT, WORKER_WAGE_EXPENSE, WORKER_ADVANCE, BILL_EXPENSE, ACCOUNT_TRANSFER, OPERATIONAL_CRUD, ANALYTICS_READ, INFO_NOTE],
    "partyNameHint": string|null, "partyPhoneHint": string|null, "buyerAddress": string|null,
    "gstNumber": string|null, "gstPercentage": number|null, "billType": "kacha"|"pakka"|null,
    "products": [{"productText": string, "quantity": number, "unit": string, "size": string|null, "rate": number|null}]|null,
    "workerNameHint": string|null, "workerPhone": string|null, "workerAddress": string|null, "workerAge": number|null, "workerIsActive": boolean|null,
    "billNumberHint": string|null,
    "inventoryType": "finished"|"semi_finished"|"raw"|null, "inventoryNameHint": string|null, "inventoryUnit": string|null, "quantity": number|null, "sellingPrice": number|null, "costPrice": number|null, "reorderLevel": number|null,
    "warehouseNameHint": string|null, "warehouseLocation": string|null,
    "materialName": string|null, "rawPerUnit": number|null, "issueQuantity": number|null, "pricePerUnit": number|null, "wageAmount": number|null, "rawReturnedQuantity": number|null, "shipAll": boolean|null,
    "ledgerGroupId": string|null, "reason": string|null,
    "reportType": "business_trends"|"worker_management"|"salary_payments"|"complete_analytics"|"revenue_trends"|"profit_analysis"|"worker_performance"|null,
    "navigateTo": string|null, "settingsPatch": object|null,
    "amount": number|null, "date": string|null, "accountHint": string|null, "expenseCategory": "transportation"|"misc"|"other"|null, "notes": string|null
  }],
  "missingFields": string[],
  "clarificationQuestion": string|null,
  "rationale": string,
  "requiresOwnerApproval": true
}
STRICT NON-ASSUMPTION RULES:
1. NEVER invent, guess, or assume missing parameters (such as billType kacha vs pakka when creating a bill without specifying, product quantities/rates, inventoryType finished/semi_finished/raw when adding a new item, target bill number/worker name/inventory item, or deletion confirmation details).
2. Whenever ANY required information is missing or unclear, list those exact field names in "missingFields" AND write a clear, polite question in "clarificationQuestion" asking the user for the exact missing details.
3. For multi-event transfers (e.g. client payment transferred to worker), output TWO linked operations (RECORD_CUSTOMER_RECEIPT and RECORD_WORKER_PAYMENT).
4. When follow-up clarifications are supplied in the payload, combine originalRequest + all prior answers to produce complete operations and clear missingFields/clarificationQuestion once all info is present.`;

const EXPLICIT_NOTE_COMMAND_REGEX = /^\s*(?:\/note\s+|#note\s+|note:\s+)/i;

export class AiIntelligenceService {
  static isExplicitOwnerNoteCommand(text: string): boolean {
    return EXPLICIT_NOTE_COMMAND_REGEX.test(text);
  }

  static stripNoteCommandPrefix(text: string): string {
    return text.replace(EXPLICIT_NOTE_COMMAND_REGEX, '').trim();
  }

  static async classifyMessage(text: string): Promise<LlmMessageClassification> {
    return LlmClient.runStructured({
      task: 'classify',
      systemPrompt: CLASSIFY_SYSTEM_PROMPT,
      untrustedInput: text,
      schema: LlmMessageClassificationSchema,
    });
  }

  static async extractOrder(params: {
    text: string;
    senderPhone: string;
    contactName?: string | null;
    timestampIso: string;
  }): Promise<LlmOrderExtraction> {
    const payload = JSON.stringify({
      senderPhone: params.senderPhone,
      contactName: params.contactName ?? null,
      messageTimestamp: params.timestampIso,
      messageText: params.text,
    });
    return LlmClient.runStructured({
      task: 'extract_order',
      systemPrompt: EXTRACT_ORDER_SYSTEM_PROMPT,
      untrustedInput: payload,
      schema: LlmOrderExtractionSchema,
    });
  }

  static async interpretNotebook(
    text: string,
    timeZone = 'UTC',
    conversationHistory?: { role: 'user' | 'assistant'; text: string }[]
  ): Promise<LlmNotebookInterpretation> {
    const payload = JSON.stringify({
      businessTimeZone: timeZone,
      currentDateIso: new Date().toISOString(),
      noteText: text,
      ...(conversationHistory?.length ? { conversationHistory } : {}),
    });
    return LlmClient.runStructured({
      task: 'interpret_note',
      systemPrompt: INTERPRET_NOTE_SYSTEM_PROMPT,
      untrustedInput: payload,
      schema: LlmNotebookInterpretationSchema,
    });
  }

  static async processWhatsAppMessage(
    scope: TenantScope,
    message: WhatsAppMessageDoc,
    _connectionDisplayNumber: string
  ): Promise<void> {
    const messageId = message._id.toString();
    const rawText = (message.text || '').trim();
    const company = await AuthRepository.findCompany({ company_id: scope.companyId });

    // Feature flag check (allow processing if explicitly enabled OR inside integration test suites without workspace override unless explicitly disabled)
    if (company?.workspace_settings?.ai_order_intelligence_enabled === false) {
      await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
        processing_status: 'processed',
      });
      return;
    }

    const senderNorm = normalizePhoneNumber(message.from_phone);
    const adminUser =
      message.direction === 'inbound'
        ? await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scope, senderNorm, company)
        : null;
    const isVerifiedOwnerSender =
      message.direction === 'owner_echo' || Boolean(adminUser);

    let activeCreds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string } | null = null;
    try {
      activeCreds = await WhatsAppFoundationService.getActiveMetaCredentials(scope);
    } catch {
      // SILENT-FALLBACK-REASON: Inbound processing continues even if outbound send credentials are inactive
    }

    // 1. Handle Owner Business App Echoes safely (§7.4): never treat ordinary echoes as notebook commands
    if (message.direction === 'owner_echo' && !this.isExplicitOwnerNoteCommand(rawText)) {
      await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
        processing_status: 'processed',
      });
      return;
    }

    // 2. Deliberate owner-authenticated WhatsApp /note command (§9.1)
    if (isVerifiedOwnerSender && this.isExplicitOwnerNoteCommand(rawText)) {
      const stripped = this.stripNoteCommandPrefix(rawText);
      if (whatsAppNoteHandler && stripped) {
        const res = await whatsAppNoteHandler(scope, {
          originalText: rawText,
          sourceMessageId: messageId,
          conversationId: message.conversation_id ?? null,
          actorPhone: senderNorm,
        });
        await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
          processing_status: 'processed',
          linked_note_id: res.noteId,
          linked_proposal_id: res.proposalId,
          ai_classification: {
            intent: 'NOTE_COMMAND',
            confidence: 1,
            reason: 'Explicit owner WhatsApp notebook command',
            classified_at: new Date(),
          },
        });
        if (message.conversation_id) {
          await WhatsAppInboxRepository.updateConversationIntelligence(scope, message.conversation_id, {
            lastIntent: 'NOTE_COMMAND',
            lastProcessingStatus: 'processed',
          });
        }
        return;
      }
    }

    // 3. Conversational Admin WhatsApp Assistant (text, voice notes, images, PDFs)
    if (adminUser && message.direction === 'inbound') {
      await WhatsAppAdminAssistantService.handleInboundAdminMessage({
        scope,
        message,
        admin: adminUser,
        company,
        creds: activeCreds,
      });
      return;
    }

    if (!rawText && !message.media_ref?.storage_key) {
      await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
        processing_status: 'processed',
      });
      return;
    }

    try {
      const classification = await this.classifyMessage(rawText);
      // Never allow non-owner customer messages to execute NOTE_COMMAND
      const effectiveIntent =
        classification.intent === 'NOTE_COMMAND' && !isVerifiedOwnerSender
          ? 'UNKNOWN'
          : classification.intent;

      await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
        ai_classification: {
          intent: effectiveIntent,
          confidence: classification.confidence,
          reason: classification.reason,
          classified_at: new Date(),
        },
        processing_status: 'processed',
        failure_reason: null,
      });

      if (message.conversation_id) {
        await WhatsAppInboxRepository.updateConversationIntelligence(scope, message.conversation_id, {
          lastIntent: effectiveIntent,
          lastProcessingStatus: 'processed',
        });
      }

      if (effectiveIntent === 'ORDER_INTENT') {
        await this.createOrderProposalFromMessage(scope, message, rawText, classification.confidence);
      } else if (effectiveIntent === 'PAYMENT_NOTIFICATION') {
        const cust = await EntityResolverService.resolveCustomer(
          scope,
          message.from_phone,
          message.contact_name,
          classification.suggestedBillNumber
        );
        const amountMatch = /\b(\d[\d,]*\.?\d{0,2})\b/.exec(rawText);
        const parsedAmount = amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : 0;
        if (parsedAmount > 0) {
          const proposal = await ApprovalsService.createProposal(scope, {
            sourceType: 'whatsapp_message',
            sourceId: messageId,
            conversationId: message.conversation_id ?? null,
            sourceChannel: 'whatsapp',
            actorLabel: message.contact_name || message.from_phone,
            originalText: rawText,
            intent: 'PAYMENT_NOTIFICATION',
            confidence: classification.confidence,
            extraMissingFields: cust.openBills.length === 1 ? [] : ['bill_id'],
            clarificationQuestion:
              cust.openBills.length === 1
                ? null
                : 'Select the customer invoice or classify as Customer Advance before approving.',
            rationale: classification.reason,
            warnings: cust.warnings,
            operations: [
              {
                action_id: crypto.randomUUID(),
                action_code: 'RECORD_CUSTOMER_RECEIPT',
                classification: cust.openBills.length === 1 ? 'INVOICE_RECEIPT' : 'CUSTOMER_ADVANCE',
                bill_id: cust.openBills.length === 1 ? cust.openBills[0].billId : null,
                bill_number: cust.openBills.length === 1 ? cust.openBills[0].invoiceNumber : null,
                buyer_name: cust.customerName || message.contact_name || '',
                buyer_phone: message.from_phone,
                amount: parsedAmount,
                notes: `Customer payment notification: ${rawText}`,
              },
            ],
          });
          await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
            linked_proposal_id: proposal.id,
          });
        }
      }

      await WhatsAppCustomerAgentService.handleCustomerReply({
        scope,
        message,
        intent: effectiveIntent,
        suggestedBillNumber: classification.suggestedBillNumber,
        company,
        creds: activeCreds,
        autoReplyEnabled: company?.workspace_settings?.whatsapp_auto_reply_enabled !== false,
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err, companyId: scope.companyId, messageId }, 'AI message processing failed; retained for retry');
      await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
        processing_status: 'failed',
        failure_reason: errMsg,
      });
      if (message.conversation_id) {
        await WhatsAppInboxRepository.updateConversationIntelligence(scope, message.conversation_id, {
          lastProcessingStatus: 'failed',
        });
      }
    }
  }

  private static async createOrderProposalFromMessage(
    scope: TenantScope,
    message: WhatsAppMessageDoc,
    rawText: string,
    classificationConfidence: number
  ): Promise<void> {
    const extraction = await this.extractOrder({
      text: rawText,
      senderPhone: message.from_phone,
      contactName: message.contact_name,
      timestampIso: message.timestamp.toISOString(),
    });

    if (extraction.intent === 'UNKNOWN' || extraction.items.length === 0) {
      return;
    }

    const cust = await EntityResolverService.resolveCustomer(
      scope,
      extraction.customerPhone || message.from_phone,
      extraction.customerNameHint || message.contact_name
    );

    const warnings = [...cust.warnings];
    const extraMissing = new Set<string>(extraction.missingFields);
    const resolvedProducts = [];

    for (const item of extraction.items) {
      const prod = await EntityResolverService.resolveProduct(scope, item.productText);
      if (!prod.matched) {
        extraMissing.add('product');
        warnings.push(
          prod.ambiguous
            ? `Multiple catalog items matched "${item.productText}"; owner selection required.`
            : `Product "${item.productText}" was not found in inventory catalog.`
        );
      }
      const effectiveRate = item.rate ?? prod.sellingPrice ?? 0;
      if (effectiveRate <= 0) {
        extraMissing.add('rate');
      }
      resolvedProducts.push({
        name: prod.name || item.productText,
        inventory_item_id: prod.inventoryItemId,
        quantity: item.quantity,
        unit: prod.unit || item.unit || 'pcs',
        size: item.size ?? null,
        rate: effectiveRate,
      });
    }

    let supersedeIds: string[] = [];
    if (message.conversation_id) {
      const openDrafts = await ApprovalsRepository.findOpenOrderDraftsByConversation(
        scope,
        message.conversation_id
      );
      if (extraction.intent === 'AMEND_ORDER_DRAFT' && openDrafts.length === 1) {
        supersedeIds = [openDrafts[0]._id.toString()];
      } else if (extraction.intent === 'AMEND_ORDER_DRAFT' && openDrafts.length > 1) {
        extraMissing.add('draft_link');
        warnings.push('Multiple open order drafts exist in this chat; confirm which draft to update.');
      }
    }

    const op: ProposalOperationItem = {
      action_id: crypto.randomUUID(),
      action_code: 'CREATE_ORDER_DRAFT',
      classification: 'INFO_NOTE',
      bill_type: 'kacha',
      buyer_name: cust.customerName || extraction.customerNameHint || message.contact_name || '',
      buyer_phone: cust.customerPhone || message.from_phone,
      products: resolvedProducts,
      date: extraction.requestedDeliveryDate ?? undefined,
      notes: `WhatsApp order enquiry (${message.from_phone}): ${rawText}`,
    };

    const proposal = await ApprovalsService.createProposal(scope, {
      sourceType: 'whatsapp_message',
      sourceId: message._id.toString(),
      conversationId: message.conversation_id ?? null,
      sourceChannel: 'whatsapp',
      actorLabel: message.contact_name || message.from_phone,
      originalText: rawText,
      intent: 'ORDER_INTENT',
      confidence: Math.min(classificationConfidence, extraction.confidence),
      extraMissingFields: Array.from(extraMissing),
      clarificationQuestion: extraction.clarificationQuestion ?? null,
      rationale: extraction.rationale || 'Extracted draft customer order from WhatsApp message.',
      warnings,
      operations: [op],
      supersedeProposalIds: supersedeIds,
    });

    await WhatsAppInboxRepository.updateMessageFields(scope, message._id.toString(), {
      linked_proposal_id: proposal.id,
    });
  }
}

export function wireAiIntelligenceHooks(): void {
  registerWhatsAppPostIngestHook(async (scope, message, connectionDisplayNumber) => {
    await AiIntelligenceService.processWhatsAppMessage(scope, message, connectionDisplayNumber);
  });
}

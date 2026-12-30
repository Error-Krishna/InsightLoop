import crypto from 'node:crypto';
import {
  normalizePhoneNumber,
  roundPy,
  type WhatsAppAdminPermissions,
  type WhatsAppAdminRole,
} from '@insightloop/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { WhatsAppAdminSessionContext } from '../../db/schema/comms.js';
import type { TenantScope } from '../../types/tenant.js';
import { logger } from '../../utils/logger.js';
import { getZonedDateParts } from '../../utils/timezone.js';
import { EntityResolverService } from '../ai-intelligence/entityResolver.service.js';
import { LlmClient } from '../ai-intelligence/llm.client.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import type { CompanyDoc } from '../auth/auth.repository.js';
import { BillsRepository, type BillDoc } from '../bills/bills.repository.js';
import { BillsService } from '../bills/bills.service.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { WhatsAppInboxRepository } from './inbox.repository.js';
import { getDefaultPermissionsForRole } from './management.service.js';
import { WhatsAppMediaProcessorService, type ProcessedMediaResult } from './mediaProcessor.service.js';
import { MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppReceiptPdfService } from './receiptPdf.service.js';
import { WhatsAppRepository, type WhatsAppMessageDoc } from './whatsapp.repository.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';
import { WhatsAppSuiteRepository } from './whatsappSuite.repository.js';

export interface AuthorizedWhatsAppAdmin {
  normalizedPhone: string;
  displayName: string;
  email: string;
  role: WhatsAppAdminRole;
  permissions: WhatsAppAdminPermissions;
}

const AdminPlanSchema = z.object({
  intent: z.enum([
    'CONFIRM_PENDING',
    'CANCEL_PENDING',
    'SALES_SUMMARY',
    'TOP_CUSTOMERS',
    'PRODUCT_SALES',
    'PENDING_PAYMENTS',
    'BUSINESS_SUMMARY',
    'CUSTOMER_LOOKUP',
    'INVENTORY_CHECK',
    'LOW_STOCK',
    'STOCK_MOVEMENTS',
    'PENDING_ORDERS',
    'ORDER_STATUS',
    'GET_INVOICE_PDF',
    'PREPARE_PAYMENT_REMINDER',
    'PREPARE_SEND_INVOICE',
    'PREPARE_RECORD_PAYMENT',
    'PREPARE_CREATE_BILL',
    'PREPARE_CREATE_SHIPMENT',
    'PREPARE_CREATE_CUSTOMER_CONTACT',
    'CLARIFY',
    'UNSUPPORTED',
    'HELP',
  ]),
  period: z.enum(['today', 'yesterday', 'week', 'month', 'compare_months', 'all']).optional().default('today'),
  customerHint: z.string().nullable().optional(),
  phoneHint: z.string().nullable().optional(),
  billNumberHint: z.string().nullable().optional(),
  productHint: z.string().nullable().optional(),
  inventoryType: z.enum(['finished', 'raw', 'semi_finished', 'all']).nullable().optional(),
  billType: z.enum(['kacha', 'pakka']).nullable().optional(),
  amount: z.number().nullable().optional(),
  items: z
    .array(
      z.object({
        name: z.string(),
        quantity: z.number(),
        unit: z.string().optional().default('pcs'),
        rate: z.number().nullable().optional(),
      })
    )
    .optional(),
  clarificationQuestion: z.string().nullable().optional(),
  unsupportedReason: z.string().nullable().optional(),
});

type AdminPlan = z.infer<typeof AdminPlanSchema>;

export type AdminPlannerTestExecutor = (params: {
  text: string;
  context: WhatsAppAdminSessionContext;
  media?: ProcessedMediaResult | null;
}) => Promise<AdminPlan>;

let customAdminPlanner: AdminPlannerTestExecutor | null = null;

export function setAdminPlannerExecutorForTests(executor: AdminPlannerTestExecutor | null): void {
  customAdminPlanner = executor;
}

const ADMIN_PLANNER_SYSTEM_PROMPT = `You are InsightLoop's Business Admin Assistant for WhatsApp. You understand English, Hindi, and Hinglish.
Given the admin's message, recent conversation context, and any extracted media/voice text, choose strictly ONE intent and return strictly JSON matching:
{
  "intent": one of [CONFIRM_PENDING, CANCEL_PENDING, SALES_SUMMARY, TOP_CUSTOMERS, PRODUCT_SALES, PENDING_PAYMENTS, BUSINESS_SUMMARY, CUSTOMER_LOOKUP, INVENTORY_CHECK, LOW_STOCK, STOCK_MOVEMENTS, PENDING_ORDERS, ORDER_STATUS, GET_INVOICE_PDF, PREPARE_PAYMENT_REMINDER, PREPARE_SEND_INVOICE, PREPARE_RECORD_PAYMENT, PREPARE_CREATE_BILL, PREPARE_CREATE_SHIPMENT, PREPARE_CREATE_CUSTOMER_CONTACT, CLARIFY, UNSUPPORTED, HELP],
  "period": "today"|"yesterday"|"week"|"month"|"compare_months"|"all",
  "customerHint": string|null,
  "phoneHint": string|null,
  "billNumberHint": string|null,
  "productHint": string|null,
  "inventoryType": "finished"|"raw"|"semi_finished"|"all"|null,
  "billType": "kacha"|"pakka"|null,
  "amount": number|null,
  "items": [{"name": string, "quantity": number, "unit": string, "rate": number|null}],
  "clarificationQuestion": string|null,
  "unsupportedReason": string|null
}
Rules:
- Use recent context (e.g. last_customer_name, last_bill_number, last_topic, pending_confirmation) to resolve follow-ups like "which customers contributed the most?" or "send reminder to them" or "yes".
- Never invent amounts, invoice numbers, or customer names.
- If a bill creation or payment request is missing critical details, return CLARIFY with a helpful clarificationQuestion.
- If the request is outside InsightLoop's capabilities (e.g. GST portal e-filing, automated bank feeds, full vendor accounts payable), return UNSUPPORTED.`;

const formatInr = (n: number): string =>
  `₹${roundPy(n, 2).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function getBillPaidAmount(bill: BillDoc): number {
  return roundPy(
    (bill.payments ?? []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
    2
  );
}

function getBillBalanceDue(bill: BillDoc): number {
  const total = Number(bill.grand_total) || 0;
  return roundPy(Math.max(total - getBillPaidAmount(bill), 0), 2);
}

function isSameZonedDay(a: Date, b: Date, tz: string): boolean {
  const pa = getZonedDateParts(a, tz);
  const pb = getZonedDateParts(b, tz);
  return pa.year === pb.year && pa.month === pb.month && pa.day === pb.day;
}

function filterBillsByPeriod(
  bills: BillDoc[],
  period: AdminPlan['period'],
  tz: string,
  now = new Date()
): BillDoc[] {
  if (period === 'all') return bills;
  if (period === 'today') {
    return bills.filter((b) => b.created_at && isSameZonedDay(new Date(b.created_at), now, tz));
  }
  if (period === 'yesterday') {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return bills.filter((b) => b.created_at && isSameZonedDay(new Date(b.created_at), yest, tz));
  }
  if (period === 'week') {
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return bills.filter((b) => b.created_at && new Date(b.created_at) >= weekAgo);
  }
  const nowParts = getZonedDateParts(now, tz);
  if (period === 'month') {
    return bills.filter((b) => {
      if (!b.created_at) return false;
      const p = getZonedDateParts(new Date(b.created_at), tz);
      return p.year === nowParts.year && p.month === nowParts.month;
    });
  }
  return bills;
}

function parseDeterministicAdminPlan(text: string, context: WhatsAppAdminSessionContext): AdminPlan {
  const raw = text.trim();
  const lower = raw.toLowerCase();

  if (context.pending_confirmation) {
    if (/^(yes|y|haan|ha|han|ji|ok|okay|confirm|send|bhejo|kar do|kardo|approve|approved|confirm_action)\b/i.test(lower)) {
      return { intent: 'CONFIRM_PENDING', period: 'today' };
    }
    if (/^(no|n|nahi|na|cancel|mat|stop|ruko|reject|cancel_action)\b/i.test(lower)) {
      return { intent: 'CANCEL_PENDING', period: 'today' };
    }
  }

  const invMatch = /\b(INV[-/]\d{4}[-/]\d+)\b/i.exec(raw);
  const billNumberHint = invMatch ? invMatch[1].toUpperCase() : null;
  const phoneMatch = /(?:^|\s|\+)(?:91)?([6-9]\d{9})\b/.exec(raw);
  const phoneHint = phoneMatch ? phoneMatch[1] : null;
  const amountMatch = /\b\d+\.\d{1,2}\b|\b\d+\b/.exec(raw.replace(/,/g, ''));
  const parsedAmount = amountMatch ? Number(amountMatch[0]) : null;

  let period: AdminPlan['period'] = 'today';
  if (/\b(yesterday|kal)\b/i.test(lower)) period = 'yesterday';
  else if (/\b(week|hafta|weekly|7 days)\b/i.test(lower)) period = 'week';
  else if (/\b(compare|comparison|pichhle mahine|last month vs)\b/i.test(lower)) period = 'compare_months';
  else if (/\b(month|mahina|monthly|this month)\b/i.test(lower)) period = 'month';
  else if (/\b(all time|overall|total ever)\b/i.test(lower)) period = 'all';

  if (/\b(which customers?|top customers?|customer.?wise|kisne|contributed the most|biggest buyers?)\b/i.test(lower)) {
    return { intent: 'TOP_CUSTOMERS', period: context.last_report_type === 'sales' ? (period === 'today' ? 'today' : period) : period };
  }
  if (/\b(product.?wise|top products?|which products?|kaun sa product)\b/i.test(lower)) {
    return { intent: 'PRODUCT_SALES', period };
  }
  if (/\b(pending payment|pending payments|baaki|baki|udhar|outstanding|receivable|due payments?)\b/i.test(lower)) {
    return { intent: 'PENDING_PAYMENTS', period: 'all' };
  }
  if (/\b(sales|becha|bikri|revenue|aaj ki|kitni hui|turnover)\b/i.test(lower)) {
    return { intent: 'SALES_SUMMARY', period };
  }
  if (/\b(business summary|overview|profit|dashboard|overall performance)\b/i.test(lower)) {
    return { intent: 'BUSINESS_SUMMARY', period };
  }
  if (/\b(low stock|kam stock|reorder|out of stock|khatam)\b/i.test(lower)) {
    return { intent: 'LOW_STOCK', period: 'all' };
  }
  if (/\b(stock movement|movements|history of stock)\b/i.test(lower)) {
    return { intent: 'STOCK_MOVEMENTS', period: 'all' };
  }
  if (/\b(inventory|stock|maal|godown|warehouse|available qty|kitna stock)\b/i.test(lower)) {
    const productHint = raw
      .replace(/\b(?:check|show|search|find|what|is|the|kitna|available|inventory|stock|finished|raw|for|of)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      intent: 'INVENTORY_CHECK',
      period: 'all',
      productHint: productHint && productHint.length < 60 && !/^(inventory|stock)$/i.test(productHint) ? productHint : null,
      inventoryType: /\braw\b/i.test(lower) ? 'raw' : /\bfinished\b/i.test(lower) ? 'finished' : 'all',
    };
  }
  if (/\b(pending orders?|open orders?|kaun se order)\b/i.test(lower)) {
    return { intent: 'PENDING_ORDERS', period: 'all' };
  }
  if (/\b(order status|order progress|dispatch|shipment|shipped)\b/i.test(lower)) {
    const afterTo = /(?:for|of)\s+([a-zA-Z0-9\s.&'-]{2,40})$/i.exec(raw)?.[1]?.trim() ?? null;
    return {
      intent: 'ORDER_STATUS',
      period: 'all',
      billNumberHint,
      customerHint: afterTo || context.last_customer_name || null,
    };
  }
  if (/\b(send|share|bhejo).*(?:reminder|yaad)\b|\b(?:reminder|yaad).*(?:to|ko|bhejo|send)\b|\b(?:to|ko)\s+(?:reminder|yaad)\b/i.test(lower)) {
    const koPrefix = /^([a-zA-Z0-9\s.&'-]{2,50})\s+ko\s+(?:reminder|yaad)\b/i.exec(raw);
    const targetMatch = koPrefix || /(?:to|for|ko)\s+([a-zA-Z0-9\s.&'-]{2,50})$/i.exec(raw);
    return {
      intent: 'PREPARE_PAYMENT_REMINDER',
      period: 'all',
      customerHint: targetMatch?.[1]?.trim() || context.last_customer_name || null,
      phoneHint,
      billNumberHint,
    };
  }
  if (/\b(send|share|bhejo).*(?:invoice|bill)\b/i.test(lower) && /\b(to customer|ko|customer)\b/i.test(lower)) {
    const targetMatch = /(?:to|for|ko)\s+([a-zA-Z0-9\s.&'-]{2,50})/i.exec(raw);
    return {
      intent: 'PREPARE_SEND_INVOICE',
      period: 'all',
      billNumberHint: billNumberHint || context.last_bill_number || null,
      customerHint: targetMatch?.[1]?.replace(/\bcustomer\b/i, '').trim() || context.last_customer_name || null,
      phoneHint,
    };
  }
  if (/\b(pdf|download|get|show|send me).*(?:invoice|bill)\b|\b(?:invoice|bill)\s+(INV[-/]\d{4}[-/]\d+)\b/i.test(lower)) {
    const forMatch = /(?:for|of)\s+([a-zA-Z0-9\s.&'-]{2,50})$/i.exec(raw);
    return {
      intent: 'GET_INVOICE_PDF',
      period: 'all',
      billNumberHint: billNumberHint || context.last_bill_number || null,
      customerHint: forMatch?.[1]?.trim() || context.last_customer_name || null,
    };
  }
  if (/\b(record|add|received|mila|jama).*(?:payment|paisa|rupay|₹)\b|\b(?:payment received)\b/i.test(lower)) {
    const fromMatch = /(?:from|se|by)\s+([a-zA-Z0-9\s.&'-]{2,50})$/i.exec(raw);
    return {
      intent: 'PREPARE_RECORD_PAYMENT',
      period: 'all',
      customerHint: fromMatch?.[1]?.trim() || context.last_customer_name || null,
      phoneHint,
      billNumberHint,
      amount: parsedAmount,
    };
  }
  if (/\b(customer|ledger|khata|buyer|party|purchase history|payment history)\b/i.test(lower)) {
    const targetMatch = /(?:of|for|about|search|find|lookup|ka|ki)\s+([a-zA-Z0-9\s.&'-]{2,50})$/i.exec(raw);
    return {
      intent: 'CUSTOMER_LOOKUP',
      period: 'all',
      customerHint: targetMatch?.[1]?.trim() || context.last_customer_name || null,
      phoneHint,
    };
  }
  if (/\b(gst filing|e-way bill|eway bill|tally sync|bank statement sync)\b/i.test(lower)) {
    return {
      intent: 'UNSUPPORTED',
      period: 'all',
      unsupportedReason: 'Direct GST portal e-filing / e-Way bill / bank feed sync is not part of InsightLoop.',
    };
  }

  return { intent: 'HELP', period: 'today' };
}

export class WhatsAppAdminAssistantService {
  static async resolveAuthorizedAdmin(
    scope: TenantScope,
    rawPhone: string,
    company?: CompanyDoc | null
  ): Promise<AuthorizedWhatsAppAdmin | null> {
    const normalizedPhone = normalizePhoneNumber(rawPhone);
    if (!normalizedPhone) return null;

    const record = await WhatsAppSuiteRepository.findActiveAdminByPhone(scope, normalizedPhone);
    if (record) {
      if (record.email) {
        const { RbacRepository } = await import('../rbac/rbac.repository.js');
        const linkedUser = await RbacRepository.findUserByIdentifier(record.email);
        if (linkedUser?.is_active === false) {
          return null;
        }
      }
      return {
        normalizedPhone,
        displayName: record.display_name,
        email: record.email || `whatsapp:${normalizedPhone}`,
        role: record.role,
        permissions: record.permissions,
      };
    }

    const companyPhone = company?.phone ? normalizePhoneNumber(company.phone) : '';
    if (companyPhone && companyPhone === normalizedPhone) {
      return {
        normalizedPhone,
        displayName: company?.name || 'Owner',
        email: company?.email || `owner:${normalizedPhone}`,
        role: 'owner',
        permissions: getDefaultPermissionsForRole('owner'),
      };
    }

    return null;
  }

  static async handleInboundAdminMessage(params: {
    scope: TenantScope;
    message: WhatsAppMessageDoc;
    admin: AuthorizedWhatsAppAdmin;
    company?: CompanyDoc | null;
    creds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string } | null;
  }): Promise<{ handled: boolean; replyText: string | null }> {
    const { scope, message, admin, company, creds } = params;
    const messageId = message._id.toString();
    const convId = message.conversation_id ?? null;

    await WhatsAppSuiteRepository.touchAdminActivity(scope, admin.normalizedPhone).catch(() => {
      // SILENT-FALLBACK-REASON: Admin activity timestamp is non-critical telemetry
    });

    const conv = convId ? await WhatsAppInboxRepository.findConversationById(scope, convId) : null;
    const context: WhatsAppAdminSessionContext = conv?.admin_session_context ?? { recent_turns: [] };

    // 1. Process voice notes / images / PDFs / documents if attached
    const freshMsg =
      message.media_ref?.provider_media_id && !message.media_ref.storage_key
        ? await WhatsAppInboxRepository.findMessageById(scope, messageId)
        : null;
    const effectiveMediaRef = freshMsg?.media_ref ?? message.media_ref;

    let mediaResult: ProcessedMediaResult | null = null;
    if (effectiveMediaRef?.storage_key) {
      const { StorageService } = await import('../storage/storage.service.js');
      const buf = await StorageService.read(effectiveMediaRef.storage_key);
      if (buf) {
        mediaResult = await WhatsAppMediaProcessorService.processMedia({
          buffer: buf,
          mimeType: effectiveMediaRef.mime_type || 'application/octet-stream',
          filename: effectiveMediaRef.filename,
          caption: message.text,
        });
        await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
          media_ref: {
            ...effectiveMediaRef,
            transcript: mediaResult.transcript,
            extracted_summary: mediaResult.summary,
          },
        });
      }
    }

    const effectiveText = [
      message.text?.trim(),
      mediaResult?.transcript ? `Voice transcript: ${mediaResult.transcript}` : '',
      mediaResult?.extractedText && mediaResult.kind !== 'audio'
        ? `Document content (${mediaResult.kind}): ${mediaResult.extractedText.slice(0, 800)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n')
      .trim();

    if (!effectiveText && mediaResult) {
      const ack = `Received your ${mediaResult.kind}: ${mediaResult.summary}\nTell me what you would like to do with it (e.g. "create a bill" or "record this payment").`;
      await this.dispatchReply(scope, convId, admin, creds, ack);
      return { handled: true, replyText: ack };
    }

    if (!effectiveText) {
      const help = 'Please send a text command, voice note, invoice PDF, or document photo so I can help.';
      await this.dispatchReply(scope, convId, admin, creds, help);
      return { handled: true, replyText: help };
    }

    // 2. Plan the intent (LLM when configured/mocked, deterministic Hinglish/English fallback otherwise)
    let plan: AdminPlan;
    if (customAdminPlanner) {
      plan = await customAdminPlanner({ text: effectiveText, context, media: mediaResult });
    } else if (env.AI_PROVIDER !== 'none' && env.AI_API_KEY?.trim()) {
      try {
        const llmInput = JSON.stringify({
          companyName: company?.name || 'Business',
          adminRole: admin.role,
          sessionContext: context,
          messageText: effectiveText,
          mediaSummary: mediaResult?.summary ?? null,
          mediaStructured: mediaResult?.structured ?? null,
        });
        plan = await LlmClient.runStructured({
          task: 'interpret_note',
          systemPrompt: ADMIN_PLANNER_SYSTEM_PROMPT,
          untrustedInput: llmInput,
          schema: AdminPlanSchema,
        });
      } catch (err: unknown) {
        logger.warn({ err, companyId: scope.companyId }, 'LLM admin planner failed; falling back to deterministic parser');
        plan = parseDeterministicAdminPlan(effectiveText, context);
      }
    } else {
      plan = parseDeterministicAdminPlan(effectiveText, context);
    }

    // 3. Execute plan with RBAC + real ERP data + confirmation gates
    const result = await this.executePlan({
      scope,
      admin,
      company,
      plan,
      rawText: effectiveText,
      mediaResult,
      context,
      creds,
      sourceMessageId: messageId,
      conversationId: convId,
    });

    // 4. Persist updated conversation context + audit log
    const nextTurns = [
      ...(context.recent_turns ?? []).slice(-6),
      { role: 'user' as const, text: effectiveText.slice(0, 300), timestamp: new Date().toISOString() },
      { role: 'assistant' as const, text: result.replyText.slice(0, 300), timestamp: new Date().toISOString() },
    ];
    const nextContext: WhatsAppAdminSessionContext = {
      ...result.nextContext,
      recent_turns: nextTurns,
    };

    if (convId) {
      await WhatsAppInboxRepository.updateAdminSessionContext(scope, convId, nextContext);
      await WhatsAppInboxRepository.updateConversationIntelligence(scope, convId, {
        lastIntent: 'NOTE_COMMAND',
        lastProcessingStatus: 'processed',
      });
    }

    await WhatsAppInboxRepository.updateMessageFields(scope, messageId, {
      processing_status: 'processed',
      ai_classification: {
        intent: 'NOTE_COMMAND',
        confidence: 0.95,
        reason: `Admin assistant (${admin.role}): ${plan.intent}`,
        classified_at: new Date(),
      },
    });

    await WhatsAppSuiteRepository.insertAssistantLog(scope, {
      conversation_id: convId,
      actor_phone: admin.normalizedPhone,
      actor_name: admin.displayName,
      actor_role: admin.role,
      message_type: message.type,
      input_text: effectiveText.slice(0, 1000),
      intent: plan.intent,
      action_taken: result.actionTaken,
      status: result.status,
      details: result.details ?? null,
    });

    if (!result.skipTextDispatch) {
      await this.dispatchReply(scope, convId, admin, creds, result.replyText, result.buttons);
    }
    return { handled: true, replyText: result.replyText };
  }

  private static async dispatchReply(
    scope: TenantScope,
    conversationId: string | null,
    admin: AuthorizedWhatsAppAdmin,
    creds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string } | null,
    replyText: string,
    buttons?: { id: string; title: string }[]
  ): Promise<void> {
    if (!creds) {
      logger.info({ companyId: scope.companyId, adminPhone: admin.normalizedPhone }, 'Admin assistant reply prepared (no active Meta send creds)');
      return;
    }

    const now = new Date();
    try {
      const sendRes =
        buttons && buttons.length > 0
          ? await MetaWhatsAppAdapter.sendInteractiveButtons(creds, admin.normalizedPhone, replyText, buttons)
          : await MetaWhatsAppAdapter.sendText(creds, admin.normalizedPhone, replyText);

      await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: sendRes.providerMessageId,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: admin.normalizedPhone,
        contact_name: admin.displayName,
        type: 'text',
        text: replyText,
        bill_id: null,
        correlation_id: crypto.randomUUID(),
        provider_status: 'sent',
        processing_status: 'processed',
        failure_reason: null,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });
    } catch (err: unknown) {
      logger.warn({ err, companyId: scope.companyId }, 'Failed to send WhatsApp admin assistant reply');
      await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: null,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: admin.normalizedPhone,
        contact_name: admin.displayName,
        type: 'text',
        text: replyText,
        bill_id: null,
        correlation_id: crypto.randomUUID(),
        provider_status: 'failed',
        processing_status: 'failed',
        failure_reason: err instanceof Error ? err.message : String(err),
        timestamp: now,
        created_at: now,
        updated_at: now,
      });
    }
  }

  private static async executePlan(params: {
    scope: TenantScope;
    admin: AuthorizedWhatsAppAdmin;
    company?: CompanyDoc | null;
    plan: AdminPlan;
    rawText: string;
    mediaResult: ProcessedMediaResult | null;
    context: WhatsAppAdminSessionContext;
    creds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string } | null;
    sourceMessageId: string;
    conversationId: string | null;
  }): Promise<{
    replyText: string;
    nextContext: WhatsAppAdminSessionContext;
    actionTaken: string;
    status: string;
    details?: Record<string, unknown>;
    buttons?: { id: string; title: string }[];
    skipTextDispatch?: boolean;
  }> {
    const { scope, admin, company, plan, context, creds, mediaResult, sourceMessageId, conversationId } = params;
    const tz = env.APP_TIME_ZONE || 'Asia/Kolkata';
    const nextContext: WhatsAppAdminSessionContext = { ...context };

    // Handle Pending Confirmation
    if (plan.intent === 'CANCEL_PENDING' && context.pending_confirmation) {
      nextContext.pending_confirmation = null;
      return {
        replyText: 'Cancelled. No action was executed.',
        nextContext,
        actionTaken: 'cancelled_pending_action',
        status: 'cancelled',
      };
    }

    if (plan.intent === 'CONFIRM_PENDING' && context.pending_confirmation) {
      const pending = context.pending_confirmation;
      nextContext.pending_confirmation = null;

      if (pending.action_type === 'SEND_PAYMENT_REMINDER') {
        if (!admin.permissions.can_send_invoices && !admin.permissions.can_manage_customers) {
          return {
            replyText: `Permission denied for role "${admin.role}". You are not authorized to send customer reminders.`,
            nextContext,
            actionTaken: 'permission_denied',
            status: 'denied',
          };
        }
        const billId = String(pending.payload.billId || '');
        const phone = String(pending.payload.phone || '');
        const messageText = String(pending.payload.messageText || '');
        if (!creds) {
          return {
            replyText: 'Cannot send WhatsApp reminder: WhatsApp connection credentials are not active.',
            nextContext,
            actionTaken: 'send_reminder_failed',
            status: 'failed',
          };
        }
        try {
          const { conversationId: custConvId } = await WhatsAppFoundationService.ensureContactAndConversation(scope, {
            phone,
            displayName: String(pending.payload.buyerName || ''),
            preview: messageText,
            direction: 'outbound',
            timestamp: new Date(),
            hasCustomerMatch: true,
          });
          const sendRes = await MetaWhatsAppAdapter.sendText(creds, phone, messageText);
          await WhatsAppRepository.insertMessageIdempotent(scope, {
            conversation_id: custConvId,
            provider: 'meta',
            provider_message_id: sendRes.providerMessageId,
            direction: 'outbound',
            from_phone: creds.displayNumber,
            to_phone: normalizePhoneNumber(phone),
            contact_name: String(pending.payload.buyerName || ''),
            type: 'text',
            text: messageText,
            bill_id: billId || null,
            correlation_id: crypto.randomUUID(),
            provider_status: 'sent',
            processing_status: 'processed',
            failure_reason: null,
            timestamp: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          });
          return {
            replyText: `Payment reminder sent to ${String(pending.payload.buyerName || phone)} (${normalizePhoneNumber(phone)}). Message ID: ${sendRes.providerMessageId || 'submitted'}.`,
            nextContext,
            actionTaken: 'sent_payment_reminder',
            status: 'completed',
            details: { billId, providerMessageId: sendRes.providerMessageId },
          };
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            replyText: `Failed to send payment reminder: ${errMsg}`,
            nextContext,
            actionTaken: 'send_reminder_failed',
            status: 'failed',
            details: { error: errMsg },
          };
        }
      }

      if (pending.action_type === 'SEND_INVOICE') {
        if (!admin.permissions.can_send_invoices) {
          return {
            replyText: `Permission denied for role "${admin.role}". You cannot send invoices to customers.`,
            nextContext,
            actionTaken: 'permission_denied',
            status: 'denied',
          };
        }
        try {
          const res = await BillsService.shareWhatsApp(scope, String(pending.payload.billId), {
            phone: String(pending.payload.phone || ''),
          });
          return {
            replyText: `Invoice ${String(pending.payload.invoiceNumber)} sent to ${String(pending.payload.buyerName || pending.payload.phone)}. Provider ID: ${String(res.providerMessageId || 'sent')}.`,
            nextContext,
            actionTaken: 'sent_invoice',
            status: 'completed',
            details: { billId: pending.payload.billId, providerMessageId: res.providerMessageId },
          };
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            replyText: `Failed to send invoice: ${errMsg}`,
            nextContext,
            actionTaken: 'send_invoice_failed',
            status: 'failed',
            details: { error: errMsg },
          };
        }
      }

      if (pending.action_type === 'APPROVE_PROPOSAL' && pending.proposal_id) {
        try {
          const detail = await ApprovalsService.getProposalDetail(scope, pending.proposal_id);
          const executed = await ApprovalsService.approveAndExecute(
            scope,
            pending.proposal_id,
            { version: detail.proposal.version },
            { email: admin.email, role: admin.role === 'owner' || admin.role === 'admin' ? admin.role : 'staff' }
          );
          return {
            replyText: `Confirmed and executed (${executed.intent}). Proposal ${executed.id} is now ${executed.status}.`,
            nextContext,
            actionTaken: 'executed_proposal',
            status: 'completed',
            details: { proposalId: executed.id, records: executed.executed_record_ids },
          };
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            replyText: `Could not execute action: ${errMsg}`,
            nextContext,
            actionTaken: 'proposal_execution_failed',
            status: 'failed',
            details: { error: errMsg },
          };
        }
      }
    }

    // Read Operations
    if (plan.intent === 'SALES_SUMMARY') {
      if (!admin.permissions.can_view_sales) {
        return {
          replyText: `Access restricted: Role "${admin.role}" does not have permission to view sales reports.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const bills = await BillsRepository.findBills(scope);
      if (plan.period === 'compare_months') {
        const now = new Date();
        const cur = getZonedDateParts(now, tz);
        const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 15);
        const prev = getZonedDateParts(prevDate, tz);
        const curBills = bills.filter((b) => {
          if (!b.created_at) return false;
          const p = getZonedDateParts(new Date(b.created_at), tz);
          return p.year === cur.year && p.month === cur.month;
        });
        const prevBills = bills.filter((b) => {
          if (!b.created_at) return false;
          const p = getZonedDateParts(new Date(b.created_at), tz);
          return p.year === prev.year && p.month === prev.month;
        });
        const curTotal = curBills.reduce((s, b) => s + (Number(b.grand_total) || 0), 0);
        const prevTotal = prevBills.reduce((s, b) => s + (Number(b.grand_total) || 0), 0);
        const diff = roundPy(curTotal - prevTotal, 2);
        nextContext.last_topic = 'sales';
        nextContext.last_report_type = 'sales';
        return {
          replyText: `Sales Comparison:\n• This month (${curBills.length} bills): ${formatInr(curTotal)}\n• Last month (${prevBills.length} bills): ${formatInr(prevTotal)}\n• Difference: ${diff >= 0 ? '+' : ''}${formatInr(diff)}`,
          nextContext,
          actionTaken: 'sales_comparison',
          status: 'completed',
        };
      }

      const filtered = filterBillsByPeriod(bills, plan.period, tz);
      const totalSales = roundPy(filtered.reduce((s, b) => s + (Number(b.grand_total) || 0), 0), 2);
      const totalPaid = roundPy(filtered.reduce((s, b) => s + getBillPaidAmount(b), 0), 2);
      const totalPending = roundPy(Math.max(totalSales - totalPaid, 0), 2);
      const pakkaCount = filtered.filter((b) => b.bill_type === 'pakka').length;
      const kachaCount = filtered.filter((b) => b.bill_type !== 'pakka').length;
      nextContext.last_topic = 'sales';
      nextContext.last_report_type = 'sales';

      const label =
        plan.period === 'today'
          ? "Today's"
          : plan.period === 'yesterday'
          ? "Yesterday's"
          : plan.period === 'week'
          ? 'Last 7 Days'
          : plan.period === 'month'
          ? 'This Month'
          : 'Overall';

      return {
        replyText:
          filtered.length === 0
            ? `${label} sales: ₹0 (0 bills recorded).`
            : `${label} Sales Summary:\n• Total Sales: ${formatInr(totalSales)} (${filtered.length} bills: ${pakkaCount} Pakka, ${kachaCount} Kacha)\n• Collected: ${formatInr(totalPaid)}\n• Pending Balance: ${formatInr(totalPending)}`,
        nextContext,
        actionTaken: 'sales_summary',
        status: 'completed',
        details: { period: plan.period, totalSales, billCount: filtered.length },
      };
    }

    if (plan.intent === 'TOP_CUSTOMERS') {
      if (!admin.permissions.can_view_sales) {
        return {
          replyText: `Access restricted: Role "${admin.role}" does not have permission to view customer sales breakdown.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const allBills = await BillsRepository.findBills(scope);
      const periodBills = filterBillsByPeriod(allBills, plan.period, tz);
      const targetBills = periodBills.length > 0 ? periodBills : allBills;
      const byCustomer = new Map<string, { name: string; total: number; pending: number; count: number }>();
      for (const b of targetBills) {
        const name = (b.buyer?.name || 'Walk-in Customer').trim();
        const key = name.toLowerCase();
        const cur = byCustomer.get(key) || { name, total: 0, pending: 0, count: 0 };
        cur.total = roundPy(cur.total + (Number(b.grand_total) || 0), 2);
        cur.pending = roundPy(cur.pending + getBillBalanceDue(b), 2);
        cur.count += 1;
        byCustomer.set(key, cur);
      }
      const ranked = Array.from(byCustomer.values())
        .sort((a, b) => b.total - a.total)
        .slice(0, 5);
      if (ranked.length === 0) {
        return { replyText: 'No customer sales found yet.', nextContext, actionTaken: 'top_customers', status: 'completed' };
      }
      nextContext.last_customer_name = ranked[0].name;
      const lines = ranked.map(
        (c, i) => `${i + 1}. ${c.name}: ${formatInr(c.total)} (${c.count} bill${c.count > 1 ? 's' : ''}, due ${formatInr(c.pending)})`
      );
      return {
        replyText: `Top Customer Contributions${periodBills.length === 0 && plan.period === 'today' ? ' (All-time, none today)' : ''}:\n${lines.join('\n')}`,
        nextContext,
        actionTaken: 'top_customers',
        status: 'completed',
      };
    }

    if (plan.intent === 'PRODUCT_SALES') {
      if (!admin.permissions.can_view_sales) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view product sales reports.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const bills = filterBillsByPeriod(await BillsRepository.findBills(scope), plan.period, tz);
      const byProd = new Map<string, { name: string; qty: number; rev: number; unit: string }>();
      for (const b of bills) {
        for (const p of b.products ?? []) {
          const name = (p.name || 'Item').trim();
          const key = name.toLowerCase();
          const cur = byProd.get(key) || { name, qty: 0, rev: 0, unit: p.unit || 'pcs' };
          cur.qty += Number(p.quantity) || 0;
          cur.rev = roundPy(cur.rev + (Number(p.total) || (Number(p.quantity) || 0) * (Number(p.rate) || 0)), 2);
          byProd.set(key, cur);
        }
      }
      const ranked = Array.from(byProd.values()).sort((a, b) => b.rev - a.rev).slice(0, 6);
      if (ranked.length === 0) {
        return { replyText: 'No product sales recorded for this period.', nextContext, actionTaken: 'product_sales', status: 'completed' };
      }
      return {
        replyText: `Product-wise Sales:\n${ranked.map((p, i) => `${i + 1}. ${p.name}: ${p.qty} ${p.unit} — ${formatInr(p.rev)}`).join('\n')}`,
        nextContext,
        actionTaken: 'product_sales',
        status: 'completed',
      };
    }

    if (plan.intent === 'PENDING_PAYMENTS') {
      if (!admin.permissions.can_view_sales && !admin.permissions.can_view_customers) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view pending receivables.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const bills = await BillsRepository.findBills(scope);
      const unpaid = bills
        .map((b) => ({ bill: b, due: getBillBalanceDue(b) }))
        .filter((x) => x.due > 0)
        .sort((a, b) => b.due - a.due);

      if (unpaid.length === 0) {
        return {
          replyText: 'Great news! There are no pending customer payments.',
          nextContext,
          actionTaken: 'pending_payments',
          status: 'completed',
        };
      }
      const totalDue = roundPy(unpaid.reduce((s, x) => s + x.due, 0), 2);
      const top = unpaid.slice(0, 6);
      nextContext.last_customer_name = top[0].bill.buyer?.name || null;
      nextContext.last_bill_number = top[0].bill.invoice_number || null;
      nextContext.last_bill_id = top[0].bill._id.toString();

      const lines = top.map(
        (x, i) =>
          `${i + 1}. ${x.bill.buyer?.name || 'Customer'} (${x.bill.invoice_number || 'Bill'}): ${formatInr(x.due)} due`
      );
      return {
        replyText: `Pending Payments (${unpaid.length} open bills, Total ${formatInr(totalDue)}):\n${lines.join('\n')}\n\nReply "Send reminder to <customer>" to prepare a WhatsApp reminder.`,
        nextContext,
        actionTaken: 'pending_payments',
        status: 'completed',
      };
    }

    if (plan.intent === 'BUSINESS_SUMMARY') {
      if (!admin.permissions.can_view_sales) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view business-wide financial summaries.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const summary = await DashboardService.getSummaryData(scope);
      return {
        replyText: `${company?.name || 'InsightLoop'} Business Summary:\n• Confirmed Revenue: ${formatInr(summary.total_revenue)}\n• Confirmed Profit: ${formatInr(summary.total_profit)}\n• Worker Payments: ${formatInr(summary.worker_payments)}\n• Active Workers: ${summary.active_workers}`,
        nextContext,
        actionTaken: 'business_summary',
        status: 'completed',
      };
    }

    if (plan.intent === 'CUSTOMER_LOOKUP') {
      if (!admin.permissions.can_view_customers) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view customer records.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const hint = plan.customerHint || plan.phoneHint;
      if (!hint) {
        return {
          replyText: 'Which customer would you like me to look up? Please share their name or phone number.',
          nextContext,
          actionTaken: 'clarify_customer',
          status: 'needs_clarification',
        };
      }
      const bills = await BillsRepository.findBills(scope);
      const q = hint.toLowerCase();
      const qDigits = normalizePhoneNumber(hint);
      const matched = bills.filter((b) => {
        const name = (b.buyer?.name || '').toLowerCase();
        const phone = normalizePhoneNumber(b.buyer?.phone || '');
        return name.includes(q) || (qDigits.length >= 6 && phone.includes(qDigits.slice(-10)));
      });
      if (matched.length === 0) {
        return {
          replyText: `No invoices found matching customer "${hint}".`,
          nextContext,
          actionTaken: 'customer_lookup_empty',
          status: 'completed',
        };
      }
      const totalInv = roundPy(matched.reduce((s, b) => s + (Number(b.grand_total) || 0), 0), 2);
      const totalPaid = roundPy(matched.reduce((s, b) => s + getBillPaidAmount(b), 0), 2);
      const balance = roundPy(Math.max(totalInv - totalPaid, 0), 2);
      const primary = matched[0];
      nextContext.last_customer_name = primary.buyer?.name || hint;
      nextContext.last_customer_phone = primary.buyer?.phone || null;
      nextContext.last_bill_id = primary._id.toString();
      nextContext.last_bill_number = primary.invoice_number || null;

      const recentLines = matched
        .slice(0, 4)
        .map((b) => `• ${b.invoice_number}: ${formatInr(Number(b.grand_total) || 0)} (Due ${formatInr(getBillBalanceDue(b))})`);
      return {
        replyText: `Customer Ledger — ${primary.buyer?.name || hint} (${primary.buyer?.phone || 'No phone'}):\n• Invoices: ${matched.length} | Total: ${formatInr(totalInv)}\n• Paid: ${formatInr(totalPaid)} | Balance Due: ${formatInr(balance)}\nRecent Bills:\n${recentLines.join('\n')}`,
        nextContext,
        actionTaken: 'customer_lookup',
        status: 'completed',
      };
    }

    if (plan.intent === 'INVENTORY_CHECK' || plan.intent === 'LOW_STOCK') {
      if (!admin.permissions.can_view_inventory) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view inventory records.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const [finished, raw] = await Promise.all([
        InventoryService.listItems(scope, 'finished'),
        InventoryService.listItems(scope, 'raw'),
      ]);
      const all = [...finished, ...raw];
      if (plan.intent === 'LOW_STOCK') {
        const low = all.filter((i) => i.quantity <= i.reorder_level || i.quantity <= 0);
        if (low.length === 0) {
          return {
            replyText: `All ${all.length} inventory items are above their reorder levels.`,
            nextContext,
            actionTaken: 'low_stock',
            status: 'completed',
          };
        }
        return {
          replyText: `Low Stock Alerts (${low.length}):\n${low.slice(0, 8).map((i) => `• ${i.name} [${i.type}]: ${i.quantity} ${i.unit} (reorder <= ${i.reorder_level})`).join('\n')}`,
          nextContext,
          actionTaken: 'low_stock',
          status: 'completed',
        };
      }

      const q = (plan.productHint || '').trim().toLowerCase();
      const filtered = q
        ? all.filter((i) => i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q))
        : all;
      if (filtered.length === 0) {
        return {
          replyText: q ? `No inventory item matched "${plan.productHint}".` : 'Inventory is currently empty.',
          nextContext,
          actionTaken: 'inventory_check',
          status: 'completed',
        };
      }
      return {
        replyText: `Inventory (${filtered.length} items):\n${filtered.slice(0, 8).map((i) => `• ${i.name} [${i.type}]: ${i.quantity} ${i.unit} @ ${formatInr(i.selling_price || i.cost_price)}`).join('\n')}`,
        nextContext,
        actionTaken: 'inventory_check',
        status: 'completed',
      };
    }

    if (plan.intent === 'STOCK_MOVEMENTS') {
      if (!admin.permissions.can_view_inventory) {
        return {
          replyText: `Access restricted: Role "${admin.role}" cannot view stock movements.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const movements = await InventoryService.listMovements(scope);
      if (movements.length === 0) {
        return { replyText: 'No stock movements recorded yet.', nextContext, actionTaken: 'stock_movements', status: 'completed' };
      }
      return {
        replyText: `Recent Stock Movements:\n${movements.slice(0, 6).map((m) => `• ${m.item_name}: ${m.type} (${m.quantity}) on ${String(m.date).slice(0, 10)}`).join('\n')}`,
        nextContext,
        actionTaken: 'stock_movements',
        status: 'completed',
      };
    }

    if (plan.intent === 'PENDING_ORDERS' || plan.intent === 'ORDER_STATUS') {
      const bills = await BillsService.listBills(scope);
      if (plan.intent === 'PENDING_ORDERS') {
        const open = bills.filter((b) => !['closed', 'shipped'].includes(String(b.order_status || '')));
        if (open.length === 0) {
          return { replyText: 'No pending orders at the moment.', nextContext, actionTaken: 'pending_orders', status: 'completed' };
        }
        return {
          replyText: `Pending Orders (${open.length}):\n${open.slice(0, 6).map((b) => `• ${String(b.invoice_number)} — ${String((b.buyer as { name?: string })?.name || 'Customer')} | ${String(b.order_status)} | ${formatInr(Number(b.grand_total) || 0)}`).join('\n')}`,
          nextContext,
          actionTaken: 'pending_orders',
          status: 'completed',
        };
      }
      const resolved = await EntityResolverService.resolveBillAnyStatus(
        scope,
        plan.billNumberHint,
        plan.customerHint,
        plan.phoneHint
      );
      if (!resolved.matched || !resolved.billId) {
        return {
          replyText: resolved.warnings[0] || 'Please specify an invoice number or customer name to check order progress.',
          nextContext,
          actionTaken: 'order_status_not_found',
          status: 'needs_clarification',
        };
      }
      const bill = await BillsService.getBill(scope, resolved.billId);
      nextContext.last_bill_id = resolved.billId;
      nextContext.last_bill_number = resolved.billNumber;
      const lines = Array.isArray(bill.lines)
        ? (bill.lines as { name: string; ordered: number; produced: number; shipped: number; unit: string }[]).map(
            (l) => `• ${l.name}: ordered ${l.ordered} ${l.unit}, produced ${l.produced}, shipped ${l.shipped}`
          )
        : [];
      return {
        replyText: `Order ${String(bill.invoice_number)} (${String((bill.buyer as { name?: string })?.name || 'Customer')}):\n• Status: ${String(bill.order_status)}\n• Payment: ${String(bill.payment_status)} (Due ${formatInr(Number(bill.balance_due) || 0)})\n${lines.join('\n')}`,
        nextContext,
        actionTaken: 'order_status',
        status: 'completed',
      };
    }

    if (plan.intent === 'GET_INVOICE_PDF') {
      const resolved = await EntityResolverService.resolveBillAnyStatus(
        scope,
        plan.billNumberHint || context.last_bill_number,
        plan.customerHint || context.last_customer_name,
        plan.phoneHint
      );
      if (!resolved.matched || !resolved.billId) {
        return {
          replyText: resolved.warnings[0] || 'Please share the invoice number or customer name whose PDF you want.',
          nextContext,
          actionTaken: 'get_invoice_pdf_clarify',
          status: 'needs_clarification',
        };
      }
      const { pdf, filename } = await BillsService.getBillPdf(scope, resolved.billId);
      nextContext.last_bill_id = resolved.billId;
      nextContext.last_bill_number = resolved.billNumber;
      if (creds) {
        const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(creds, pdf, 'application/pdf', filename);
        const sendDocRes = await MetaWhatsAppAdapter.sendDocument(
          creds,
          admin.normalizedPhone,
          mediaId,
          filename,
          `Invoice ${resolved.billNumber}`
        );
        const nowDoc = new Date();
        await WhatsAppRepository.insertMessageIdempotent(scope, {
          conversation_id: conversationId,
          provider: 'meta',
          provider_message_id: sendDocRes.providerMessageId,
          direction: 'outbound',
          from_phone: creds.displayNumber,
          to_phone: admin.normalizedPhone,
          contact_name: admin.displayName,
          type: 'document',
          text: `Invoice ${resolved.billNumber}`,
          media_ref: {
            provider_media_id: mediaId,
            storage_key: null,
            media_status: 'stored',
            mime_type: 'application/pdf',
            filename,
            size_bytes: pdf.length,
          },
          bill_id: resolved.billId,
          correlation_id: crypto.randomUUID(),
          provider_status: 'sent',
          processing_status: 'processed',
          failure_reason: null,
          timestamp: nowDoc,
          created_at: nowDoc,
          updated_at: nowDoc,
        });
        return {
          replyText: `Sent invoice PDF ${filename} to your chat.`,
          nextContext,
          actionTaken: 'sent_invoice_pdf_to_admin',
          status: 'completed',
          details: { billId: resolved.billId, filename },
          skipTextDispatch: true,
        };
      }
      return {
        replyText: `Invoice ${filename} generated (${Math.round(pdf.length / 1024)} KB). Connect active Meta credentials to deliver PDFs directly in WhatsApp.`,
        nextContext,
        actionTaken: 'prepared_invoice_pdf',
        status: 'completed',
      };
    }

    // Write / Outbound Operations (Always require RBAC + confirmation)
    if (plan.intent === 'PREPARE_PAYMENT_REMINDER') {
      if (!admin.permissions.can_send_invoices && !admin.permissions.can_manage_customers) {
        return {
          replyText: `Permission denied for role "${admin.role}". You cannot send payment reminders.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const cust = await EntityResolverService.resolveCustomer(
        scope,
        plan.phoneHint,
        plan.customerHint || context.last_customer_name,
        plan.billNumberHint
      );
      if (!cust.matched || cust.ambiguous || cust.openBills.length === 0 || !cust.customerPhone) {
        return {
          replyText:
            cust.warnings[0] ||
            (cust.matched && cust.openBills.length === 0
              ? `${cust.customerName || 'Customer'} has no pending unpaid invoices.`
              : 'Please specify the customer name or invoice number with a valid phone number for the reminder.'),
          nextContext,
          actionTaken: 'prepare_reminder_clarify',
          status: 'needs_clarification',
        };
      }
      const targetBill = cust.openBills[0];
      const msgText = `Hello ${cust.customerName || 'Valued Customer'},\n\nThis is a polite payment reminder from ${company?.name || 'InsightLoop'}.\n\nInvoice: ${targetBill.invoiceNumber}\nPending Balance: ${formatInr(targetBill.balanceDue)}\n\nPlease share payment confirmation once transferred. Thank you!`;

      nextContext.last_customer_name = cust.customerName;
      nextContext.last_customer_phone = cust.customerPhone;
      nextContext.last_bill_id = targetBill.billId;
      nextContext.last_bill_number = targetBill.invoiceNumber;
      nextContext.pending_confirmation = {
        action_id: crypto.randomUUID(),
        action_type: 'SEND_PAYMENT_REMINDER',
        summary: `Send payment reminder to ${cust.customerName} (${cust.customerPhone}) for ${targetBill.invoiceNumber} (${formatInr(targetBill.balanceDue)} due)`,
        payload: {
          billId: targetBill.billId,
          invoiceNumber: targetBill.invoiceNumber,
          buyerName: cust.customerName,
          phone: cust.customerPhone,
          balanceDue: targetBill.balanceDue,
          messageText: msgText,
        },
        created_at: new Date().toISOString(),
      };

      return {
        replyText: `Please confirm sending this payment reminder:\n\nTo: ${cust.customerName} (${cust.customerPhone})\nInvoice: ${targetBill.invoiceNumber} | Due: ${formatInr(targetBill.balanceDue)}\n\nReply "Yes" to send or "No" to cancel.`,
        nextContext,
        actionTaken: 'prepared_payment_reminder',
        status: 'awaiting_confirmation',
        buttons: [
          { id: 'CONFIRM_ACTION', title: 'Confirm & Send' },
          { id: 'CANCEL_ACTION', title: 'Cancel' },
        ],
      };
    }

    if (plan.intent === 'PREPARE_SEND_INVOICE') {
      if (!admin.permissions.can_send_invoices) {
        return {
          replyText: `Permission denied for role "${admin.role}". You cannot send invoices to customers.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const resolved = await EntityResolverService.resolveBillAnyStatus(
        scope,
        plan.billNumberHint || context.last_bill_number,
        plan.customerHint || context.last_customer_name,
        plan.phoneHint
      );
      if (!resolved.matched || !resolved.billId) {
        return {
          replyText: resolved.warnings[0] || 'Which invoice would you like to send to the customer?',
          nextContext,
          actionTaken: 'prepare_send_invoice_clarify',
          status: 'needs_clarification',
        };
      }
      const bill = await BillsRepository.findBillById(scope, resolved.billId);
      const targetPhone = normalizePhoneNumber(plan.phoneHint || bill?.buyer?.phone || '');
      if (!targetPhone) {
        return {
          replyText: `Invoice ${resolved.billNumber} has no customer phone number. Reply with the phone number to send to.`,
          nextContext,
          actionTaken: 'prepare_send_invoice_missing_phone',
          status: 'needs_clarification',
        };
      }
      nextContext.pending_confirmation = {
        action_id: crypto.randomUUID(),
        action_type: 'SEND_INVOICE',
        summary: `Send invoice ${resolved.billNumber} PDF to ${resolved.buyerName || targetPhone}`,
        payload: {
          billId: resolved.billId,
          invoiceNumber: resolved.billNumber,
          buyerName: resolved.buyerName,
          phone: targetPhone,
        },
        created_at: new Date().toISOString(),
      };
      return {
        replyText: `Confirm sending Invoice ${resolved.billNumber} (${formatInr(Number(bill?.grand_total) || 0)}) PDF to ${resolved.buyerName || 'Customer'} (${targetPhone})?\nReply "Yes" to send or "No" to cancel.`,
        nextContext,
        actionTaken: 'prepared_send_invoice',
        status: 'awaiting_confirmation',
        buttons: [
          { id: 'CONFIRM_ACTION', title: 'Send Invoice' },
          { id: 'CANCEL_ACTION', title: 'Cancel' },
        ],
      };
    }

    if (plan.intent === 'PREPARE_RECORD_PAYMENT') {
      if (!admin.permissions.can_record_payments) {
        return {
          replyText: `Permission denied for role "${admin.role}". Only owners or authorized accountants can record payments.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const amount = plan.amount ?? mediaResult?.structured?.amount ?? 0;
      const custHint = plan.customerHint || mediaResult?.structured?.partyName || context.last_customer_name;
      const billHint = plan.billNumberHint || mediaResult?.structured?.invoiceNumber || context.last_bill_number;
      if (!amount || amount <= 0 || !custHint) {
        return {
          replyText: 'To record a payment, please specify both the customer name (or invoice number) and the exact amount received.',
          nextContext,
          actionTaken: 'prepare_payment_clarify',
          status: 'needs_clarification',
        };
      }
      const cust = await EntityResolverService.resolveCustomer(scope, plan.phoneHint, custHint, billHint);
      if (!cust.matched || cust.ambiguous || cust.openBills.length !== 1) {
        return {
          replyText:
            cust.warnings[0] ||
            (cust.openBills.length > 1
              ? `${cust.customerName} has ${cust.openBills.length} open invoices (${cust.openBills.map((b) => b.invoiceNumber).join(', ')}). Specify which invoice number to apply ${formatInr(amount)} to.`
              : `No open invoice matched "${custHint}". Please specify the exact invoice number.`),
          nextContext,
          actionTaken: 'prepare_payment_clarify',
          status: 'needs_clarification',
        };
      }
      const targetBill = cust.openBills[0];
      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'whatsapp_message',
        sourceId: sourceMessageId,
        conversationId,
        sourceChannel: 'whatsapp',
        actorLabel: `${admin.displayName} (${admin.role})`,
        originalText: params.rawText,
        intent: 'RECEIVE_PAYMENT',
        confidence: 0.95,
        rationale: `Admin WhatsApp request to record ${formatInr(amount)} receipt against ${targetBill.invoiceNumber}`,
        operations: [
          {
            action_id: crypto.randomUUID(),
            action_code: 'RECORD_CUSTOMER_RECEIPT',
            classification: 'INVOICE_RECEIPT',
            bill_id: targetBill.billId,
            bill_number: targetBill.invoiceNumber,
            buyer_name: cust.customerName || targetBill.buyerName,
            buyer_phone: cust.customerPhone || targetBill.buyerPhone,
            amount,
            notes: `Recorded via WhatsApp by ${admin.displayName}`,
          },
        ],
      });

      nextContext.pending_confirmation = {
        action_id: crypto.randomUUID(),
        action_type: 'APPROVE_PROPOSAL',
        summary: `Record ${formatInr(amount)} payment from ${cust.customerName} for ${targetBill.invoiceNumber}`,
        proposal_id: proposal.id,
        payload: { proposalId: proposal.id, billId: targetBill.billId, amount },
        created_at: new Date().toISOString(),
      };
      return {
        replyText: `Confirm recording payment:\n• Customer: ${cust.customerName}\n• Invoice: ${targetBill.invoiceNumber} (Currently due: ${formatInr(targetBill.balanceDue)})\n• Amount Received: ${formatInr(amount)}\n\nReply "Yes" to record & update ledger, or "No" to cancel.`,
        nextContext,
        actionTaken: 'prepared_payment_proposal',
        status: 'awaiting_confirmation',
        buttons: [
          { id: 'CONFIRM_ACTION', title: 'Confirm Payment' },
          { id: 'CANCEL_ACTION', title: 'Cancel' },
        ],
      };
    }

    if (plan.intent === 'PREPARE_CREATE_BILL') {
      if (!admin.permissions.can_create_bills) {
        return {
          replyText: `Permission denied for role "${admin.role}". You are not authorized to create bills.`,
          nextContext,
          actionTaken: 'permission_denied',
          status: 'denied',
        };
      }
      const items = plan.items ?? [];
      if (!plan.customerHint || items.length === 0 || !plan.billType) {
        return {
          replyText:
            plan.clarificationQuestion ||
            'To create a bill, please share: customer name, bill type (kacha or pakka), and items with quantity and rate.',
          nextContext,
          actionTaken: 'prepare_bill_clarify',
          status: 'needs_clarification',
        };
      }
      const resolvedProducts = [];
      for (const it of items) {
        const prod = await EntityResolverService.resolveProduct(scope, it.name);
        const rate = it.rate ?? prod.sellingPrice ?? 0;
        if (rate <= 0) {
          return {
            replyText: `Please specify the unit rate for "${it.name}" before creating the bill.`,
            nextContext,
            actionTaken: 'prepare_bill_missing_rate',
            status: 'needs_clarification',
          };
        }
        resolvedProducts.push({
          name: prod.name || it.name,
          inventory_item_id: prod.inventoryItemId,
          quantity: it.quantity,
          unit: prod.unit || it.unit || 'pcs',
          rate,
        });
      }
      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'whatsapp_message',
        sourceId: sourceMessageId,
        conversationId,
        sourceChannel: 'whatsapp',
        actorLabel: `${admin.displayName} (${admin.role})`,
        originalText: params.rawText,
        intent: 'BILL_MANAGEMENT',
        confidence: 0.92,
        rationale: `Admin WhatsApp request to create ${plan.billType} bill for ${plan.customerHint}`,
        operations: [
          {
            action_id: crypto.randomUUID(),
            action_code: 'CREATE_ORDER_DRAFT',
            classification: 'OPERATIONAL_CRUD',
            bill_type: plan.billType,
            buyer_name: plan.customerHint,
            buyer_phone: plan.phoneHint ?? '',
            products: resolvedProducts,
          },
        ],
      });
      nextContext.pending_confirmation = {
        action_id: crypto.randomUUID(),
        action_type: 'APPROVE_PROPOSAL',
        summary: `Create ${plan.billType} bill for ${plan.customerHint}`,
        proposal_id: proposal.id,
        payload: { proposalId: proposal.id },
        created_at: new Date().toISOString(),
      };
      const estTotal = resolvedProducts.reduce((s, p) => s + p.quantity * p.rate, 0);
      return {
        replyText: `Confirm creating ${plan.billType.toUpperCase()} bill:\n• Customer: ${plan.customerHint}\n• Items: ${resolvedProducts.map((p) => `${p.name} x ${p.quantity} @ ${formatInr(p.rate)}`).join(', ')}\n• Subtotal: ${formatInr(estTotal)}\n\nReply "Yes" to create or "No" to cancel.`,
        nextContext,
        actionTaken: 'prepared_create_bill',
        status: 'awaiting_confirmation',
        buttons: [
          { id: 'CONFIRM_ACTION', title: 'Create Bill' },
          { id: 'CANCEL_ACTION', title: 'Cancel' },
        ],
      };
    }

    if (plan.intent === 'UNSUPPORTED') {
      return {
        replyText: `${plan.unsupportedReason || 'That workflow is not currently supported in InsightLoop.'}\nI can help with sales reports, customer ledgers, inventory, pending orders, invoice PDFs, payment reminders, and recording verified customer payments.`,
        nextContext,
        actionTaken: 'unsupported_operation',
        status: 'unsupported',
      };
    }

    if (plan.intent === 'CLARIFY' && plan.clarificationQuestion) {
      return {
        replyText: plan.clarificationQuestion,
        nextContext,
        actionTaken: 'clarify',
        status: 'needs_clarification',
      };
    }

    return {
      replyText: `Namaste ${admin.displayName}! I am your InsightLoop WhatsApp Assistant (${admin.role}).\nYou can ask me in English, Hindi, or Hinglish:\n• "Aaj ki total sales kitni hui?"\n• "Which customers contributed the most?"\n• "Show pending payments"\n• "Send reminder to ABC Traders"\n• "Check inventory / low stock"\n• "Send invoice INV-2026-001 PDF"\n• Or send a voice note, bill photo, or PDF!`,
      nextContext,
      actionTaken: 'help',
      status: 'completed',
    };
  }
}

export { WhatsAppReceiptPdfService };

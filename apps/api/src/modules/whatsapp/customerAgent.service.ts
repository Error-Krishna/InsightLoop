import crypto from 'node:crypto';
import { normalizePhoneNumber, type WhatsAppMessageIntent } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { logger } from '../../utils/logger.js';
import { wsEvents } from '../../ws/gateway.js';
import type { CompanyDoc } from '../auth/auth.repository.js';
import { BillsService } from '../bills/bills.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { WhatsAppInboxRepository } from './inbox.repository.js';
import { WhatsAppInboxService } from './inbox.service.js';
import { WhatsAppMediaProcessorService } from './mediaProcessor.service.js';
import { MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppRepository, type WhatsAppMessageDoc } from './whatsapp.repository.js';

const STOP_KEYWORDS_RX = /^\s*(stop|unsubscribe|opt\s*out|stop messages|band karo|mat bhejo)\s*$/i;
const START_KEYWORDS_RX = /^\s*(start|subscribe|opt\s*in|resume)\s*$/i;
const HUMAN_HANDOFF_RX = /\b(talk to (?:a )?(?:human|person|agent|manager|owner)|human support|customer care|call me|baat karni hai)\b/i;

export class WhatsAppCustomerAgentService {
  static async handleCustomerReply(params: {
    scope: TenantScope;
    message: WhatsAppMessageDoc;
    intent: WhatsAppMessageIntent;
    suggestedBillNumber?: string | null;
    company?: CompanyDoc | null;
    creds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string } | null;
    autoReplyEnabled?: boolean;
  }): Promise<{ replied: boolean; escalated: boolean; reason?: string }> {
    const { scope, message, intent, suggestedBillNumber, company, creds } = params;
    const convId = message.conversation_id ?? null;
    const rawText = (message.text || '').trim();
    const companyName = company?.name || 'InsightLoop Business';
    const customerPhone = normalizePhoneNumber(message.from_phone);

    // 1. Process customer media (e.g. UPI payment screenshot or voice note) if present
    let mediaTranscriptOrSummary = '';
    if (message.media_ref?.storage_key) {
      const { StorageService } = await import('../storage/storage.service.js');
      const buf = await StorageService.read(message.media_ref.storage_key);
      if (buf) {
        const mediaRes = await WhatsAppMediaProcessorService.processMedia({
          buffer: buf,
          mimeType: message.media_ref.mime_type || 'application/octet-stream',
          filename: message.media_ref.filename,
          caption: rawText,
        });
        mediaTranscriptOrSummary = mediaRes.transcript || mediaRes.summary || '';
        await WhatsAppInboxRepository.updateMessageFields(scope, message._id.toString(), {
          media_ref: {
            ...message.media_ref,
            transcript: mediaRes.transcript,
            extracted_summary: mediaRes.summary,
          },
        });
      }
    }

    const combinedText = [rawText, mediaTranscriptOrSummary].filter(Boolean).join(' ').trim();

    // 2. Consent & Opt-Out handling (always active regardless of AI pause)
    if (STOP_KEYWORDS_RX.test(rawText)) {
      await WhatsAppInboxRepository.upsertContact(scope, {
        normalizedPhone: customerPhone,
        optInStatus: 'opted_out',
        optInSource: 'customer_whatsapp_stop',
      });
      const reply = `You have been opted out of automated WhatsApp notifications from ${companyName}. Reply START anytime to resume.`;
      if (creds && params.autoReplyEnabled !== false) {
        await this.sendCustomerText(scope, convId, creds, customerPhone, message.contact_name ?? null, reply);
      }
      return { replied: true, escalated: false, reason: 'opted_out' };
    }

    if (START_KEYWORDS_RX.test(rawText)) {
      await WhatsAppInboxRepository.upsertContact(scope, {
        normalizedPhone: customerPhone,
        optInStatus: 'opted_in',
        optInSource: 'customer_whatsapp_start',
      });
      const reply = `Thank you! You are now opted in to receive order and invoice updates from ${companyName}.`;
      if (creds && params.autoReplyEnabled !== false) {
        await this.sendCustomerText(scope, convId, creds, customerPhone, message.contact_name ?? null, reply);
      }
      return { replied: true, escalated: false, reason: 'opted_in' };
    }

    // 3. Respect Human Takeover / Automation Paused mode
    if (convId) {
      const conv = await WhatsAppInboxRepository.findConversationById(scope, convId);
      if (conv?.automation_paused) {
        return { replied: false, escalated: false, reason: 'automation_paused' };
      }
    }

    if (params.autoReplyEnabled === false || !creds) {
      return { replied: false, escalated: false, reason: 'auto_reply_disabled_or_no_creds' };
    }

    // 4. Escalation / Complaint / Explicit Human Request
    if (intent === 'COMPLAINT_OR_RETURN' || HUMAN_HANDOFF_RX.test(combinedText)) {
      if (convId) {
        await WhatsAppInboxRepository.updateConversationControl(scope, convId, {
          automationPaused: true,
          pausedBy: 'system:human_handoff',
          pausedAt: new Date(),
          needsHuman: true,
        });
      }
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.human_handoff',
        conversationId: convId,
        messageId: message._id.toString(),
      });
      const reply = `Thank you for reaching out to ${companyName}. I have alerted our team so an executive can assist you personally shortly.`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, message.contact_name ?? null, reply);
      return { replied: true, escalated: true, reason: 'human_handoff' };
    }

    // 5. Strictly Customer-Scoped Context (zero cross-customer data leakage)
    const customerCtx = await WhatsAppInboxService.findCustomerContext(scope, customerPhone);

    if (intent === 'INVOICE_REQUEST') {
      if (!customerCtx.hasCustomerMatch || customerCtx.matchingBills.length === 0) {
        const reply = `Hello! We could not find any invoices linked to your WhatsApp number (${customerPhone}) at ${companyName}. Please share your invoice number or wait for our team to assist you.`;
        await this.sendCustomerText(scope, convId, creds, customerPhone, message.contact_name ?? null, reply);
        return { replied: true, escalated: false, reason: 'no_matching_invoice' };
      }

      const requestedHint = (suggestedBillNumber || '').trim().toLowerCase();
      const targetBill =
        (requestedHint
          ? customerCtx.matchingBills.find((b) => b.invoice_number.toLowerCase().includes(requestedHint))
          : null) ?? customerCtx.matchingBills[0];

      try {
        const { pdf, filename } = await BillsService.getBillPdf(scope, targetBill.id);
        const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(creds, pdf, 'application/pdf', filename);
        const caption = `Hello ${targetBill.buyer_name || 'Valued Customer'},\n\nHere is your invoice ${targetBill.invoice_number} from ${companyName}.\nTotal: ₹${targetBill.grand_total.toLocaleString('en-IN')}\nBalance Due: ₹${targetBill.balance_due.toLocaleString('en-IN')}`;
        const sendRes = await MetaWhatsAppAdapter.sendDocument(creds, customerPhone, mediaId, filename, caption);
        await this.recordOutbound(scope, convId, creds, customerPhone, targetBill.buyer_name || message.contact_name || null, caption, 'document', sendRes.providerMessageId, targetBill.id, {
          provider_media_id: mediaId,
          storage_key: null,
          media_status: 'stored',
          mime_type: 'application/pdf',
          filename,
          size_bytes: pdf.length,
        });
        return { replied: true, escalated: false, reason: 'invoice_sent' };
      } catch (err: unknown) {
        logger.warn({ err, companyId: scope.companyId, billId: targetBill.id }, 'Failed to attach invoice PDF in customer reply');
      }
    }

    if (intent === 'DELIVERY_ENQUIRY') {
      if (!customerCtx.hasCustomerMatch || customerCtx.matchingBills.length === 0) {
        const reply = `Hello! We could not locate an active order linked to this phone number at ${companyName}. Please share your order/invoice number so our team can check.`;
        await this.sendCustomerText(scope, convId, creds, customerPhone, message.contact_name ?? null, reply);
        return { replied: true, escalated: false, reason: 'no_matching_order' };
      }
      const target = customerCtx.matchingBills[0];
      const billDetail = await BillsService.getBill(scope, target.id);
      const statusLabel = String(billDetail.order_status || 'confirmed').replaceAll('_', ' ');
      const shipments = Array.isArray(billDetail.shipments) ? billDetail.shipments : [];
      const shipmentInfo =
        shipments.length > 0
          ? ` (${shipments.length} shipment(s) recorded)`
          : '';
      const reply = `Hello ${target.buyer_name || 'Customer'},\n\nOrder ${target.invoice_number} from ${companyName} is currently: *${statusLabel}*${shipmentInfo}.\nIf you need urgent dispatch details, reply "talk to manager" and our team will assist you.`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, target.buyer_name || message.contact_name || null, reply);
      return { replied: true, escalated: false, reason: 'delivery_status_sent' };
    }

    if (intent === 'PAYMENT_NOTIFICATION') {
      const reply = `Thank you for your payment update! Our accounts team at ${companyName} has received your message${mediaTranscriptOrSummary ? ' and attachment' : ''} for verification. We will confirm and share your receipt shortly.`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, customerCtx.customerName || message.contact_name || null, reply);
      return { replied: true, escalated: false, reason: 'payment_ack_sent' };
    }

    if (intent === 'ORDER_INTENT') {
      const reply = `Thank you for your order enquiry with ${companyName}! Our team is reviewing the item details and will confirm your order and pricing shortly.`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, customerCtx.customerName || message.contact_name || null, reply);
      return { replied: true, escalated: false, reason: 'order_enquiry_ack' };
    }

    if (intent === 'PRODUCT_ENQUIRY') {
      const items = await InventoryService.listItems(scope, 'finished');
      const available = items.filter((i) => i.quantity > 0).slice(0, 5);
      const reply =
        available.length > 0
          ? `Hello! Here are some currently available products from ${companyName}:\n${available.map((i) => `• ${i.name}${i.selling_price > 0 ? ` — ₹${i.selling_price}/${i.unit}` : ''}`).join('\n')}\n\nLet us know what quantities you need!`
          : `Thank you for contacting ${companyName}! Please share the product details you are looking for and our sales team will assist you.`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, customerCtx.customerName || message.contact_name || null, reply);
      return { replied: true, escalated: false, reason: 'product_info_sent' };
    }

    // GENERAL / greeting
    if (intent === 'GENERAL' && /^(hi|hello|hey|namaste|namaskar|good\s*(morning|afternoon|evening))/i.test(rawText)) {
      const reply = `Namaste${customerCtx.customerName ? ` ${customerCtx.customerName}` : ''}! Welcome to *${companyName}*.\nHow can we help you today? You can ask for:\n• Your latest invoice ("Send my invoice")\n• Order & dispatch status ("Order status")\n• Payment confirmation`;
      await this.sendCustomerText(scope, convId, creds, customerPhone, customerCtx.customerName || message.contact_name || null, reply);
      return { replied: true, escalated: false, reason: 'greeting_sent' };
    }

    return { replied: false, escalated: false, reason: 'no_auto_reply_needed' };
  }

  private static async sendCustomerText(
    scope: TenantScope,
    conversationId: string | null,
    creds: { phoneNumberId: string; accessToken: string; apiVersion: string; displayNumber: string },
    toPhone: string,
    contactName: string | null,
    text: string
  ): Promise<void> {
    try {
      const sendRes = await MetaWhatsAppAdapter.sendText(creds, toPhone, text);
      await this.recordOutbound(
        scope,
        conversationId,
        creds,
        toPhone,
        contactName,
        text,
        'text',
        sendRes.providerMessageId,
        null,
        null
      );
    } catch (err: unknown) {
      logger.warn({ err, companyId: scope.companyId, toPhone }, 'Failed sending customer auto-reply');
    }
  }

  private static async recordOutbound(
    scope: TenantScope,
    conversationId: string | null,
    creds: { displayNumber: string },
    toPhone: string,
    contactName: string | null,
    text: string,
    type: 'text' | 'document',
    providerMessageId: string | null,
    billId: string | null,
    mediaRef: WhatsAppMessageDoc['media_ref']
  ): Promise<void> {
    const now = new Date();
    const { message } = await WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: conversationId,
      provider: 'meta',
      provider_message_id: providerMessageId,
      direction: 'outbound',
      from_phone: creds.displayNumber,
      to_phone: toPhone,
      contact_name: contactName,
      type,
      text,
      media_ref: mediaRef,
      bill_id: billId,
      correlation_id: crypto.randomUUID(),
      provider_status: 'sent',
      processing_status: 'processed',
      failure_reason: null,
      timestamp: now,
      created_at: now,
      updated_at: now,
    });

    if (conversationId) {
      const conv = await WhatsAppInboxRepository.findConversationById(scope, conversationId);
      if (conv) {
        await WhatsAppInboxRepository.upsertConversation(scope, {
          contactId: conv.contact_id,
          normalizedPhone: conv.normalized_phone,
          lastMessagePreview: text,
          lastMessageDirection: 'outbound',
          lastMessageAt: now,
        });
      }
    }

    wsEvents.emit('whatsapp.event', {
      companyId: scope.companyId,
      type: 'whatsapp.message_created',
      conversationId,
      messageId: message._id.toString(),
    });
  }
}

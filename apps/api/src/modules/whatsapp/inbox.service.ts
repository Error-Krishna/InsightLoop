import crypto from 'node:crypto';
import {
  normalizePhoneNumber,
  roundPy,
  type SendInboxMessageInput,
} from '@insightloop/shared';
import { env } from '../../config/env.js';
import type { TenantScope } from '../../types/tenant.js';
import type { MetaCredentials } from '../../types/whatsapp.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { appMetrics } from '../../utils/metrics.js';
import { wsEvents } from '../../ws/gateway.js';
import { BillPdfService } from '../bills/pdf.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MetaApiError, MetaWhatsAppAdapter } from './meta.adapter.js';
import {
  WhatsAppInboxRepository,
  type ConversationFilterOptions,
  type WhatsAppConversationDoc,
} from './inbox.repository.js';
import { WhatsAppRepository, type WhatsAppMessageDoc } from './whatsapp.repository.js';

const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp4',
  'audio/amr',
  'audio/aac',
  'audio/wav',
  'audio/webm',
]);

const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

function serializeConversation(doc: WhatsAppConversationDoc) {
  const inWindow = Boolean(
    doc.last_customer_message_at &&
      Date.now() - doc.last_customer_message_at.getTime() <= SERVICE_WINDOW_MS
  );
  return {
    id: doc._id.toString(),
    contact_id: doc.contact_id,
    normalized_phone: doc.normalized_phone,
    display_name: doc.display_name ?? doc.normalized_phone,
    last_message_preview: doc.last_message_preview,
    last_message_direction: doc.last_message_direction,
    last_message_at: doc.last_message_at.toISOString(),
    last_customer_message_at: doc.last_customer_message_at
      ? doc.last_customer_message_at.toISOString()
      : null,
    service_window_open: inWindow,
    last_intent: doc.last_intent ?? null,
    last_processing_status: doc.last_processing_status ?? null,
    unread_count: doc.unread_count ?? 0,
    has_customer_match: Boolean(doc.has_customer_match),
    status: doc.status,
    automation_paused: Boolean(doc.automation_paused),
    paused_by: doc.paused_by ?? null,
    assigned_to: doc.assigned_to ?? null,
    needs_human: Boolean(doc.needs_human),
    is_admin_thread: Boolean(doc.is_admin_thread),
  };
}

function serializeMessage(m: WhatsAppMessageDoc) {
  return {
    id: m._id.toString(),
    conversation_id: m.conversation_id ?? null,
    provider: m.provider,
    provider_message_id: m.provider_message_id,
    direction: m.direction,
    from_phone: m.from_phone,
    to_phone: m.to_phone,
    contact_name: m.contact_name ?? null,
    type: m.type,
    text: m.text ?? '',
    media_ref: m.media_ref ?? null,
    bill_id: m.bill_id ?? null,
    provider_status: m.provider_status,
    processing_status: m.processing_status,
    failure_reason: m.failure_reason ?? null,
    ai_classification: m.ai_classification
      ? {
          intent: m.ai_classification.intent,
          confidence: m.ai_classification.confidence,
          reason: m.ai_classification.reason,
          classified_at: m.ai_classification.classified_at.toISOString(),
          error: m.ai_classification.error ?? null,
        }
      : null,
    linked_proposal_id: m.linked_proposal_id ?? null,
    linked_note_id: m.linked_note_id ?? null,
    timestamp: m.timestamp.toISOString(),
  };
}

export class WhatsAppInboxService {
  static async findCustomerContext(scope: TenantScope, rawPhone: string) {
    const normalized = normalizePhoneNumber(rawPhone);
    const tail10 = normalized.length >= 10 ? normalized.slice(-10) : normalized;
    const candidates = Array.from(
      new Set([rawPhone.trim(), normalized, tail10, `+${normalized}`, `0${tail10}`].filter(Boolean))
    );

    const bills = await WhatsAppInboxRepository.findCustomerBillsByPhones(scope, candidates);

    let totalInvoiced = 0;
    let totalReceived = 0;
    const recentPayments: { billId: string; invoiceNumber: string; amount: number; date: string; notes: string }[] = [];

    const matchingBills = bills.map((b) => {
      const grandTotal = Number(b.grand_total) || 0;
      const payments = Array.isArray(b.payments) ? b.payments : [];
      const paid = payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
      totalInvoiced = roundPy(totalInvoiced + grandTotal, 2);
      totalReceived = roundPy(totalReceived + paid, 2);
      for (const p of payments.slice(-3)) {
        recentPayments.push({
          billId: b._id.toString(),
          invoiceNumber: b.invoice_number ?? '',
          amount: Number(p.amount) || 0,
          date: p.date ? String(p.date) : '',
          notes: p.notes ?? '',
        });
      }
      return {
        id: b._id.toString(),
        invoice_number: b.invoice_number ?? '',
        bill_type: b.bill_type,
        order_status: b.order_status ?? 'confirmed',
        grand_total: grandTotal,
        amount_received: roundPy(paid, 2),
        balance_due: roundPy(Math.max(grandTotal - paid, 0), 2),
        buyer_name: b.buyer?.name ?? '',
        created_at: b.created_at instanceof Date ? b.created_at.toISOString() : '',
      };
    });

    return {
      hasCustomerMatch: matchingBills.length > 0,
      customerName: matchingBills[0]?.buyer_name || null,
      totalInvoiced,
      totalReceived,
      outstandingBalance: roundPy(Math.max(totalInvoiced - totalReceived, 0), 2),
      matchingBills,
      recentPayments: recentPayments.slice(0, 10),
    };
  }

  static async listConversations(scope: TenantScope, filters: ConversationFilterOptions) {
    const docs = await WhatsAppInboxRepository.listConversations(scope, filters);
    return docs.map(serializeConversation);
  }

  static async listContacts(scope: TenantScope) {
    const contacts = await WhatsAppInboxRepository.listContacts(scope);
    return contacts.map((c) => ({
      id: c._id.toString(),
      normalized_phone: c.normalized_phone,
      display_name: c.display_name ?? c.linked_customer_name ?? c.normalized_phone,
      linked_customer_name: c.linked_customer_name ?? null,
      opt_in_status: c.opt_in_status ?? 'unknown',
      updated_at: c.updated_at.toISOString(),
    }));
  }

  static async getConversationDetail(scope: TenantScope, conversationId: string) {
    const conv = await WhatsAppInboxRepository.findConversationById(scope, conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found.');
    }

    await WhatsAppInboxRepository.markConversationRead(scope, conversationId);
    const [messages, customerContext, contact] = await Promise.all([
      WhatsAppInboxRepository.listMessagesByConversation(scope, conversationId),
      this.findCustomerContext(scope, conv.normalized_phone),
      WhatsAppInboxRepository.findContactByPhone(scope, conv.normalized_phone),
    ]);

    const proposalMessageIds = messages
      .filter((m) => Boolean(m.linked_proposal_id))
      .map((m) => m._id.toString());
    const proposals = await WhatsAppInboxRepository.listProposalsForConversation(
      scope,
      conversationId,
      proposalMessageIds
    );

    return {
      conversation: {
        ...serializeConversation({ ...conv, unread_count: 0 }),
        opt_in_status: contact?.opt_in_status ?? 'unknown',
      },
      messages: messages.map(serializeMessage),
      customerContext,
      linkedProposals: proposals.map((p) => ({
        id: p._id.toString(),
        status: p.status,
        intent: p.intent,
        version: p.version,
        confidence: p.confidence ?? null,
        missing_fields: Array.isArray(p.missing_fields) ? p.missing_fields : [],
        clarification_question: p.clarification_question ?? null,
        rationale: p.rationale ?? '',
        created_at: p.created_at instanceof Date ? p.created_at.toISOString() : '',
      })),
    };
  }

  static async sendInboxMessage(
    scope: TenantScope,
    creds: MetaCredentials & { displayNumber: string },
    input: SendInboxMessageInput,
    onAuthError: (errMsg: string) => Promise<void>
  ) {
    const conv = await WhatsAppInboxRepository.findConversationById(scope, input.conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found.');
    }

    const now = new Date();
    const withinWindow = Boolean(
      conv.last_customer_message_at &&
        now.getTime() - conv.last_customer_message_at.getTime() <= SERVICE_WINDOW_MS
    );

    if (input.type !== 'template' && !withinWindow) {
      throw new ValidationError(
        'Customer service window (24h) has closed. Send an approved WhatsApp template message instead.'
      );
    }

    const correlationId = crypto.randomUUID();
    let sendResult;
    let previewText = input.text || '';
    let mediaRef: WhatsAppMessageDoc['media_ref'] = null;

    try {
      if (input.type === 'template') {
        const templateName = input.templateName || env.WHATSAPP_BILL_TEMPLATE_NAME || 'hello_world';
        sendResult = await MetaWhatsAppAdapter.sendTemplate(
          creds,
          conv.normalized_phone,
          templateName,
          input.languageCode || 'en_US'
        );
        previewText = previewText || `[Template: ${templateName}]`;
      } else if (input.type === 'document' && input.billId) {
        const bill = await WhatsAppInboxRepository.findBillById(scope, input.billId);
        if (!bill) throw new NotFoundError('Bill not found.');
        const company = await WhatsAppInboxRepository.findCompanyByScope(scope);
        const pdfBytes = await BillPdfService.renderBillPdf(bill, company ?? undefined);
        const filename = `${bill.invoice_number || 'invoice'}.pdf`;
        const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(creds, pdfBytes, 'application/pdf', filename);
        sendResult = await MetaWhatsAppAdapter.sendDocument(
          creds,
          conv.normalized_phone,
          mediaId,
          filename,
          input.text || `Invoice ${bill.invoice_number}`
        );
        previewText = input.text || `Sent invoice ${bill.invoice_number}`;
        mediaRef = {
          provider_media_id: mediaId,
          storage_key: null,
          media_status: 'stored',
          mime_type: 'application/pdf',
          filename,
          size_bytes: pdfBytes.length,
        };
      } else {
        if (!input.text?.trim()) {
          throw new ValidationError('Message text is required.');
        }
        sendResult = await MetaWhatsAppAdapter.sendText(creds, conv.normalized_phone, input.text.trim());
        previewText = input.text.trim();
      }

      const { message } = await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: conv._id.toString(),
        provider: 'meta',
        provider_message_id: sendResult.providerMessageId,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: conv.normalized_phone,
        contact_name: conv.display_name ?? null,
        type: input.type,
        text: previewText,
        media_ref: mediaRef,
        bill_id: input.billId ?? null,
        correlation_id: correlationId,
        provider_status: 'sent',
        processing_status: 'processed',
        failure_reason: null,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });

      await WhatsAppInboxRepository.upsertConversation(scope, {
        contactId: conv.contact_id,
        normalizedPhone: conv.normalized_phone,
        lastMessagePreview: previewText,
        lastMessageDirection: 'outbound',
        lastMessageAt: now,
      });

      appMetrics.whatsappMessagesSentTotal += 1;
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.message_created',
        conversationId: conv._id.toString(),
        messageId: message._id.toString(),
      });

      return serializeMessage(message);
    } catch (err: unknown) {
      appMetrics.whatsappMessagesSendFailedTotal += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (err instanceof MetaApiError && err.isAuthError) {
        await onAuthError(errMsg);
      }
      throw err;
    }
  }

  static async downloadAndStoreInboundMedia(
    scope: TenantScope,
    creds: MetaCredentials,
    message: WhatsAppMessageDoc
  ): Promise<void> {
    const providerMediaId = message.media_ref?.provider_media_id;
    if (!providerMediaId) return;

    const maxBytes = (env.WHATSAPP_MEDIA_MAX_MB || 10) * 1024 * 1024;
    try {
      const { buffer, mimeType } = await MetaWhatsAppAdapter.downloadMedia(creds, providerMediaId);
      const cleanMime = mimeType.split(';')[0].trim().toLowerCase();

      if (!ALLOWED_MEDIA_MIME_TYPES.has(cleanMime) || buffer.length > maxBytes) {
        const updatedRef: NonNullable<WhatsAppMessageDoc['media_ref']> = {
          ...message.media_ref,
          mime_type: cleanMime,
          size_bytes: buffer.length,
          media_status: 'flagged_unsupported',
        };
        message.media_ref = updatedRef;
        await WhatsAppInboxRepository.updateMessageFields(scope, message._id.toString(), {
          media_ref: updatedRef,
        });
        return;
      }

      const safeFilename = (message.media_ref?.filename || `media-${providerMediaId}`)
        .replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageKey = `whatsapp-media/${scope.companyId}/${message._id.toString()}-${safeFilename}`;
      await StorageService.save(storageKey, buffer, cleanMime);

      const storedRef: NonNullable<WhatsAppMessageDoc['media_ref']> = {
        ...message.media_ref,
        storage_key: storageKey,
        mime_type: cleanMime,
        filename: safeFilename,
        size_bytes: buffer.length,
        media_status: 'stored',
      };
      message.media_ref = storedRef;
      await WhatsAppInboxRepository.updateMessageFields(scope, message._id.toString(), {
        media_ref: storedRef,
      });
    } catch (err: unknown) {
      logger.warn(
        { err, companyId: scope.companyId, messageId: message._id.toString() },
        'Failed to download inbound WhatsApp media; retained metadata for manual review'
      );
      const failedRef: NonNullable<WhatsAppMessageDoc['media_ref']> = {
        ...message.media_ref,
        media_status: 'failed',
      };
      message.media_ref = failedRef;
      await WhatsAppInboxRepository.updateMessageFields(scope, message._id.toString(), {
        media_ref: failedRef,
      });
    }
  }

  static async getPrivateMedia(scope: TenantScope, messageId: string) {
    const msg = await WhatsAppInboxRepository.findMessageById(scope, messageId);
    if (!msg?.media_ref?.storage_key) {
      throw new NotFoundError('Media attachment not found.');
    }

    const buffer = await StorageService.read(msg.media_ref.storage_key);
    if (!buffer) {
      throw new NotFoundError('Stored media binary not found.');
    }

    return {
      buffer,
      mimeType: msg.media_ref.mime_type || 'application/octet-stream',
      filename: msg.media_ref.filename || `attachment-${msg._id.toString()}`,
    };
  }
}

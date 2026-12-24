import crypto from 'node:crypto';
import {
  normalizePhoneNumber,
  roundPy,
  type WhatsAppAutomationEvent,
} from '@insightloop/shared';
import { env } from '../../config/env.js';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { appMetrics } from '../../utils/metrics.js';
import { wsEvents } from '../../ws/gateway.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { BillsRepository } from '../bills/bills.repository.js';
import { BillPdfService } from '../bills/pdf.service.js';
import { WhatsAppInboxRepository } from './inbox.repository.js';
import { WhatsAppManagementService } from './management.service.js';
import { MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppReceiptPdfService } from './receiptPdf.service.js';
import { WhatsAppRepository } from './whatsapp.repository.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';
import { WhatsAppSuiteRepository } from './whatsappSuite.repository.js';

export interface OutboxDispatchPayload {
  eventKey: WhatsAppAutomationEvent;
  billId?: string;
  invoiceNumber?: string;
  buyerName?: string;
  recipientPhone: string;
  paymentAmount?: number;
  paymentDate?: string;
  paymentNotes?: string;
  orderStatus?: string;
  customNote?: string | null;
  templateName?: string;
  languageCode?: string;
  attachPdf?: boolean;
}

type OutboxQueueHook = (companyId: string, outboxJobId: string) => Promise<boolean>;
let outboxQueueHook: OutboxQueueHook | null = null;

export function registerWhatsAppOutboxQueueHook(hook: OutboxQueueHook | null): void {
  outboxQueueHook = hook;
}

export class WhatsAppAutomationService {
  /**
   * Non-blocking event hook invoked after core ERP commits (bill creation, payment, shipment).
   * Never throws back to the caller so core accounting/invoicing never depends on WhatsApp.
   */
  static async emitBusinessEvent(
    scope: TenantScope,
    eventKey: WhatsAppAutomationEvent,
    payload: Omit<OutboxDispatchPayload, 'eventKey'>
  ): Promise<{ dispatched: boolean; mode?: string; outboxJobId?: string; reason?: string }> {
    try {
      if (!env.WHATSAPP_ENABLED) {
        return { dispatched: false, reason: 'whatsapp_disabled' };
      }

      const conn = await WhatsAppRepository.findConnectionByCompany(scope);
      if (conn?.status !== 'CONNECTED') {
        return { dispatched: false, reason: 'not_connected' };
      }

      const phone = normalizePhoneNumber(payload.recipientPhone);
      if (!phone || phone.length < 10) {
        return { dispatched: false, reason: 'missing_customer_phone' };
      }

      const contact = await WhatsAppInboxRepository.findContactByPhone(scope, phone);
      if (contact?.opt_in_status === 'opted_out') {
        return { dispatched: false, reason: 'customer_opted_out' };
      }

      const rules = await WhatsAppManagementService.listAutomationRules(scope);
      const rule = rules.find((r) => r.event_key === eventKey);
      if (!rule || !rule.enabled || rule.mode === 'disabled') {
        return { dispatched: false, reason: 'automation_disabled' };
      }

      if (rule.mode === 'require_approval') {
        const proposal = await ApprovalsService.createProposal(scope, {
          sourceType: 'business_note',
          sourceId: payload.billId || crypto.randomUUID(),
          sourceChannel: 'website',
          actorLabel: 'WhatsApp Automation',
          originalText: `Automated WhatsApp ${eventKey} for ${payload.buyerName || phone} (${payload.invoiceNumber || ''})`,
          intent: eventKey === 'payment_reminder' ? 'CREATE_REMINDER' : 'BILL_MANAGEMENT',
          confidence: 1,
          rationale: `Automation rule "${eventKey}" requires manual approval before sending WhatsApp message.`,
          operations: payload.billId
            ? [
                {
                  action_id: crypto.randomUUID(),
                  action_code: 'SEND_BILL_WHATSAPP',
                  classification: 'OPERATIONAL_CRUD',
                  bill_id: payload.billId,
                  bill_number: payload.invoiceNumber,
                  buyer_name: payload.buyerName,
                  buyer_phone: phone,
                  notes: payload.customNote ?? undefined,
                },
              ]
            : [],
        });
        return { dispatched: false, mode: 'require_approval', outboxJobId: proposal.id };
      }

      const fullPayload: OutboxDispatchPayload = {
        ...payload,
        eventKey,
        recipientPhone: phone,
        templateName: payload.templateName || rule.template_name,
        languageCode: payload.languageCode || rule.language_code,
        attachPdf: payload.attachPdf ?? rule.attach_pdf,
        customNote: payload.customNote ?? rule.custom_note,
      };

      const job = await WhatsAppSuiteRepository.insertOutboxJob(scope, {
        event_key: eventKey,
        bill_id: payload.billId ?? null,
        conversation_id: null,
        recipient_phone: phone,
        recipient_name: payload.buyerName ?? null,
        status: 'queued',
        attempts: 0,
        max_attempts: 3,
        payload: fullPayload as unknown as Record<string, unknown>,
      });

      const jobId = job._id.toString();
      const queued = outboxQueueHook ? await outboxQueueHook(getScopeCompanyId(scope), jobId) : false;
      if (!queued) {
        setImmediate(() => {
          void this.executeOutboxJob(scope, jobId).catch((err: unknown) => {
            logger.warn({ err, companyId: scope.companyId, jobId }, 'Async outbox WhatsApp dispatch failed');
          });
        });
      }

      return { dispatched: true, mode: 'auto_send', outboxJobId: jobId };
    } catch (err: unknown) {
      logger.warn({ err, companyId: scope.companyId, eventKey }, 'WhatsApp automation hook failed safely');
      return { dispatched: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  static async sendPaymentReminder(
    scope: TenantScope,
    params: { billId: string; phone?: string; customNote?: string; requireApproval?: boolean }
  ) {
    const bill = await BillsRepository.findBillById(scope, params.billId);
    if (!bill) {
      throw new NotFoundError('Bill not found.');
    }
    const phone = normalizePhoneNumber(params.phone || bill.buyer?.phone || '');
    if (!phone) {
      throw new ValidationError('Customer phone number is required to send a payment reminder.');
    }

    const total = Number(bill.grand_total) || 0;
    const paid = roundPy((bill.payments ?? []).reduce((s, p) => s + (Number(p.amount) || 0), 0), 2);
    const balanceDue = roundPy(Math.max(total - paid, 0), 2);

    if (params.requireApproval) {
      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'business_note',
        sourceId: bill._id.toString(),
        sourceChannel: 'website',
        actorLabel: 'WhatsApp Reminder',
        originalText: `Payment reminder for ${bill.buyer?.name || phone} (${bill.invoice_number}): ₹${balanceDue} due`,
        intent: 'CREATE_REMINDER',
        confidence: 1,
        rationale: 'Payment reminder staged for approval.',
        operations: [
          {
            action_id: crypto.randomUUID(),
            action_code: 'SEND_BILL_WHATSAPP',
            classification: 'OPERATIONAL_CRUD',
            bill_id: bill._id.toString(),
            bill_number: bill.invoice_number ?? '',
            buyer_name: bill.buyer?.name ?? '',
            buyer_phone: phone,
            amount: balanceDue,
            notes: params.customNote,
          },
        ],
      });
      return { status: 'pending_approval', proposalId: proposal.id };
    }

    const job = await WhatsAppSuiteRepository.insertOutboxJob(scope, {
      event_key: 'payment_reminder',
      bill_id: bill._id.toString(),
      conversation_id: null,
      recipient_phone: phone,
      recipient_name: bill.buyer?.name ?? null,
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'payment_reminder',
        billId: bill._id.toString(),
        invoiceNumber: bill.invoice_number ?? '',
        buyerName: bill.buyer?.name ?? 'Customer',
        recipientPhone: phone,
        customNote: params.customNote ?? null,
      },
    });
    const completed = await this.executeOutboxJob(scope, job._id.toString());
    return {
      status: completed.status,
      outboxJobId: completed._id.toString(),
      providerMessageId: completed.provider_message_id ?? null,
      messageId: completed.message_id ?? null,
    };
  }

  static async retryOutboxJob(scope: TenantScope, jobId: string) {
    const existing = await WhatsAppSuiteRepository.findOutboxJobById(scope, jobId);
    if (!existing) {
      throw new NotFoundError('Outbox job not found.');
    }
    return this.executeOutboxJob(scope, jobId);
  }

  static async executeOutboxJob(scope: TenantScope, jobId: string) {
    const job = await WhatsAppSuiteRepository.findOutboxJobById(scope, jobId);
    if (!job) {
      throw new NotFoundError('Outbox job not found.');
    }

    await WhatsAppSuiteRepository.updateOutboxJob(scope, jobId, {
      status: 'processing',
      attempts: job.attempts + 1,
      last_error: null,
    });

    const payload = job.payload as unknown as OutboxDispatchPayload;
    const creds = await WhatsAppFoundationService.getActiveMetaCredentials(scope);
    const company = await AuthRepository.findCompany({ company_id: scope.companyId });
    const companyName = company?.name || 'InsightLoop Business';
    const phone = normalizePhoneNumber(job.recipient_phone);

    try {
      const contact = await WhatsAppInboxRepository.findContactByPhone(scope, phone);
      if (contact?.opt_in_status === 'opted_out') {
        const cancelled = await WhatsAppSuiteRepository.updateOutboxJob(scope, jobId, {
          status: 'cancelled',
          last_error: 'Recipient has opted out of WhatsApp notifications.',
        });
        return cancelled ?? job;
      }

      const now = new Date();
      let providerMessageId: string | null = null;
      let messageText = '';
      let messageType: 'text' | 'template' | 'document' = 'text';
      let mediaRef: {
        provider_media_id?: string | null;
        storage_key?: string | null;
        media_status?: 'pending' | 'stored' | 'flagged_unsupported' | 'failed';
        mime_type?: string | null;
        filename?: string | null;
        size_bytes?: number | null;
      } | null = null;

      const convRes = await WhatsAppFoundationService.ensureContactAndConversation(scope, {
        phone,
        displayName: payload.buyerName ?? job.recipient_name ?? null,
        preview: `Automated ${job.event_key} notification`,
        direction: 'outbound',
        timestamp: now,
        hasCustomerMatch: true,
      });

      const conv = await WhatsAppInboxRepository.findConversationById(scope, convRes.conversationId);
      const windowOpen = Boolean(
        conv?.last_customer_message_at && now.getTime() - conv.last_customer_message_at.getTime() <= 24 * 60 * 60 * 1000
      );

      if (
        (job.event_key === 'invoice_created' || job.event_key === 'invoice_converted_pakka') &&
        payload.billId
      ) {
        const bill = await BillsRepository.findBillById(scope, payload.billId);
        if (!bill) throw new NotFoundError('Referenced bill no longer exists.');
        const pdfBytes = await BillPdfService.renderBillPdf(bill, company ?? undefined);
        const filename = `${bill.invoice_number || 'invoice'}.pdf`;
        const sendRes = await WhatsAppFoundationService.sendBillDocumentForCompany(scope, {
          billId: bill._id.toString(),
          invoiceNumber: bill.invoice_number || 'invoice',
          companyName,
          buyerName: bill.buyer?.name ?? '',
          toPhone: phone,
          pdfBytes,
          filename,
          template: windowOpen ? 'document' : payload.templateName,
          languageCode: payload.languageCode,
        });
        await WhatsAppSuiteRepository.incrementTemplateUsage(
          scope,
          payload.templateName || env.WHATSAPP_BILL_TEMPLATE_NAME,
          payload.languageCode || 'en_US'
        );
        const updated = await WhatsAppSuiteRepository.updateOutboxJob(scope, jobId, {
          status: 'sent',
          conversation_id: sendRes.conversationId,
          provider_message_id: sendRes.providerMessageId,
          message_id: sendRes.messageId,
          completed_at: new Date(),
          last_error: null,
        });
        return updated ?? job;
      }

      if (job.event_key === 'payment_received' && payload.billId) {
        const bill = await BillsRepository.findBillById(scope, payload.billId);
        if (!bill) throw new NotFoundError('Referenced bill no longer exists.');
        const total = Number(bill.grand_total) || 0;
        const paid = roundPy((bill.payments ?? []).reduce((s, p) => s + (Number(p.amount) || 0), 0), 2);
        const balanceDue = roundPy(Math.max(total - paid, 0), 2);
        const payAmt = Number(payload.paymentAmount) || 0;

        messageText = `Hello ${bill.buyer?.name || 'Customer'},\n\nThank you! ${companyName} has received your payment of ₹${payAmt.toLocaleString('en-IN')} for Invoice ${bill.invoice_number}.\nRemaining balance: ₹${balanceDue.toLocaleString('en-IN')}.`;

        if (payload.attachPdf !== false) {
          const receiptPdf = await WhatsAppReceiptPdfService.renderPaymentReceiptPdf({
            company: company ?? undefined,
            bill,
            paymentAmount: payAmt,
            paymentDate: payload.paymentDate || now.toISOString(),
            paymentNotes: payload.paymentNotes,
            totalPaid: paid,
            balanceDue,
            receiptNumber: `RCPT-${bill.invoice_number || 'BILL'}-${Date.now().toString().slice(-4)}`,
          });
          const filename = `Receipt-${bill.invoice_number || 'payment'}.pdf`;
          const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(creds, receiptPdf, 'application/pdf', filename);
          if (windowOpen) {
            const docRes = await MetaWhatsAppAdapter.sendDocument(creds, phone, mediaId, filename, messageText);
            providerMessageId = docRes.providerMessageId;
            messageType = 'document';
          } else {
            const tplName = payload.templateName || 'payment_receipt';
            const tplRes = await MetaWhatsAppAdapter.sendTemplate(
              creds,
              phone,
              tplName,
              payload.languageCode || 'en_US',
              [
                { type: 'header', parameters: [{ type: 'document', document: { id: mediaId, filename } }] },
                {
                  type: 'body',
                  parameters: [
                    { type: 'text', text: bill.invoice_number || '' },
                    { type: 'text', text: `₹${payAmt.toLocaleString('en-IN')}` },
                  ],
                },
              ]
            );
            providerMessageId = tplRes.providerMessageId;
            messageType = 'template';
            await WhatsAppSuiteRepository.incrementTemplateUsage(scope, tplName, payload.languageCode || 'en_US');
          }
          mediaRef = {
            provider_media_id: mediaId,
            storage_key: null,
            media_status: 'stored',
            mime_type: 'application/pdf',
            filename,
            size_bytes: receiptPdf.length,
          };
        } else {
          const sendRes = windowOpen
            ? await MetaWhatsAppAdapter.sendText(creds, phone, messageText)
            : await MetaWhatsAppAdapter.sendTemplate(
                creds,
                phone,
                payload.templateName || 'payment_receipt',
                payload.languageCode || 'en_US'
              );
          providerMessageId = sendRes.providerMessageId;
          messageType = windowOpen ? 'text' : 'template';
        }
      } else if (job.event_key === 'payment_reminder' && payload.billId) {
        const bill = await BillsRepository.findBillById(scope, payload.billId);
        if (!bill) throw new NotFoundError('Referenced bill no longer exists.');
        const total = Number(bill.grand_total) || 0;
        const paid = roundPy((bill.payments ?? []).reduce((s, p) => s + (Number(p.amount) || 0), 0), 2);
        const balanceDue = roundPy(Math.max(total - paid, 0), 2);
        messageText = `Hello ${bill.buyer?.name || 'Customer'},\n\nGentle payment reminder from ${companyName}.\nInvoice: ${bill.invoice_number}\nBalance Due: ₹${balanceDue.toLocaleString('en-IN')}${payload.customNote ? `\nNote: ${payload.customNote}` : ''}\n\nThank you for your business!`;
        if (windowOpen) {
          const sendRes = await MetaWhatsAppAdapter.sendText(creds, phone, messageText);
          providerMessageId = sendRes.providerMessageId;
          messageType = 'text';
        } else {
          const tplName = payload.templateName || 'payment_reminder';
          const sendRes = await MetaWhatsAppAdapter.sendTemplate(
            creds,
            phone,
            tplName,
            payload.languageCode || 'en_US',
            [
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: bill.buyer?.name || 'Customer' },
                  { type: 'text', text: bill.invoice_number || '' },
                  { type: 'text', text: `₹${balanceDue.toLocaleString('en-IN')}` },
                ],
              },
            ]
          );
          providerMessageId = sendRes.providerMessageId;
          messageType = 'template';
          await WhatsAppSuiteRepository.incrementTemplateUsage(scope, tplName, payload.languageCode || 'en_US');
        }
      } else {
        // Order status / dispatch updates
        const inv = payload.invoiceNumber || payload.billId || '';
        const statusStr = (payload.orderStatus || job.event_key.replace('order_', '')).replaceAll('_', ' ');
        messageText = `Hello ${payload.buyerName || 'Customer'},\n\nUpdate from ${companyName} on your order ${inv}: Status is now *${statusStr}*.${payload.customNote ? `\n${payload.customNote}` : ''}`;
        if (windowOpen) {
          const sendRes = await MetaWhatsAppAdapter.sendText(creds, phone, messageText);
          providerMessageId = sendRes.providerMessageId;
          messageType = 'text';
        } else {
          const tplName = payload.templateName || 'order_update';
          const sendRes = await MetaWhatsAppAdapter.sendTemplate(
            creds,
            phone,
            tplName,
            payload.languageCode || 'en_US',
            [
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: inv },
                  { type: 'text', text: statusStr },
                ],
              },
            ]
          );
          providerMessageId = sendRes.providerMessageId;
          messageType = 'template';
          await WhatsAppSuiteRepository.incrementTemplateUsage(scope, tplName, payload.languageCode || 'en_US');
        }
      }

      const { message } = await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: convRes.conversationId,
        provider: 'meta',
        provider_message_id: providerMessageId,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: phone,
        contact_name: payload.buyerName ?? null,
        type: messageType,
        text: messageText,
        media_ref: mediaRef,
        bill_id: payload.billId ?? null,
        correlation_id: crypto.randomUUID(),
        provider_status: 'sent',
        processing_status: 'processed',
        failure_reason: null,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });

      appMetrics.whatsappMessagesSentTotal += 1;
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.message_created',
        conversationId: convRes.conversationId,
        billId: payload.billId ?? null,
        messageId: message._id.toString(),
      });

      const completed = await WhatsAppSuiteRepository.updateOutboxJob(scope, jobId, {
        status: 'sent',
        conversation_id: convRes.conversationId,
        provider_message_id: providerMessageId,
        message_id: message._id.toString(),
        completed_at: new Date(),
        last_error: null,
      });
      return completed ?? job;
    } catch (err: unknown) {
      appMetrics.whatsappMessagesSendFailedTotal += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      const failed = await WhatsAppSuiteRepository.updateOutboxJob(scope, jobId, {
        status: 'failed',
        last_error: errMsg,
      });
      logger.warn({ err, companyId: scope.companyId, jobId }, 'WhatsApp outbox job execution failed');
      return failed ?? job;
    }
  }
}

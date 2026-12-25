import crypto from 'node:crypto';
import {
  normalizePhoneNumber,
  type WhatsAppConnectInput,
  type WhatsAppConnectionStatus,
  type WhatsAppTestSendInput,
} from '@insightloop/shared';
import { env } from '../../config/env.js';
import type { TenantScope } from '../../types/tenant.js';
import {
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { decryptSecret, encryptSecret } from '../../utils/tokenCrypto.js';
import { MetaApiError, MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppRepository, type WhatsAppConnectionDoc, type WhatsAppMessageDoc } from './whatsapp.repository.js';
import { WhatsAppSuiteRepository } from './whatsappSuite.repository.js';
import { isPgErrorCode } from '../../db/pg/compat.js';
import { WhatsAppInboxRepository } from './inbox.repository.js';
import { WhatsAppInboxService } from './inbox.service.js';
import { wsEvents } from '../../ws/gateway.js';
import { appMetrics } from '../../utils/metrics.js';
import {
  enqueueWhatsAppMediaJob,
  enqueueWhatsAppMessageJob,
  isQueueSystemEnabled,
} from '../../queues/queue.config.js';

type PostIngestMessageHook = (
  scope: TenantScope,
  message: WhatsAppMessageDoc,
  connectionDisplayNumber: string
) => Promise<void>;

let postIngestHook: PostIngestMessageHook | null = null;

export function registerWhatsAppPostIngestHook(hook: PostIngestMessageHook | null): void {
  postIngestHook = hook;
}

function toConnectionStatusDto(doc: WhatsAppConnectionDoc | null): WhatsAppConnectionStatus {
  const featureStatus = env.WHATSAPP_ENABLED ? ('available' as const) : ('in_development' as const);
  const embeddedSignupEnabled = Boolean(
    env.META_APP_ID?.trim() && env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() && env.META_APP_SECRET?.trim()
  );
  if (!doc) {
    return {
      connected: false,
      feature_status: featureStatus,
      provider: 'meta',
      onboarding_mode: null,
      status: 'NOT_CONNECTED',
      waba_id: null,
      phone_number_id: null,
      display_number: null,
      permissions: [],
      token_configured: false,
      connected_by: null,
      last_webhook_at: null,
      last_send_at: null,
      last_receive_at: null,
      last_error: null,
      updated_at: null,
      verified_name: null,
      quality_rating: null,
      messaging_limit_tier: null,
      is_official_business_account: false,
      coexistence_status: null,
      business_profile: null,
      embedded_signup_enabled: embeddedSignupEnabled,
    };
  }

  return {
    connected: doc.status === 'CONNECTED',
    feature_status: doc.status === 'CONNECTED' ? 'available' : featureStatus,
    provider: doc.provider,
    onboarding_mode: doc.onboarding_mode,
    status: doc.status,
    waba_id: doc.waba_id,
    phone_number_id: doc.phone_number_id,
    display_number: doc.display_number,
    permissions: Array.isArray(doc.permissions) ? doc.permissions : [],
    token_configured: Boolean(doc.encrypted_access_token),
    connected_by: doc.connected_by ?? null,
    last_webhook_at: doc.last_webhook_at ? doc.last_webhook_at.toISOString() : null,
    last_send_at: doc.last_send_at ? doc.last_send_at.toISOString() : null,
    last_receive_at: doc.last_receive_at ? doc.last_receive_at.toISOString() : null,
    last_error: doc.last_error ?? null,
    updated_at: doc.updated_at ? doc.updated_at.toISOString() : null,
    verified_name: doc.verified_name ?? null,
    quality_rating: doc.quality_rating ?? null,
    messaging_limit_tier: doc.messaging_limit_tier ?? null,
    is_official_business_account: Boolean(doc.is_official_business_account),
    coexistence_status: doc.coexistence_status ?? null,
    business_profile: doc.business_profile ?? null,
    embedded_signup_enabled: embeddedSignupEnabled,
  };
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class WhatsAppFoundationService {
  static assertFeatureAvailable(): void {
    if (!env.WHATSAPP_ENABLED && env.NODE_ENV !== 'test' && !process.env.VITEST) {
      throw new ServiceUnavailableError(
        'WhatsApp integration is currently in development and disabled. Please download invoice PDFs to share manually.',
        'WHATSAPP_IN_DEVELOPMENT'
      );
    }
  }

  static async getConnectionStatus(scope: TenantScope): Promise<WhatsAppConnectionStatus> {
    const doc = await WhatsAppRepository.findConnectionByCompany(scope);
    return toConnectionStatusDto(doc);
  }

  static async connect(
    scope: TenantScope,
    userEmail: string,
    input: WhatsAppConnectInput
  ): Promise<WhatsAppConnectionStatus> {
    const encryptedToken = encryptSecret(input.access_token);
    const normalizedDisplay = normalizePhoneNumber(input.display_number) || input.display_number.trim();

    try {
      const saved = await WhatsAppRepository.upsertConnection(scope, {
        provider: input.provider,
        onboarding_mode: input.onboarding_mode,
        waba_id: input.waba_id.trim(),
        phone_number_id: input.phone_number_id.trim(),
        display_number: normalizedDisplay,
        encrypted_access_token: encryptedToken,
        permissions: input.permissions ?? [],
        status: 'CONNECTED',
        connected_by: userEmail,
        last_error: null,
      });

      if (env.NODE_ENV !== 'test' && !process.env.VITEST) {
        try {
          await MetaWhatsAppAdapter.subscribeAppToWaba(
            saved.waba_id,
            input.access_token,
            env.META_GRAPH_API_VERSION
          );
        } catch (subErr: unknown) {
          logger.warn(
            { err: subErr, companyId: scope.companyId, wabaId: saved.waba_id },
            'Manual WhatsApp connect could not auto-subscribe WABA webhooks'
          );
        }
      }

      logger.info(
        {
          companyId: scope.companyId,
          provider: saved.provider,
          onboardingMode: saved.onboarding_mode,
          phoneNumberId: saved.phone_number_id,
          connectedBy: userEmail,
        },
        'WhatsApp business connection configured'
      );

      return toConnectionStatusDto(saved);
    } catch (err: unknown) {
      const isDupKey =
        (err as { code?: number })?.code === 11000 ||
        isPgErrorCode(err, '23505') ||
        /E11000|duplicate key/i.test((err as Error)?.message || '');
      if (isDupKey) {
        throw new ConflictError(
          'This WhatsApp Phone Number ID is already connected to another company workspace.'
        );
      }
      throw err;
    }
  }

  static async disconnect(scope: TenantScope, userEmail: string): Promise<WhatsAppConnectionStatus> {
    const existing = await WhatsAppRepository.findConnectionByCompany(scope);
    if (!existing) {
      return toConnectionStatusDto(null);
    }

    const updated = await WhatsAppRepository.updateConnectionFields(scope, {
      status: 'DISCONNECTED',
      encrypted_access_token: '',
      last_error: null,
    });

    logger.info(
      { companyId: scope.companyId, disconnectedBy: userEmail, phoneNumberId: existing.phone_number_id },
      'WhatsApp business connection disconnected cleanly (historical records retained)'
    );

    return toConnectionStatusDto(updated);
  }

  static async getActiveMetaCredentials(scope: TenantScope): Promise<{
    phoneNumberId: string;
    accessToken: string;
    apiVersion: string;
    displayNumber: string;
  }> {
    const conn = await WhatsAppRepository.findConnectionByCompany(scope);
    if (!conn || conn.status === 'NOT_CONNECTED' || conn.status === 'DISCONNECTED') {
      throw new ValidationError('WhatsApp account is not connected for this company.');
    }
    if (conn.status === 'REAUTH_REQUIRED') {
      throw new ValidationError('WhatsApp access token expired or was revoked. Reconnect your account.');
    }
    if (conn.status !== 'CONNECTED' && conn.status !== 'DEGRADED') {
      throw new ValidationError(`WhatsApp connection is currently in "${conn.status}" state.`);
    }
    if (!conn.encrypted_access_token) {
      throw new ValidationError('WhatsApp credentials are missing. Please reconnect your account.');
    }

    const accessToken = decryptSecret(conn.encrypted_access_token);
    return {
      phoneNumberId: conn.phone_number_id,
      accessToken,
      apiVersion: env.META_GRAPH_API_VERSION,
      displayNumber: conn.display_number,
    };
  }

  static async ensureContactAndConversation(
    scope: TenantScope,
    params: {
      phone: string;
      displayName?: string | null;
      preview: string;
      direction: 'inbound' | 'outbound' | 'owner_echo';
      timestamp: Date;
      incrementUnread?: boolean;
      hasCustomerMatch?: boolean;
    }
  ): Promise<{ contactId: string; conversationId: string; normalizedPhone: string }> {
    const normalizedPhone = normalizePhoneNumber(params.phone);
    const contact = await WhatsAppInboxRepository.upsertContact(scope, {
      normalizedPhone,
      displayName: params.displayName ?? undefined,
    });
    const conversation = await WhatsAppInboxRepository.upsertConversation(scope, {
      contactId: contact._id.toString(),
      normalizedPhone,
      displayName: params.displayName ?? contact.display_name ?? null,
      lastMessagePreview: params.preview,
      lastMessageDirection: params.direction,
      lastMessageAt: params.timestamp,
      isInboundCustomer: params.direction === 'inbound',
      incrementUnread: Boolean(params.incrementUnread),
      hasCustomerMatch: params.hasCustomerMatch,
    });
    return {
      contactId: contact._id.toString(),
      conversationId: conversation._id.toString(),
      normalizedPhone,
    };
  }

  static async sendBillDocumentForCompany(
    scope: TenantScope,
    params: {
      billId: string;
      invoiceNumber: string;
      companyName?: string | null;
      buyerName?: string | null;
      toPhone: string;
      pdfBytes: Buffer;
      filename: string;
      template?: string;
      languageCode?: string;
    }
  ): Promise<{
    detail: string;
    messageId: string;
    providerMessageId: string | null;
    status: string;
    billId: string;
    conversationId: string;
    correlationId: string;
    whatsapp_response: unknown;
  }> {
    const creds = await this.getActiveMetaCredentials(scope);
    const toPhone = normalizePhoneNumber(params.toPhone);
    if (!toPhone) {
      throw new ValidationError('Valid recipient phone number is required.');
    }

    const now = new Date();
    const correlationId = crypto.randomUUID();
    const preview = `Sent invoice ${params.invoiceNumber} (${params.filename})`;
    const { conversationId } = await this.ensureContactAndConversation(scope, {
      phone: toPhone,
      displayName: params.buyerName ?? null,
      preview,
      direction: 'outbound',
      timestamp: now,
      hasCustomerMatch: true,
    });

    try {
      const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(
        creds,
        params.pdfBytes,
        'application/pdf',
        params.filename
      );

      const requestedTemplate = (params.template || '').trim();
      const lowerRequested = requestedTemplate.toLowerCase();
      const explicitDocumentMode = lowerRequested === 'document';
      const defaultEnvTemplate = env.WHATSAPP_BILL_TEMPLATE_NAME.trim();
      const languageCode = (params.languageCode || env.WHATSAPP_BILL_TEMPLATE_LANGUAGE).trim();

      let syncedTemplates: Awaited<ReturnType<typeof WhatsAppSuiteRepository.listTemplates>> = [];
      try {
        syncedTemplates = await WhatsAppSuiteRepository.listTemplates(scope);
      } catch {
        // SILENT-FALLBACK-REASON: Template lookup is optional; proceed with document fallback if unavailable
      }

      const approvedDefaultTemplate = !requestedTemplate
        ? syncedTemplates.find(
            (t) => t.name === defaultEnvTemplate && t.status === 'APPROVED'
          )
        : undefined;

      const templateName =
        requestedTemplate && !explicitDocumentMode
          ? requestedTemplate
          : approvedDefaultTemplate?.name || 'document';
      const useDirectDocument = explicitDocumentMode || (!requestedTemplate && !approvedDefaultTemplate);

      const sendAsDirectDocument = () =>
        MetaWhatsAppAdapter.sendDocument(
          creds,
          toPhone,
          mediaId,
          params.filename,
          `Invoice ${params.invoiceNumber}`
        );

      const buildTemplateComponents = (tplName: string, langCode: string): Record<string, unknown>[] => {
        const matched = syncedTemplates.find(
          (t) => t.name === tplName && (!langCode || t.language === langCode)
        );
        if (!matched || !Array.isArray(matched.components) || matched.components.length === 0) {
          const bodyParameters: { type: 'text'; text: string }[] = [
            { type: 'text', text: params.invoiceNumber },
          ];
          if (env.WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR) {
            bodyParameters.push({ type: 'text', text: params.companyName || '' });
          }
          return [
            {
              type: 'header',
              parameters: [{ type: 'document', document: { id: mediaId, filename: params.filename } }],
            },
            {
              type: 'body',
              parameters: bodyParameters,
            },
          ];
        }

        const components: Record<string, unknown>[] = [];
        const headerComp = matched.components.find(
          (c) => String(c.type || '').toUpperCase() === 'HEADER'
        );
        if (headerComp && String(headerComp.format || '').toUpperCase() === 'DOCUMENT') {
          components.push({
            type: 'header',
            parameters: [{ type: 'document', document: { id: mediaId, filename: params.filename } }],
          });
        }
        const bodyComp = matched.components.find(
          (c) => String(c.type || '').toUpperCase() === 'BODY'
        );
        const bodyText = typeof bodyComp?.text === 'string' ? bodyComp.text : '';
        const placeholders = new Set(bodyText.match(/\{\{\d+\}\}/g) || []);
        if (placeholders.size > 0) {
          const values = [
            params.invoiceNumber,
            params.companyName || params.buyerName || '',
            params.buyerName || '',
          ];
          const bodyParameters = Array.from({ length: placeholders.size }, (_, idx) => ({
            type: 'text' as const,
            text: values[idx] ?? params.invoiceNumber,
          }));
          components.push({ type: 'body', parameters: bodyParameters });
        }
        return components;
      };

      let sendResult;
      let sentAsDocument = useDirectDocument;
      if (useDirectDocument) {
        sendResult = await sendAsDirectDocument();
      } else {
        try {
          const effectiveLang =
            syncedTemplates.find((t) => t.name === templateName)?.language || languageCode;
          sendResult = await MetaWhatsAppAdapter.sendTemplate(
            creds,
            toPhone,
            templateName,
            effectiveLang,
            buildTemplateComponents(templateName, effectiveLang)
          );
        } catch (tplErr: unknown) {
          if (
            tplErr instanceof MetaApiError &&
            tplErr.graphCode === 132001 &&
            (!requestedTemplate || lowerRequested === 'invoice')
          ) {
            sentAsDocument = true;
            sendResult = await sendAsDirectDocument();
          } else {
            throw tplErr;
          }
        }
      }

      const { message } = await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: sendResult.providerMessageId,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: toPhone,
        contact_name: params.buyerName ?? null,
        type: sentAsDocument ? 'document' : 'template',
        text: preview,
        media_ref: {
          provider_media_id: mediaId,
          storage_key: null,
          media_status: 'stored',
          mime_type: 'application/pdf',
          filename: params.filename,
          size_bytes: params.pdfBytes.length,
        },
        bill_id: params.billId,
        correlation_id: correlationId,
        provider_status: 'sent',
        processing_status: 'processed',
        failure_reason: null,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });

      await WhatsAppRepository.updateConnectionFields(scope, {
        status: 'CONNECTED',
        last_send_at: now,
        last_error: null,
      });

      appMetrics.whatsappMessagesSentTotal += 1;
      wsEvents.emit('whatsapp.event', {
        companyId: scope.companyId,
        type: 'whatsapp.message_created',
        conversationId,
        billId: params.billId,
        messageId: message._id.toString(),
        status: message.provider_status,
      });

      return {
        detail: 'Bill sent via WhatsApp.',
        messageId: message._id.toString(),
        providerMessageId: sendResult.providerMessageId,
        status: message.provider_status,
        billId: params.billId,
        conversationId,
        correlationId,
        whatsapp_response: sendResult.rawResponse,
      };
    } catch (err: unknown) {
      appMetrics.whatsappMessagesSendFailedTotal += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedMsgType =
        (params.template || '').trim().toLowerCase() === 'document' || !(params.template || '').trim()
          ? 'document'
          : 'template';
      await WhatsAppRepository.insertMessageIdempotent(scope, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: null,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: toPhone,
        contact_name: params.buyerName ?? null,
        type: failedMsgType,
        text: preview,
        bill_id: params.billId,
        correlation_id: correlationId,
        provider_status: 'failed',
        processing_status: 'failed',
        failure_reason: errMsg,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });

      if (err instanceof MetaApiError && err.isAuthError) {
        await WhatsAppRepository.updateConnectionFields(scope, {
          status: 'REAUTH_REQUIRED',
          last_error: errMsg,
        });
      } else {
        await WhatsAppRepository.updateConnectionFields(scope, {
          last_error: errMsg,
        });
      }
      throw err;
    }
  }

  static async sendTestMessage(scope: TenantScope, input: WhatsAppTestSendInput) {
    const creds = await this.getActiveMetaCredentials(scope);
    const toPhone = normalizePhoneNumber(input.to_phone);
    if (!toPhone) {
      throw new ValidationError('Valid recipient phone number is required.');
    }

    const correlationId = crypto.randomUUID();
    const now = new Date();

    try {
      const sendResult =
        input.mode === 'template'
          ? await MetaWhatsAppAdapter.sendTemplate(
              creds,
              toPhone,
              input.template_name || 'hello_world',
              input.language_code || 'en_US'
            )
          : await MetaWhatsAppAdapter.sendText(
              creds,
              toPhone,
              input.text || 'InsightLoop WhatsApp connection test message'
            );

      const { message } = await WhatsAppRepository.insertMessageIdempotent(scope, {
        provider: 'meta',
        provider_message_id: sendResult.providerMessageId,
        direction: 'outbound',
        from_phone: creds.displayNumber,
        to_phone: toPhone,
        type: input.mode === 'template' ? 'template' : 'text',
        text: input.mode === 'template' ? `[Template: ${input.template_name || 'hello_world'}]` : input.text ?? '',
        bill_id: null,
        correlation_id: correlationId,
        provider_status: 'sent',
        processing_status: 'processed',
        failure_reason: null,
        timestamp: now,
        created_at: now,
        updated_at: now,
      });

      await WhatsAppRepository.updateConnectionFields(scope, {
        status: 'CONNECTED',
        last_send_at: now,
        last_error: null,
      });

      return {
        messageId: message._id.toString(),
        providerMessageId: sendResult.providerMessageId,
        status: message.provider_status,
        correlationId,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (err instanceof MetaApiError && err.isAuthError) {
        await WhatsAppRepository.updateConnectionFields(scope, {
          status: 'REAUTH_REQUIRED',
          last_error: errMsg,
        });
      } else {
        await WhatsAppRepository.updateConnectionFields(scope, {
          last_error: errMsg,
        });
      }
      throw err;
    }
  }

  static verifyWebhookChallenge(query: Record<string, unknown>): string {
    const mode = typeof query['hub.mode'] === 'string' ? query['hub.mode'] : '';
    const token = typeof query['hub.verify_token'] === 'string' ? query['hub.verify_token'] : '';
    const challenge = typeof query['hub.challenge'] === 'string' ? query['hub.challenge'] : '';

    const expectedToken = (env.META_WEBHOOK_VERIFY_TOKEN || '').trim();
    if (!expectedToken) {
      throw new ForbiddenError('WhatsApp webhook verification token is not configured on the server.');
    }

    if (mode !== 'subscribe' || !challenge || !timingSafeEqualString(token, expectedToken)) {
      throw new ForbiddenError('Invalid WhatsApp webhook verification token.');
    }

    return challenge;
  }

  static async ingestWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    payload: unknown
  ): Promise<{
    received: boolean;
    duplicate: boolean;
    processedMessages: number;
    processedStatuses: number;
    quarantinedEvents: number;
  }> {
    const appSecret = (env.META_APP_SECRET || '').trim();
    if (!appSecret) {
      throw new UnauthorizedError('META_APP_SECRET is not configured on the server.');
    }

    const bodyBuffer = rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    if (!MetaWhatsAppAdapter.verifySignature(bodyBuffer, signatureHeader, appSecret)) {
      throw new UnauthorizedError('Invalid X-Hub-Signature-256 webhook signature.');
    }

    const eventKey = crypto.createHash('sha256').update(bodyBuffer).digest('hex');
    const entries = MetaWhatsAppAdapter.parseWebhook(payload);
    const firstEntry = entries[0];

    const { inserted, event } = await WhatsAppRepository.insertWebhookEventIdempotent({
      company_id: null,
      provider: 'meta',
      event_key: eventKey,
      event_type: firstEntry?.field ?? 'unknown',
      phone_number_id: firstEntry?.phoneNumberId ?? null,
      waba_id: firstEntry?.wabaId ?? null,
      processing_state: 'pending',
      retries: 0,
      safe_diagnostic: null,
      received_at: new Date(),
    });

    if (!inserted) {
      return {
        received: true,
        duplicate: true,
        processedMessages: 0,
        processedStatuses: 0,
        quarantinedEvents: 0,
      };
    }

    let processedMessages = 0;
    let processedStatuses = 0;
    let quarantinedEvents = 0;
    let resolvedCompanyId: string | null = null;

    appMetrics.whatsappWebhooksTotal += 1;

    for (const entry of entries) {
      const connection = entry.phoneNumberId
        ? await WhatsAppRepository.findActiveConnectionByPhoneNumberId('meta', entry.phoneNumberId)
        : null;

      if (!connection) {
        quarantinedEvents += 1;
        logger.warn(
          {
            eventId: event._id.toString(),
            phoneNumberId: entry.phoneNumberId,
            wabaId: entry.wabaId,
            field: entry.field,
          },
          'Quarantined WhatsApp webhook event for unknown or inactive phone_number_id'
        );
        continue;
      }

      const scope: TenantScope = { companyId: connection.company_id };
      resolvedCompanyId = connection.company_id;
      const now = new Date();

      let mediaCreds: { phoneNumberId: string; accessToken: string; apiVersion: string } | null = null;
      if (connection.encrypted_access_token) {
        try {
          mediaCreds = {
            phoneNumberId: connection.phone_number_id,
            accessToken: decryptSecret(connection.encrypted_access_token),
            apiVersion: env.META_GRAPH_API_VERSION,
          };
        } catch {
          // SILENT-FALLBACK-REASON: Missing or unconfigured decrypt key keeps message persistence working without media fetch
        }
      }

      for (const msg of entry.messages) {
        const peerPhone = msg.direction === 'owner_echo' ? msg.toPhone : msg.fromPhone;
        const preview =
          msg.text ||
          (msg.filename ? `[Media: ${msg.filename}]` : `[${msg.type}]`);

        let hasCustomerMatch = false;
        let resolvedCustomerName = msg.contactName ?? null;
        try {
          const customerCtx = await WhatsAppInboxService.findCustomerContext(scope, peerPhone);
          hasCustomerMatch = customerCtx.hasCustomerMatch;
          if (!resolvedCustomerName && customerCtx.customerName) {
            resolvedCustomerName = customerCtx.customerName;
          }
        } catch {
          // SILENT-FALLBACK-REASON: Customer context match is non-fatal during webhook message persistence
        }

        const { conversationId } = await this.ensureContactAndConversation(scope, {
          phone: peerPhone,
          displayName: resolvedCustomerName,
          preview,
          direction: msg.direction,
          timestamp: msg.timestamp,
          incrementUnread: msg.direction === 'inbound',
          hasCustomerMatch,
        });

        const { inserted: msgInserted, message: storedMsg } = await WhatsAppRepository.insertMessageIdempotent(scope, {
          conversation_id: conversationId,
          provider: 'meta',
          provider_message_id: msg.providerMessageId,
          direction: msg.direction,
          from_phone: msg.fromPhone,
          to_phone: msg.toPhone || connection.display_number,
          contact_name: resolvedCustomerName,
          type: msg.type,
          text: msg.text,
          media_ref: msg.mediaId
            ? {
                provider_media_id: msg.mediaId,
                storage_key: null,
                media_status: 'pending',
                mime_type: msg.mimeType,
                filename: msg.filename,
                size_bytes: null,
              }
            : null,
          bill_id: null,
          correlation_id: null,
          provider_status: 'received',
          processing_status: postIngestHook ? 'pending' : 'processed',
          failure_reason: null,
          timestamp: msg.timestamp,
          created_at: now,
          updated_at: now,
        });

        if (msgInserted) {
          processedMessages += 1;
          wsEvents.emit('whatsapp.event', {
            companyId: scope.companyId,
            type: 'whatsapp.message_received',
            conversationId,
            messageId: storedMsg._id.toString(),
          });

          if (isQueueSystemEnabled()) {
            const tenantCompanyId = scope.companyId ?? connection.company_id;
            if (msg.mediaId && mediaCreds) {
              await enqueueWhatsAppMediaJob({
                companyId: tenantCompanyId,
                messageId: storedMsg._id.toString(),
                creds: mediaCreds,
              });
            }
            if (postIngestHook) {
              await enqueueWhatsAppMessageJob({
                companyId: tenantCompanyId,
                messageId: storedMsg._id.toString(),
                conversationId,
                connectionDisplayNumber: connection.display_number,
              });
            }
          } else {
            if (msg.mediaId && mediaCreds) {
              await WhatsAppInboxService.downloadAndStoreInboundMedia(scope, mediaCreds, storedMsg);
            }
            if (postIngestHook) {
              setImmediate(() => {
                void postIngestHook?.(scope, storedMsg, connection.display_number).catch((hookErr: unknown) => {
                  logger.error(
                    { err: hookErr, companyId: scope.companyId, messageId: storedMsg._id.toString() },
                    'Async post-ingest AI processing failed'
                  );
                });
              });
            }
          }
        }
      }

      let sawAuthError = false;
      let authErrReason: string | null = null;

      for (const st of entry.statuses) {
        const updated = await WhatsAppRepository.updateMessageStatus(
          scope,
          'meta',
          st.providerMessageId,
          st.status,
          st.errorMessage
        );
        if (updated) {
          processedStatuses += 1;
          wsEvents.emit('whatsapp.event', {
            companyId: scope.companyId,
            type: 'whatsapp.message_status',
            conversationId: updated.conversation_id ?? null,
            messageId: updated._id.toString(),
            status: st.status,
          });
        }
        if (st.isAuthError) {
          sawAuthError = true;
          authErrReason = st.errorMessage ?? 'Meta authorization/token error reported in webhook status';
        }
      }

      await WhatsAppRepository.updateConnectionFields(scope, {
        last_webhook_at: now,
        ...(entry.messages.length > 0 ? { last_receive_at: now } : {}),
        ...(sawAuthError ? { status: 'REAUTH_REQUIRED', last_error: authErrReason } : {}),
      });
    }

    if (quarantinedEvents > 0 && !resolvedCompanyId) {
      await WhatsAppRepository.updateWebhookEventState(
        event._id,
        'quarantined_unknown_tenant',
        'No active company connection matches phone_number_id'
      );
    } else {
      await WhatsAppRepository.updateWebhookEventState(event._id, 'processed', null);
    }

    return {
      received: true,
      duplicate: false,
      processedMessages,
      processedStatuses,
      quarantinedEvents,
    };
  }
}

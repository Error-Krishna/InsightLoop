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
  UnauthorizedError,
  ValidationError,
} from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { decryptSecret, encryptSecret } from '../../utils/tokenCrypto.js';
import { MetaApiError, MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppRepository, type WhatsAppConnectionDoc } from './whatsapp.repository.js';

function toConnectionStatusDto(doc: WhatsAppConnectionDoc | null): WhatsAppConnectionStatus {
  if (!doc) {
    return {
      connected: false,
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
    };
  }

  return {
    connected: doc.status === 'CONNECTED',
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
  };
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class WhatsAppFoundationService {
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

      for (const msg of entry.messages) {
        const { inserted: msgInserted } = await WhatsAppRepository.insertMessageIdempotent(scope, {
          provider: 'meta',
          provider_message_id: msg.providerMessageId,
          direction: msg.direction,
          from_phone: msg.fromPhone,
          to_phone: msg.toPhone || connection.display_number,
          contact_name: msg.contactName,
          type: msg.type,
          text: msg.text,
          media_ref: msg.mediaId
            ? {
                provider_media_id: msg.mediaId,
                mime_type: msg.mimeType,
                filename: msg.filename,
              }
            : null,
          bill_id: null,
          correlation_id: null,
          provider_status: 'received',
          processing_status: 'processed',
          failure_reason: null,
          timestamp: msg.timestamp,
          created_at: now,
          updated_at: now,
        });
        if (msgInserted) {
          processedMessages += 1;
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

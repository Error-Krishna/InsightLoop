import { ObjectId } from 'mongodb';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgWhatsAppRepository } from '../../db/pg/notebookAndWhatsapp.pg.js';
import type { TenantScope } from '../../types/tenant.js';
import type {
  WhatsAppBusinessProfile,
  WhatsAppConnectionState,
  WhatsAppMessageDirection,
  WhatsAppMessageIntent,
  WhatsAppMessageType,
  WhatsAppOnboardingMode,
  WhatsAppProcessingStatus,
  WhatsAppProvider,
  WhatsAppProviderStatus,
} from '@insightloop/shared';

export interface WhatsAppConnectionDoc {
  _id: ObjectId;
  company_id: string;
  provider: WhatsAppProvider;
  onboarding_mode: WhatsAppOnboardingMode;
  waba_id: string;
  phone_number_id: string;
  display_number: string;
  encrypted_access_token: string;
  permissions: string[];
  status: WhatsAppConnectionState;
  connected_by: string;
  last_webhook_at?: Date | null;
  last_send_at?: Date | null;
  last_receive_at?: Date | null;
  last_error?: string | null;
  verified_name?: string | null;
  quality_rating?: string | null;
  messaging_limit_tier?: string | null;
  is_official_business_account?: boolean;
  coexistence_status?: string | null;
  business_profile?: WhatsAppBusinessProfile | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppWebhookEventDoc {
  _id: ObjectId;
  company_id: string | null;
  provider: WhatsAppProvider;
  event_key: string;
  event_type: string;
  phone_number_id: string | null;
  waba_id: string | null;
  processing_state: WhatsAppProcessingStatus;
  retries: number;
  safe_diagnostic?: string | null;
  received_at: Date;
  processed_at?: Date | null;
}

export interface WhatsAppMessageDoc {
  _id: ObjectId;
  company_id: string;
  conversation_id?: string | null;
  provider: WhatsAppProvider;
  provider_message_id: string | null;
  direction: WhatsAppMessageDirection;
  from_phone: string;
  to_phone: string;
  contact_name?: string | null;
  type: WhatsAppMessageType;
  text?: string | null;
  media_ref?: {
    provider_media_id?: string | null;
    storage_key?: string | null;
    media_status?: 'pending' | 'stored' | 'flagged_unsupported' | 'failed';
    mime_type?: string | null;
    filename?: string | null;
    size_bytes?: number | null;
    transcript?: string | null;
    extracted_summary?: string | null;
  } | null;
  bill_id?: string | null;
  correlation_id?: string | null;
  provider_status: WhatsAppProviderStatus;
  processing_status: WhatsAppProcessingStatus;
  failure_reason?: string | null;
  ai_classification?: {
    intent: WhatsAppMessageIntent;
    confidence: number;
    reason: string;
    classified_at: Date;
    error?: string | null;
  } | null;
  linked_proposal_id?: string | null;
  linked_note_id?: string | null;
  timestamp: Date;
  created_at: Date;
  updated_at: Date;
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    (err as { code?: number })?.code === 11000 ||
    /E11000|duplicate key/i.test((err as Error)?.message || '')
  );
}

class MongoWhatsAppRepository {
  static async findConnectionByCompany(scope: TenantScope): Promise<WhatsAppConnectionDoc | null> {
    const col = getCollection<WhatsAppConnectionDoc>('whatsapp_connections');
    return col.findOne({ company_id: scope.companyId });
  }

  /**
   * Resolves a verified Meta webhook phone_number_id to its owning company connection.
   * Only active/non-disconnected connections are eligible for tenant routing.
   */
  static async findActiveConnectionByPhoneNumberId(
    provider: WhatsAppProvider,
    phoneNumberId: string
  ): Promise<WhatsAppConnectionDoc | null> {
    if (!phoneNumberId) return null;
    const col = getCollection<WhatsAppConnectionDoc>('whatsapp_connections');
    return col.findOne({
      provider,
      phone_number_id: phoneNumberId,
      status: { $in: ['CONNECTED', 'PENDING_SETUP', 'DEGRADED', 'REAUTH_REQUIRED'] },
    });
  }

  static async upsertConnection(
    scope: TenantScope,
    data: Omit<WhatsAppConnectionDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppConnectionDoc> {
    const col = getCollection<WhatsAppConnectionDoc>('whatsapp_connections');
    const now = new Date();
    const updated = await col.findOneAndUpdate(
      { company_id: scope.companyId },
      {
        $set: {
          ...data,
          company_id: scope.companyId,
          updated_at: now,
        },
        $setOnInsert: {
          created_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return updated!;
  }

  static async updateConnectionFields(
    scope: TenantScope,
    update: Partial<Omit<WhatsAppConnectionDoc, '_id' | 'company_id'>>
  ): Promise<WhatsAppConnectionDoc | null> {
    const col = getCollection<WhatsAppConnectionDoc>('whatsapp_connections');
    return col.findOneAndUpdate(
      { company_id: scope.companyId },
      {
        $set: {
          ...update,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
  }

  static async insertWebhookEventIdempotent(
    doc: Omit<WhatsAppWebhookEventDoc, '_id'>
  ): Promise<{ inserted: boolean; event: WhatsAppWebhookEventDoc }> {
    const col = getCollection<WhatsAppWebhookEventDoc>('whatsapp_webhook_events');
    const fullDoc = doc as WhatsAppWebhookEventDoc;
    try {
      const res = await col.insertOne(fullDoc);
      return { inserted: true, event: { ...fullDoc, _id: res.insertedId } };
    } catch (err: unknown) {
      if (isDuplicateKeyError(err)) {
        const existing = await col.findOne({ event_key: doc.event_key });
        if (existing) {
          return { inserted: false, event: existing };
        }
      }
      throw err;
    }
  }

  static async updateWebhookEventState(
    id: ObjectId,
    state: WhatsAppProcessingStatus,
    safeDiagnostic?: string | null
  ): Promise<void> {
    const col = getCollection<WhatsAppWebhookEventDoc>('whatsapp_webhook_events');
    await col.updateOne(
      { _id: id },
      {
        $set: {
          processing_state: state,
          ...(safeDiagnostic !== undefined ? { safe_diagnostic: safeDiagnostic } : {}),
          processed_at: new Date(),
        },
      }
    );
  }

  static async findQuarantinedWebhookEvents(limit = 50): Promise<WhatsAppWebhookEventDoc[]> {
    const col = getCollection<WhatsAppWebhookEventDoc>('whatsapp_webhook_events');
    return col
      .find({ company_id: null, processing_state: 'quarantined_unknown_tenant' })
      .sort({ received_at: -1 })
      .limit(limit)
      .toArray();
  }

  static async insertMessageIdempotent(
    scope: TenantScope,
    doc: Omit<WhatsAppMessageDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; message: WhatsAppMessageDoc }> {
    const col = getCollection<WhatsAppMessageDoc>('whatsapp_messages');
    const fullDoc = { ...doc, company_id: scope.companyId } as WhatsAppMessageDoc;
    try {
      const res = await col.insertOne(fullDoc);
      return { inserted: true, message: { ...fullDoc, _id: res.insertedId } };
    } catch (err: unknown) {
      if (isDuplicateKeyError(err) && doc.provider_message_id) {
        const existing = await col.findOne({
          company_id: scope.companyId,
          provider: doc.provider,
          provider_message_id: doc.provider_message_id,
        });
        if (existing) {
          return { inserted: false, message: existing };
        }
      }
      throw err;
    }
  }

  static async findMessageByProviderId(
    scope: TenantScope,
    provider: WhatsAppProvider,
    providerMessageId: string
  ): Promise<WhatsAppMessageDoc | null> {
    const col = getCollection<WhatsAppMessageDoc>('whatsapp_messages');
    return col.findOne({
      company_id: scope.companyId,
      provider,
      provider_message_id: providerMessageId,
    });
  }

  static async updateMessageStatus(
    scope: TenantScope,
    provider: WhatsAppProvider,
    providerMessageId: string,
    status: WhatsAppProviderStatus,
    failureReason?: string | null
  ): Promise<WhatsAppMessageDoc | null> {
    const col = getCollection<WhatsAppMessageDoc>('whatsapp_messages');
    return col.findOneAndUpdate(
      {
        company_id: scope.companyId,
        provider,
        provider_message_id: providerMessageId,
      },
      {
        $set: {
          provider_status: status,
          ...(failureReason !== undefined ? { failure_reason: failureReason } : {}),
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
  }

  static async listMessages(scope: TenantScope, limit = 50): Promise<WhatsAppMessageDoc[]> {
    const col = getCollection<WhatsAppMessageDoc>('whatsapp_messages');
    return col
      .find({ company_id: scope.companyId })
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();
  }
}

export const WhatsAppRepository = createModuleRepoProxy(
  'whatsapp',
  MongoWhatsAppRepository,
  PgWhatsAppRepository
);

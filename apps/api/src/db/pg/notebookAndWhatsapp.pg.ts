import crypto from 'node:crypto';
import type {
  NoteChannel,
  NoteIntent,
  NoteInterpretationStatus,
  WhatsAppConnectionState,
  WhatsAppMessageDirection,
  WhatsAppMessageIntent,
  WhatsAppMessageType,
  WhatsAppOnboardingMode,
  WhatsAppProcessingStatus,
  WhatsAppProvider,
  WhatsAppProviderStatus,
} from '@insightloop/shared';
import type { WhatsAppAdminSessionContext } from '../schema/comms.js';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { ObjectId } from 'mongodb';
import type { BusinessActionProposalDoc } from '../../modules/approvals/approvals.repository.js';
import type { BillDoc } from '../../modules/bills/bills.repository.js';
import type { InventoryItemDoc } from '../../modules/inventory/inventory.repository.js';
import type { BusinessNoteDoc } from '../../modules/notebook/notebook.repository.js';
import type {
  ConversationFilterOptions,
  WhatsAppContactDoc,
  WhatsAppConversationDoc,
} from '../../modules/whatsapp/inbox.repository.js';
import type {
  WhatsAppConnectionDoc,
  WhatsAppMessageDoc,
  WhatsAppWebhookEventDoc,
} from '../../modules/whatsapp/whatsapp.repository.js';
import type { PayRecordDoc, WorkerDoc } from '../../modules/workers/workers.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { fromNumeric } from '../../utils/decimal.js';
import { deterministicPgUuid, resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withSystemBypassRls, withTenantPgSession } from '../postgres.js';
import {
  businessActionProposals,
  businessNotes,
  inventoryItems,
  whatsappConnections,
  whatsappContacts,
  whatsappConversations,
  whatsappMessages,
  whatsappWebhookEvents,
  workers,
} from '../schema/index.js';
import { buildIdMatchFilter, idToString, toIdLike } from './compat.js';
import { PgAuthRepository } from './tenants.pg.js';
import { PgBillsRepository } from './bills.pg.js';
import { PgWorkersRepository } from './workers.pg.js';

function mapNoteRow(row: typeof businessNotes.$inferSelect, legacyCompanyId: string): BusinessNoteDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    original_text: row.originalText,
    channel: row.channel as NoteChannel,
    author_email: row.authorEmail,
    source_message_id: row.sourceMessageId ?? null,
    source_phone: row.sourcePhone ?? null,
    interpretation_version: row.interpretationVersion,
    interpretation_status: row.interpretationStatus as NoteInterpretationStatus,
    ai_intent: (row.aiIntent as NoteIntent | null) ?? null,
    ai_confidence: row.aiConfidence != null ? fromNumeric(row.aiConfidence) : null,
    ai_rationale: row.aiRationale ?? null,
    clarification_question: row.clarificationQuestion ?? null,
    error_message: row.errorMessage ?? null,
    proposal_ids: row.proposalIds,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapConnectionRow(row: typeof whatsappConnections.$inferSelect, legacyCompanyId: string): WhatsAppConnectionDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    provider: row.provider as WhatsAppProvider,
    onboarding_mode: row.onboardingMode as WhatsAppOnboardingMode,
    waba_id: row.wabaId,
    phone_number_id: row.phoneNumberId,
    display_number: row.displayNumber,
    encrypted_access_token: row.encryptedAccessToken,
    permissions: row.permissions,
    status: row.status as WhatsAppConnectionState,
    connected_by: row.connectedBy,
    last_webhook_at: row.lastWebhookAt ?? null,
    last_send_at: row.lastSendAt ?? null,
    last_receive_at: row.lastReceiveAt ?? null,
    last_error: row.lastError ?? null,
    verified_name: row.verifiedName ?? null,
    quality_rating: row.qualityRating ?? null,
    messaging_limit_tier: row.messagingLimitTier ?? null,
    is_official_business_account: row.isOfficialBusinessAccount,
    coexistence_status: row.coexistenceStatus ?? null,
    business_profile: row.businessProfile ?? null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapMessageRow(row: typeof whatsappMessages.$inferSelect, legacyCompanyId: string): WhatsAppMessageDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    conversation_id: row.conversationId ?? null,
    provider: row.provider as WhatsAppProvider,
    provider_message_id: row.providerMessageId ?? null,
    direction: row.direction as WhatsAppMessageDirection,
    from_phone: row.fromPhone,
    to_phone: row.toPhone,
    contact_name: row.contactName ?? null,
    type: row.type as WhatsAppMessageType,
    text: row.textBody ?? null,
    media_ref: row.mediaRef ?? null,
    bill_id: row.billId ?? null,
    correlation_id: row.correlationId ?? null,
    provider_status: row.providerStatus as WhatsAppProviderStatus,
    processing_status: row.processingStatus as WhatsAppProcessingStatus,
    failure_reason: row.failureReason ?? null,
    ai_classification: row.aiClassification
      ? {
          intent: row.aiClassification.intent as WhatsAppMessageIntent,
          confidence: row.aiClassification.confidence,
          reason: row.aiClassification.reason,
          classified_at: new Date(row.aiClassification.classified_at),
          error: row.aiClassification.error ?? null,
        }
      : null,
    linked_proposal_id: row.linkedProposalId ?? null,
    linked_note_id: row.linkedNoteId ?? null,
    timestamp: row.messageTimestamp,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapContactRow(row: typeof whatsappContacts.$inferSelect, legacyCompanyId: string): WhatsAppContactDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    normalized_phone: row.normalizedPhone,
    display_name: row.displayName ?? null,
    linked_customer_name: row.linkedCustomerName ?? null,
    linked_worker_id: row.linkedWorkerId ?? null,
    opt_in_status: (row.optInStatus as WhatsAppContactDoc['opt_in_status']) ?? undefined,
    opt_in_source: row.optInSource ?? null,
    opt_in_at: row.optInAt ?? null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapConversationRow(row: typeof whatsappConversations.$inferSelect, legacyCompanyId: string): WhatsAppConversationDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    contact_id: row.contactId,
    normalized_phone: row.normalizedPhone,
    display_name: row.displayName ?? null,
    last_message_preview: row.lastMessagePreview,
    last_message_direction: row.lastMessageDirection,
    last_message_at: row.lastMessageAt,
    last_customer_message_at: row.lastCustomerMessageAt ?? null,
    last_intent: (row.lastIntent as WhatsAppMessageIntent | null) ?? null,
    last_processing_status: (row.lastProcessingStatus as WhatsAppProcessingStatus | null) ?? null,
    unread_count: row.unreadCount,
    has_customer_match: row.hasCustomerMatch,
    status: row.status as 'open' | 'archived',
    automation_paused: row.automationPaused,
    paused_by: row.pausedBy ?? null,
    paused_at: row.pausedAt ?? null,
    assigned_to: row.assignedTo ?? null,
    needs_human: row.needsHuman,
    is_admin_thread: row.isAdminThread,
    admin_session_context: row.adminSessionContext ?? null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export class PgNotebookRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async insertNote(scope: TenantScope, doc: Omit<BusinessNoteDoc, '_id' | 'company_id'>): Promise<BusinessNoteDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(businessNotes)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          originalText: doc.original_text,
          channel: doc.channel,
          authorEmail: doc.author_email,
          sourceMessageId: doc.source_message_id ?? null,
          sourcePhone: doc.source_phone ?? null,
          interpretationVersion: doc.interpretation_version ?? 0,
          interpretationStatus: doc.interpretation_status,
          aiIntent: doc.ai_intent ?? null,
          aiConfidence: doc.ai_confidence != null ? doc.ai_confidence.toFixed(4) : null,
          aiRationale: doc.ai_rationale ?? null,
          clarificationQuestion: doc.clarification_question ?? null,
          errorMessage: doc.error_message ?? null,
          proposalIds: doc.proposal_ids ?? [],
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning()
    );
    return mapNoteRow(inserted, legacyCompanyId);
  }

  static async findNoteById(scope: TenantScope, id: string): Promise<BusinessNoteDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(businessNotes)
        .where(and(eq(businessNotes.companyId, companyUuid), buildIdMatchFilter(businessNotes.id, businessNotes.legacyMongoId, id)))
        .limit(1)
    );
    return rows[0] ? mapNoteRow(rows[0], legacyCompanyId) : null;
  }

  static async listNotes(
    scope: TenantScope,
    filters: { channel?: string; status?: string; intent?: string; search?: string; limit?: number } = {}
  ): Promise<BusinessNoteDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(businessNotes.companyId, companyUuid)];
      if (filters.channel) clauses.push(eq(businessNotes.channel, filters.channel));
      if (filters.status) clauses.push(eq(businessNotes.interpretationStatus, filters.status));
      if (filters.intent) clauses.push(eq(businessNotes.aiIntent, filters.intent));
      if (filters.search?.trim()) {
        clauses.push(ilike(businessNotes.originalText, `%${filters.search.trim()}%`));
      }
      return tx
        .select()
        .from(businessNotes)
        .where(and(...clauses))
        .orderBy(desc(businessNotes.createdAt))
        .limit(filters.limit ?? 100);
    });
    return rows.map((r) => mapNoteRow(r, legacyCompanyId));
  }

  static async updateInterpretation(
    scope: TenantScope,
    id: string,
    update: Partial<Omit<BusinessNoteDoc, '_id' | 'company_id' | 'original_text' | 'channel' | 'created_at'>>
  ): Promise<BusinessNoteDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(businessNotes)
        .set({
          ...(update.interpretation_status !== undefined ? { interpretationStatus: update.interpretation_status } : {}),
          ...(update.ai_intent !== undefined ? { aiIntent: update.ai_intent } : {}),
          ...(update.ai_confidence !== undefined
            ? { aiConfidence: update.ai_confidence != null ? update.ai_confidence.toFixed(4) : null }
            : {}),
          ...(update.ai_rationale !== undefined ? { aiRationale: update.ai_rationale } : {}),
          ...(update.clarification_question !== undefined ? { clarificationQuestion: update.clarification_question } : {}),
          ...(update.error_message !== undefined ? { errorMessage: update.error_message } : {}),
          ...(update.proposal_ids !== undefined ? { proposalIds: update.proposal_ids } : {}),
          interpretationVersion: sql`${businessNotes.interpretationVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(businessNotes.companyId, companyUuid), buildIdMatchFilter(businessNotes.id, businessNotes.legacyMongoId, id)))
        .returning()
    );
    return rows[0] ? mapNoteRow(rows[0], legacyCompanyId) : null;
  }
}

export class PgEntityResolverRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async findMatchingBills(scope: TenantScope, orFilters: Record<string, unknown>[]): Promise<BillDoc[]> {
    const allBills = await PgBillsRepository.findBills(scope);
    if (orFilters.length === 0) return allBills.slice(0, 25);

    const patterns: RegExp[] = [];
    const substrings: string[] = [];
    const exactInvoices = new Set<string>();
    for (const clause of orFilters) {
      for (const val of Object.values(clause)) {
        if (val && typeof val === 'object' && '$regex' in val) {
          const rawRx = (val as { $regex?: unknown }).$regex;
          if (rawRx instanceof RegExp) {
            patterns.push(rawRx);
          } else if (typeof rawRx === 'string' && rawRx.length > 0) {
            substrings.push(rawRx.toLowerCase());
          }
        } else if (typeof val === 'string') {
          exactInvoices.add(val.toLowerCase());
        }
      }
    }
    return allBills
      .filter((b) => {
        if (b.invoice_number && exactInvoices.has(b.invoice_number.toLowerCase())) return true;
        if (
          substrings.some(
            (s) =>
              b.buyer?.name?.toLowerCase().includes(s) ||
              b.buyer?.phone?.toLowerCase().includes(s) ||
              b.invoice_number?.toLowerCase().includes(s)
          )
        ) {
          return true;
        }
        return patterns.some(
          (rx) =>
            (b.buyer?.name && rx.test(b.buyer.name)) ||
            (b.buyer?.phone && rx.test(b.buyer.phone)) ||
            (b.invoice_number && rx.test(b.invoice_number))
        );
      })
      .slice(0, 25);
  }

  static async findMatchingProducts(scope: TenantScope, namePattern: RegExp): Promise<InventoryItemDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const pattern = `%${namePattern.source.replace(/^\^|\$$/g, '').replace(/\\(.)/g, '$1')}%`;
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(inventoryItems)
        .where(and(eq(inventoryItems.companyId, companyUuid), ilike(inventoryItems.name, pattern)))
        .limit(5)
    );
    return rows.map((row) => ({
      _id: toIdLike(row.id, row.legacyMongoId),
      company_id: legacyCompanyId,
      type: row.type,
      name: row.name,
      unit: row.unit ?? undefined,
      selling_price: fromNumeric(row.sellingPrice),
      cost_price: fromNumeric(row.costPrice),
      quantity: fromNumeric(row.quantity),
      reorder_level: fromNumeric(row.reorderLevel),
      warehouse_id: row.warehouseId ?? null,
      image_url: row.imageUrl ?? null,
      sku: row.sku,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }

  static async findMatchingWorkers(scope: TenantScope, namePattern: RegExp): Promise<WorkerDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const pattern = `%${namePattern.source.replace(/^\^|\$$/g, '').replace(/\\(.)/g, '$1')}%`;
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(workers)
        .where(and(eq(workers.companyId, companyUuid), ilike(workers.name, pattern)))
        .limit(5)
    );
    return rows.map((row) => ({
      _id: toIdLike(row.id, row.legacyMongoId),
      company_id: legacyCompanyId,
      name: row.name,
      age: row.age ?? null,
      address: row.address ?? undefined,
      phone: row.phone ?? undefined,
      image_url: row.imageUrl ?? null,
      joining_date: row.joiningDate ?? undefined,
      is_active: row.isActive,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }

  static async findOpenPayRecordsByWorker(scope: TenantScope, workerId: ObjectId | string): Promise<PayRecordDoc[]> {
    const payments = await PgWorkersRepository.findPaymentsByWorker(scope, idToString(workerId));
    return payments.filter((p) => !p.paid).slice(0, 10);
  }
}

export class PgWhatsAppRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async findConnectionByCompany(scope: TenantScope): Promise<WhatsAppConnectionDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx.select().from(whatsappConnections).where(eq(whatsappConnections.companyId, companyUuid)).limit(1)
    );
    return rows[0] ? mapConnectionRow(rows[0], legacyCompanyId) : null;
  }

  static async findActiveConnectionByPhoneNumberId(
    provider: WhatsAppProvider,
    phoneNumberId: string
  ): Promise<WhatsAppConnectionDoc | null> {
    if (!phoneNumberId) return null;
    const result = await withSystemBypassRls(async (tx) => {
      const rows = await tx
        .select()
        .from(whatsappConnections)
        .where(
          and(
            eq(whatsappConnections.provider, provider),
            eq(whatsappConnections.phoneNumberId, phoneNumberId),
            inArray(whatsappConnections.status, ['CONNECTED', 'PENDING_SETUP', 'DEGRADED', 'REAUTH_REQUIRED'])
          )
        )
        .limit(1);
      if (!rows[0]) return null;
      const comp = await PgAuthRepository.findCompany({ _id: rows[0].companyId });
      return mapConnectionRow(rows[0], comp?.company_id ?? rows[0].companyId);
    });
    return result;
  }

  static async upsertConnection(
    scope: TenantScope,
    data: Omit<WhatsAppConnectionDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppConnectionDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappConnections)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          provider: data.provider,
          onboardingMode: data.onboarding_mode,
          wabaId: data.waba_id,
          phoneNumberId: data.phone_number_id,
          displayNumber: data.display_number,
          encryptedAccessToken: data.encrypted_access_token,
          permissions: data.permissions,
          status: data.status,
          connectedBy: data.connected_by,
          lastWebhookAt: data.last_webhook_at ?? null,
          lastSendAt: data.last_send_at ?? null,
          lastReceiveAt: data.last_receive_at ?? null,
          lastError: data.last_error ?? null,
          verifiedName: data.verified_name ?? null,
          qualityRating: data.quality_rating ?? null,
          messagingLimitTier: data.messaging_limit_tier ?? null,
          isOfficialBusinessAccount: data.is_official_business_account ?? false,
          coexistenceStatus: data.coexistence_status ?? null,
          businessProfile: data.business_profile ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: whatsappConnections.companyId,
          set: {
            provider: data.provider,
            onboardingMode: data.onboarding_mode,
            wabaId: data.waba_id,
            phoneNumberId: data.phone_number_id,
            displayNumber: data.display_number,
            encryptedAccessToken: data.encrypted_access_token,
            permissions: data.permissions,
            status: data.status,
            connectedBy: data.connected_by,
            lastError: data.last_error ?? null,
            ...(data.verified_name !== undefined ? { verifiedName: data.verified_name } : {}),
            ...(data.quality_rating !== undefined ? { qualityRating: data.quality_rating } : {}),
            ...(data.messaging_limit_tier !== undefined ? { messagingLimitTier: data.messaging_limit_tier } : {}),
            ...(data.is_official_business_account !== undefined
              ? { isOfficialBusinessAccount: data.is_official_business_account }
              : {}),
            ...(data.coexistence_status !== undefined ? { coexistenceStatus: data.coexistence_status } : {}),
            ...(data.business_profile !== undefined ? { businessProfile: data.business_profile } : {}),
            updatedAt: now,
          },
        })
        .returning()
    );
    return mapConnectionRow(row, legacyCompanyId);
  }

  static async updateConnectionFields(
    scope: TenantScope,
    update: Partial<Omit<WhatsAppConnectionDoc, '_id' | 'company_id'>>
  ): Promise<WhatsAppConnectionDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappConnections)
        .set({
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.encrypted_access_token !== undefined
            ? { encryptedAccessToken: update.encrypted_access_token }
            : {}),
          ...(update.last_webhook_at !== undefined ? { lastWebhookAt: update.last_webhook_at } : {}),
          ...(update.last_send_at !== undefined ? { lastSendAt: update.last_send_at } : {}),
          ...(update.last_receive_at !== undefined ? { lastReceiveAt: update.last_receive_at } : {}),
          ...(update.last_error !== undefined ? { lastError: update.last_error } : {}),
          ...(update.verified_name !== undefined ? { verifiedName: update.verified_name } : {}),
          ...(update.quality_rating !== undefined ? { qualityRating: update.quality_rating } : {}),
          ...(update.messaging_limit_tier !== undefined ? { messagingLimitTier: update.messaging_limit_tier } : {}),
          ...(update.is_official_business_account !== undefined
            ? { isOfficialBusinessAccount: update.is_official_business_account }
            : {}),
          ...(update.coexistence_status !== undefined ? { coexistenceStatus: update.coexistence_status } : {}),
          ...(update.business_profile !== undefined ? { businessProfile: update.business_profile } : {}),
          updatedAt: new Date(),
        })
        .where(eq(whatsappConnections.companyId, companyUuid))
        .returning()
    );
    return rows[0] ? mapConnectionRow(rows[0], legacyCompanyId) : null;
  }

  static async insertWebhookEventIdempotent(
    doc: Omit<WhatsAppWebhookEventDoc, '_id'>
  ): Promise<{ inserted: boolean; event: WhatsAppWebhookEventDoc }> {
    const companyUuid = doc.company_id ? await resolveCompanyPgUuid(doc.company_id) : null;
    return withSystemBypassRls(async (tx) => {
      const existing = await tx
        .select()
        .from(whatsappWebhookEvents)
        .where(eq(whatsappWebhookEvents.eventKey, doc.event_key))
        .limit(1);
      if (existing[0]) {
        return {
          inserted: false,
          event: {
            _id: toIdLike(existing[0].id, existing[0].legacyMongoId),
            company_id: doc.company_id,
            provider: existing[0].provider as WhatsAppProvider,
            event_key: existing[0].eventKey,
            event_type: existing[0].eventType,
            phone_number_id: existing[0].phoneNumberId ?? null,
            waba_id: existing[0].wabaId ?? null,
            processing_state: existing[0].processingState as WhatsAppProcessingStatus,
            retries: existing[0].retries,
            safe_diagnostic: existing[0].safeDiagnostic ?? null,
            received_at: existing[0].receivedAt,
            processed_at: existing[0].processedAt ?? null,
          },
        };
      }
      const [inserted] = await tx
        .insert(whatsappWebhookEvents)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          provider: doc.provider,
          eventKey: doc.event_key,
          eventType: doc.event_type,
          phoneNumberId: doc.phone_number_id ?? null,
          wabaId: doc.waba_id ?? null,
          processingState: doc.processing_state,
          retries: doc.retries ?? 0,
          safeDiagnostic: doc.safe_diagnostic ?? null,
          receivedAt: doc.received_at instanceof Date ? doc.received_at : new Date(),
          processedAt: doc.processed_at ?? null,
        })
        .returning();
      return {
        inserted: true,
        event: {
          _id: toIdLike(inserted.id),
          company_id: doc.company_id,
          provider: inserted.provider as WhatsAppProvider,
          event_key: inserted.eventKey,
          event_type: inserted.eventType,
          phone_number_id: inserted.phoneNumberId ?? null,
          waba_id: inserted.wabaId ?? null,
          processing_state: inserted.processingState as WhatsAppProcessingStatus,
          retries: inserted.retries,
          safe_diagnostic: inserted.safeDiagnostic ?? null,
          received_at: inserted.receivedAt,
          processed_at: inserted.processedAt ?? null,
        },
      };
    });
  }

  static async updateWebhookEventState(
    id: ObjectId | string,
    state: WhatsAppProcessingStatus,
    safeDiagnostic?: string | null
  ): Promise<void> {
    await withSystemBypassRls(async (tx) => {
      await tx
        .update(whatsappWebhookEvents)
        .set({
          processingState: state,
          ...(safeDiagnostic !== undefined ? { safeDiagnostic } : {}),
          processedAt: new Date(),
        })
        .where(buildIdMatchFilter(whatsappWebhookEvents.id, whatsappWebhookEvents.legacyMongoId, id));
    });
  }

  static async findQuarantinedWebhookEvents(limit = 50): Promise<WhatsAppWebhookEventDoc[]> {
    const rows = await withSystemBypassRls((tx) =>
      tx
        .select()
        .from(whatsappWebhookEvents)
        .where(
          and(
            isNull(whatsappWebhookEvents.companyId),
            eq(whatsappWebhookEvents.processingState, 'quarantined_unknown_tenant')
          )
        )
        .orderBy(desc(whatsappWebhookEvents.receivedAt))
        .limit(limit)
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      company_id: null,
      provider: r.provider as WhatsAppProvider,
      event_key: r.eventKey,
      event_type: r.eventType,
      phone_number_id: r.phoneNumberId ?? null,
      waba_id: r.wabaId ?? null,
      processing_state: r.processingState as WhatsAppProcessingStatus,
      retries: r.retries,
      safe_diagnostic: r.safeDiagnostic ?? null,
      received_at: r.receivedAt,
      processed_at: r.processedAt ?? null,
    }));
  }

  static async insertMessageIdempotent(
    scope: TenantScope,
    doc: Omit<WhatsAppMessageDoc, '_id' | 'company_id'>
  ): Promise<{ inserted: boolean; message: WhatsAppMessageDoc }> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const convUuid = doc.conversation_id ? await resolveMigratedEntityUuid('whatsapp_conversations', doc.conversation_id) : null;
    const billUuid = doc.bill_id ? await resolveMigratedEntityUuid('bills', doc.bill_id) : null;

    return withTenantPgSession(companyUuid, async (tx) => {
      if (doc.provider_message_id) {
        const existing = await tx
          .select()
          .from(whatsappMessages)
          .where(
            and(
              eq(whatsappMessages.companyId, companyUuid),
              eq(whatsappMessages.provider, doc.provider),
              eq(whatsappMessages.providerMessageId, doc.provider_message_id)
            )
          )
          .limit(1);
        if (existing[0]) {
          return { inserted: false, message: mapMessageRow(existing[0], legacyCompanyId) };
        }
      }

      const [inserted] = await tx
        .insert(whatsappMessages)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          conversationId: convUuid,
          provider: doc.provider,
          providerMessageId: doc.provider_message_id ?? null,
          direction: doc.direction,
          fromPhone: doc.from_phone,
          toPhone: doc.to_phone,
          contactName: doc.contact_name ?? null,
          type: doc.type,
          textBody: doc.text ?? null,
          mediaRef: doc.media_ref ?? null,
          billId: billUuid,
          correlationId: doc.correlation_id ?? null,
          providerStatus: doc.provider_status,
          processingStatus: doc.processing_status,
          failureReason: doc.failure_reason ?? null,
          aiClassification: doc.ai_classification
            ? {
                intent: doc.ai_classification.intent,
                confidence: doc.ai_classification.confidence,
                reason: doc.ai_classification.reason,
                classified_at: doc.ai_classification.classified_at.toISOString(),
                error: doc.ai_classification.error ?? null,
              }
            : null,
          linkedProposalId: doc.linked_proposal_id
            ? await resolveMigratedEntityUuid('business_action_proposals', doc.linked_proposal_id)
            : null,
          linkedNoteId: doc.linked_note_id
            ? deterministicPgUuid('business_notes', doc.linked_note_id)
            : null,
          messageTimestamp: doc.timestamp instanceof Date ? doc.timestamp : new Date(),
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning();

      return { inserted: true, message: mapMessageRow(inserted, legacyCompanyId) };
    });
  }

  static async findMessageByProviderId(
    scope: TenantScope,
    provider: WhatsAppProvider,
    providerMessageId: string
  ): Promise<WhatsAppMessageDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappMessages)
        .where(
          and(
            eq(whatsappMessages.companyId, companyUuid),
            eq(whatsappMessages.provider, provider),
            eq(whatsappMessages.providerMessageId, providerMessageId)
          )
        )
        .limit(1)
    );
    return rows[0] ? mapMessageRow(rows[0], legacyCompanyId) : null;
  }

  static async updateMessageStatus(
    scope: TenantScope,
    provider: WhatsAppProvider,
    providerMessageId: string,
    status: WhatsAppProviderStatus,
    failureReason?: string | null
  ): Promise<WhatsAppMessageDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappMessages)
        .set({
          providerStatus: status,
          ...(failureReason !== undefined ? { failureReason } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(whatsappMessages.companyId, companyUuid),
            eq(whatsappMessages.provider, provider),
            eq(whatsappMessages.providerMessageId, providerMessageId)
          )
        )
        .returning()
    );
    return rows[0] ? mapMessageRow(rows[0], legacyCompanyId) : null;
  }

  static async listMessages(scope: TenantScope, limit = 50): Promise<WhatsAppMessageDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappMessages)
        .where(eq(whatsappMessages.companyId, companyUuid))
        .orderBy(desc(whatsappMessages.messageTimestamp))
        .limit(limit)
    );
    return rows.map((r) => mapMessageRow(r, legacyCompanyId));
  }
}

export class PgWhatsAppInboxRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async upsertContact(
    scope: TenantScope,
    input: {
      normalizedPhone: string;
      displayName?: string | null;
      linkedCustomerName?: string | null;
      linkedWorkerId?: string | null;
      optInStatus?: 'unknown' | 'opted_in' | 'opted_out';
      optInSource?: string | null;
    }
  ): Promise<WhatsAppContactDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const workerUuid = input.linkedWorkerId ? await resolveMigratedEntityUuid('workers', input.linkedWorkerId) : undefined;
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappContacts)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          normalizedPhone: input.normalizedPhone,
          displayName: input.displayName ?? null,
          linkedCustomerName: input.linkedCustomerName ?? null,
          linkedWorkerId: workerUuid ?? null,
          optInStatus: input.optInStatus ?? null,
          optInSource: input.optInSource ?? null,
          optInAt: input.optInStatus ? now : null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [whatsappContacts.companyId, whatsappContacts.normalizedPhone],
          set: {
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.linkedCustomerName ? { linkedCustomerName: input.linkedCustomerName } : {}),
            ...(workerUuid !== undefined ? { linkedWorkerId: workerUuid } : {}),
            ...(input.optInStatus ? { optInStatus: input.optInStatus, optInAt: now } : {}),
            ...(input.optInSource ? { optInSource: input.optInSource } : {}),
            updatedAt: now,
          },
        })
        .returning()
    );
    return mapContactRow(row, legacyCompanyId);
  }

  static async findContactById(scope: TenantScope, id: string): Promise<WhatsAppContactDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappContacts)
        .where(and(eq(whatsappContacts.companyId, companyUuid), buildIdMatchFilter(whatsappContacts.id, whatsappContacts.legacyMongoId, id)))
        .limit(1)
    );
    return rows[0] ? mapContactRow(rows[0], legacyCompanyId) : null;
  }

  static async findContactByPhone(scope: TenantScope, normalizedPhone: string): Promise<WhatsAppContactDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappContacts)
        .where(and(eq(whatsappContacts.companyId, companyUuid), eq(whatsappContacts.normalizedPhone, normalizedPhone)))
        .limit(1)
    );
    return rows[0] ? mapContactRow(rows[0], legacyCompanyId) : null;
  }

  static async listContacts(scope: TenantScope, limit = 100): Promise<WhatsAppContactDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappContacts)
        .where(eq(whatsappContacts.companyId, companyUuid))
        .orderBy(desc(whatsappContacts.updatedAt))
        .limit(limit)
    );
    return rows.map((r) => mapContactRow(r, legacyCompanyId));
  }

  static async upsertConversation(
    scope: TenantScope,
    input: {
      contactId: string;
      normalizedPhone: string;
      displayName?: string | null;
      lastMessagePreview: string;
      lastMessageDirection: string;
      lastMessageAt: Date;
      isInboundCustomer?: boolean;
      incrementUnread?: boolean;
      hasCustomerMatch?: boolean;
      lastIntent?: WhatsAppMessageIntent | null;
      lastProcessingStatus?: WhatsAppProcessingStatus | null;
    }
  ): Promise<WhatsAppConversationDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const contactUuid = await resolveMigratedEntityUuid('whatsapp_contacts', input.contactId);
    if (!contactUuid) throw new Error('Invalid contactId');
    const now = new Date();
    const preview = input.lastMessagePreview.slice(0, 200);
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappConversations)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          contactId: contactUuid,
          normalizedPhone: input.normalizedPhone,
          displayName: input.displayName ?? null,
          lastMessagePreview: preview,
          lastMessageDirection: input.lastMessageDirection,
          lastMessageAt: input.lastMessageAt,
          lastCustomerMessageAt: input.isInboundCustomer ? input.lastMessageAt : null,
          lastIntent: input.lastIntent ?? null,
          lastProcessingStatus: input.lastProcessingStatus ?? null,
          unreadCount: input.incrementUnread ? 1 : 0,
          hasCustomerMatch: input.hasCustomerMatch ?? false,
          status: 'open',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [whatsappConversations.companyId, whatsappConversations.normalizedPhone],
          set: {
            contactId: contactUuid,
            lastMessagePreview: preview,
            lastMessageDirection: input.lastMessageDirection,
            lastMessageAt: input.lastMessageAt,
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.isInboundCustomer ? { lastCustomerMessageAt: input.lastMessageAt } : {}),
            ...(input.hasCustomerMatch !== undefined ? { hasCustomerMatch: input.hasCustomerMatch } : {}),
            ...(input.lastIntent !== undefined ? { lastIntent: input.lastIntent } : {}),
            ...(input.lastProcessingStatus !== undefined
              ? { lastProcessingStatus: input.lastProcessingStatus }
              : {}),
            ...(input.incrementUnread
              ? { unreadCount: sql`${whatsappConversations.unreadCount} + 1` }
              : {}),
            updatedAt: now,
          },
        })
        .returning()
    );
    return mapConversationRow(row, legacyCompanyId);
  }

  static async findConversationById(scope: TenantScope, conversationId: string): Promise<WhatsAppConversationDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappConversations)
        .where(
          and(
            eq(whatsappConversations.companyId, companyUuid),
            buildIdMatchFilter(whatsappConversations.id, whatsappConversations.legacyMongoId, conversationId)
          )
        )
        .limit(1)
    );
    return rows[0] ? mapConversationRow(rows[0], legacyCompanyId) : null;
  }

  static async listConversations(scope: TenantScope, filters: ConversationFilterOptions = {}): Promise<WhatsAppConversationDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(whatsappConversations.companyId, companyUuid)];
      if (filters.unreadOnly) clauses.push(gt(whatsappConversations.unreadCount, 0));
      if (filters.intent) clauses.push(eq(whatsappConversations.lastIntent, filters.intent));
      if (filters.processingStatus) clauses.push(eq(whatsappConversations.lastProcessingStatus, filters.processingStatus));
      if (filters.hasCustomerMatch !== undefined) {
        clauses.push(eq(whatsappConversations.hasCustomerMatch, filters.hasCustomerMatch));
      }
      if (filters.search?.trim()) {
        const pattern = `%${filters.search.trim()}%`;
        clauses.push(
          or(
            ilike(whatsappConversations.displayName, pattern),
            ilike(whatsappConversations.normalizedPhone, pattern),
            ilike(whatsappConversations.lastMessagePreview, pattern)
          )!
        );
      }
      return tx
        .select()
        .from(whatsappConversations)
        .where(and(...clauses))
        .orderBy(desc(whatsappConversations.lastMessageAt))
        .limit(filters.limit ?? 50);
    });
    return rows.map((r) => mapConversationRow(r, legacyCompanyId));
  }

  static async markConversationRead(scope: TenantScope, conversationId: string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappConversations)
        .set({ unreadCount: 0, updatedAt: new Date() })
        .where(
          and(
            eq(whatsappConversations.companyId, companyUuid),
            buildIdMatchFilter(whatsappConversations.id, whatsappConversations.legacyMongoId, conversationId)
          )
        )
    );
  }

  static async updateConversationIntelligence(
    scope: TenantScope,
    conversationId: string,
    update: {
      lastIntent?: WhatsAppMessageIntent;
      lastProcessingStatus?: WhatsAppProcessingStatus;
      hasCustomerMatch?: boolean;
      displayName?: string | null;
    }
  ): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappConversations)
        .set({
          ...(update.lastIntent !== undefined ? { lastIntent: update.lastIntent } : {}),
          ...(update.lastProcessingStatus !== undefined
            ? { lastProcessingStatus: update.lastProcessingStatus }
            : {}),
          ...(update.hasCustomerMatch !== undefined ? { hasCustomerMatch: update.hasCustomerMatch } : {}),
          ...(update.displayName ? { displayName: update.displayName } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(whatsappConversations.companyId, companyUuid),
            buildIdMatchFilter(whatsappConversations.id, whatsappConversations.legacyMongoId, conversationId)
          )
        )
    );
  }

  static async updateConversationControl(
    scope: TenantScope,
    conversationId: string,
    update: {
      automationPaused?: boolean;
      pausedBy?: string | null;
      pausedAt?: Date | null;
      assignedTo?: string | null;
      needsHuman?: boolean;
      isAdminThread?: boolean;
    }
  ): Promise<WhatsAppConversationDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappConversations)
        .set({
          ...(update.automationPaused !== undefined ? { automationPaused: update.automationPaused } : {}),
          ...(update.pausedBy !== undefined ? { pausedBy: update.pausedBy } : {}),
          ...(update.pausedAt !== undefined ? { pausedAt: update.pausedAt } : {}),
          ...(update.assignedTo !== undefined ? { assignedTo: update.assignedTo } : {}),
          ...(update.needsHuman !== undefined ? { needsHuman: update.needsHuman } : {}),
          ...(update.isAdminThread !== undefined ? { isAdminThread: update.isAdminThread } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(whatsappConversations.companyId, companyUuid),
            buildIdMatchFilter(whatsappConversations.id, whatsappConversations.legacyMongoId, conversationId)
          )
        )
        .returning()
    );
    return rows[0] ? mapConversationRow(rows[0], legacyCompanyId) : null;
  }

  static async updateAdminSessionContext(
    scope: TenantScope,
    conversationId: string,
    context: WhatsAppAdminSessionContext
  ): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappConversations)
        .set({
          adminSessionContext: context,
          isAdminThread: true,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(whatsappConversations.companyId, companyUuid),
            buildIdMatchFilter(whatsappConversations.id, whatsappConversations.legacyMongoId, conversationId)
          )
        )
    );
  }

  static async listMessagesByConversation(scope: TenantScope, conversationId: string, limit = 100): Promise<WhatsAppMessageDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const convUuid = await resolveMigratedEntityUuid('whatsapp_conversations', conversationId);
    if (!convUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappMessages)
        .where(and(eq(whatsappMessages.companyId, companyUuid), eq(whatsappMessages.conversationId, convUuid)))
        .orderBy(asc(whatsappMessages.messageTimestamp))
        .limit(limit)
    );
    return rows.map((r) => mapMessageRow(r, legacyCompanyId));
  }

  static async listMessagesByBill(scope: TenantScope, billId: string, limit = 25): Promise<WhatsAppMessageDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const billUuid = await resolveMigratedEntityUuid('bills', billId);
    if (!billUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappMessages)
        .where(and(eq(whatsappMessages.companyId, companyUuid), eq(whatsappMessages.billId, billUuid)))
        .orderBy(desc(whatsappMessages.createdAt))
        .limit(limit)
    );
    return rows.map((r) => mapMessageRow(r, legacyCompanyId));
  }

  static async findMessageById(scope: TenantScope, messageId: string): Promise<WhatsAppMessageDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappMessages)
        .where(and(eq(whatsappMessages.companyId, companyUuid), buildIdMatchFilter(whatsappMessages.id, whatsappMessages.legacyMongoId, messageId)))
        .limit(1)
    );
    return rows[0] ? mapMessageRow(rows[0], legacyCompanyId) : null;
  }

  static async updateMessageFields(
    scope: TenantScope,
    messageId: string,
    update: Partial<WhatsAppMessageDoc>
  ): Promise<WhatsAppMessageDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const linkedProposalUuid =
      update.linked_proposal_id !== undefined
        ? update.linked_proposal_id
          ? await resolveMigratedEntityUuid('business_action_proposals', update.linked_proposal_id)
          : null
        : undefined;
    const linkedNoteUuid =
      update.linked_note_id !== undefined
        ? update.linked_note_id
          ? deterministicPgUuid('business_notes', update.linked_note_id)
          : null
        : undefined;
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappMessages)
        .set({
          ...(update.processing_status !== undefined ? { processingStatus: update.processing_status } : {}),
          ...(update.failure_reason !== undefined ? { failureReason: update.failure_reason } : {}),
          ...(update.media_ref !== undefined ? { mediaRef: update.media_ref } : {}),
          ...(update.ai_classification !== undefined
            ? {
                aiClassification: update.ai_classification
                  ? {
                      intent: update.ai_classification.intent,
                      confidence: update.ai_classification.confidence,
                      reason: update.ai_classification.reason,
                      classified_at: update.ai_classification.classified_at.toISOString(),
                      error: update.ai_classification.error ?? null,
                    }
                  : null,
              }
            : {}),
          ...(linkedProposalUuid !== undefined ? { linkedProposalId: linkedProposalUuid } : {}),
          ...(linkedNoteUuid !== undefined ? { linkedNoteId: linkedNoteUuid } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(whatsappMessages.companyId, companyUuid), buildIdMatchFilter(whatsappMessages.id, whatsappMessages.legacyMongoId, messageId)))
        .returning()
    );
    return rows[0] ? mapMessageRow(rows[0], legacyCompanyId) : null;
  }

  static async findCustomerBillsByPhones(scope: TenantScope, phoneCandidates: string[]): Promise<BillDoc[]> {
    if (phoneCandidates.length === 0) return [];
    const all = await PgBillsRepository.findBills(scope);
    const phoneSet = new Set(phoneCandidates);
    return all.filter((b) => b.buyer?.phone && phoneSet.has(b.buyer.phone)).slice(0, 20);
  }

  static async findBillById(scope: TenantScope, billId: string): Promise<BillDoc | null> {
    return PgBillsRepository.findBillById(scope, billId);
  }

  static async findCompanyByScope(scope: TenantScope): Promise<Record<string, unknown> | null> {
    const comp = await PgAuthRepository.findCompany({ company_id: getScopeCompanyId(scope) });
    return comp ? { ...comp } : null;
  }

  static async listProposalsForConversation(
    scope: TenantScope,
    conversationId: string,
    messageIds: string[]
  ): Promise<BusinessActionProposalDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const orClauses: SQL[] = [eq(businessActionProposals.conversationId, conversationId)];
      if (messageIds.length > 0) {
        orClauses.push(inArray(businessActionProposals.sourceId, messageIds));
      }
      return tx
        .select()
        .from(businessActionProposals)
        .where(and(eq(businessActionProposals.companyId, companyUuid), or(...orClauses)))
        .orderBy(desc(businessActionProposals.createdAt))
        .limit(20);
    });
    return rows.map((row) => ({
      _id: toIdLike(row.id, row.legacyMongoId),
      company_id: legacyCompanyId,
      version: row.version,
      status: row.status as BusinessActionProposalDoc['status'],
      source_type: row.sourceType as 'whatsapp_message' | 'business_note',
      source_id: row.sourceId,
      conversation_id: row.conversationId ?? null,
      source_channel: row.sourceChannel as 'whatsapp' | 'website',
      actor_label: row.actorLabel,
      original_text: row.originalText,
      intent: row.intent,
      confidence: fromNumeric(row.confidence),
      missing_fields: row.missingFields,
      clarification_question: row.clarificationQuestion ?? null,
      rationale: row.rationale,
      warnings: row.warnings,
      operations: row.operations,
      executed_record_ids: row.executedRecordIds,
      journal_group_id: row.journalGroupId ?? null,
      approved_by: row.approvedBy ?? null,
      rejected_by: row.rejectedBy ?? null,
      rejection_reason: row.rejectionReason ?? null,
      failure_reason: row.failureReason ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }
}

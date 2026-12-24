import crypto from 'node:crypto';
import type {
  WhatsAppAdminPermissions,
  WhatsAppAdminRole,
  WhatsAppAutomationEvent,
  WhatsAppAutomationMode,
  WhatsAppOutboxStatus,
  WhatsAppTemplateCategory,
  WhatsAppTemplateStatus,
} from '@insightloop/shared';
import { and, desc, eq } from 'drizzle-orm';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import {
  whatsappAdminUsers,
  whatsappAssistantLogs,
  whatsappAutomationRules,
  whatsappConversations,
  whatsappMessages,
  whatsappOutboxJobs,
  whatsappTemplates,
} from '../schema/index.js';
import { buildIdMatchFilter, toIdLike } from './compat.js';
import type {
  WhatsAppAdminUserDoc,
  WhatsAppAnalyticsSummary,
  WhatsAppAssistantLogDoc,
  WhatsAppAutomationRuleDoc,
  WhatsAppOutboxJobDoc,
  WhatsAppTemplateDoc,
} from '../../modules/whatsapp/whatsappSuite.repository.js';

export class PgWhatsAppSuiteRepository {
  private static async requireCompanyUuid(scope: TenantScope) {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  // ---- Templates ----
  static async listTemplates(scope: TenantScope): Promise<WhatsAppTemplateDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappTemplates)
        .where(eq(whatsappTemplates.companyId, companyUuid))
        .orderBy(desc(whatsappTemplates.updatedAt))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id),
      company_id: legacyCompanyId,
      waba_id: r.wabaId,
      meta_template_id: r.metaTemplateId ?? null,
      name: r.name,
      category: r.category as WhatsAppTemplateCategory,
      language: r.language,
      status: r.status as WhatsAppTemplateStatus,
      rejected_reason: r.rejectedReason ?? null,
      components: r.components,
      usage_count: r.usageCount,
      last_synced_at: r.lastSyncedAt ?? null,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    }));
  }

  static async upsertTemplate(
    scope: TenantScope,
    input: Omit<WhatsAppTemplateDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppTemplateDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappTemplates)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          wabaId: input.waba_id,
          metaTemplateId: input.meta_template_id ?? null,
          name: input.name,
          category: input.category,
          language: input.language,
          status: input.status,
          rejectedReason: input.rejected_reason ?? null,
          components: input.components,
          usageCount: input.usage_count ?? 0,
          lastSyncedAt: input.last_synced_at ?? now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [whatsappTemplates.companyId, whatsappTemplates.name, whatsappTemplates.language],
          set: {
            wabaId: input.waba_id,
            metaTemplateId: input.meta_template_id ?? null,
            category: input.category,
            status: input.status,
            rejectedReason: input.rejected_reason ?? null,
            components: input.components,
            lastSyncedAt: input.last_synced_at ?? now,
            updatedAt: now,
          },
        })
        .returning()
    );
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      waba_id: row.wabaId,
      meta_template_id: row.metaTemplateId ?? null,
      name: row.name,
      category: row.category as WhatsAppTemplateCategory,
      language: row.language,
      status: row.status as WhatsAppTemplateStatus,
      rejected_reason: row.rejectedReason ?? null,
      components: row.components,
      usage_count: row.usageCount,
      last_synced_at: row.lastSyncedAt ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  static async deleteTemplate(scope: TenantScope, id: string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(whatsappTemplates)
        .where(and(eq(whatsappTemplates.companyId, companyUuid), buildIdMatchFilter(whatsappTemplates.id, whatsappTemplates.id, id)))
        .returning({ id: whatsappTemplates.id })
    );
    return deleted.length > 0;
  }

  static async incrementTemplateUsage(scope: TenantScope, name: string, language: string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappTemplates)
        .where(
          and(
            eq(whatsappTemplates.companyId, companyUuid),
            eq(whatsappTemplates.name, name),
            eq(whatsappTemplates.language, language)
          )
        )
        .limit(1)
    );
    if (rows[0]) {
      await withTenantPgSession(companyUuid, (tx) =>
        tx
          .update(whatsappTemplates)
          .set({ usageCount: rows[0].usageCount + 1, updatedAt: new Date() })
          .where(eq(whatsappTemplates.id, rows[0].id))
      );
    }
  }

  // ---- Automation Rules ----
  static async listAutomationRules(scope: TenantScope): Promise<WhatsAppAutomationRuleDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx.select().from(whatsappAutomationRules).where(eq(whatsappAutomationRules.companyId, companyUuid))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id),
      company_id: legacyCompanyId,
      event_key: r.eventKey as WhatsAppAutomationEvent,
      enabled: r.enabled,
      mode: r.mode as WhatsAppAutomationMode,
      template_name: r.templateName,
      language_code: r.languageCode,
      attach_pdf: r.attachPdf,
      custom_note: r.customNote ?? null,
      updated_by: r.updatedBy ?? null,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    }));
  }

  static async upsertAutomationRule(
    scope: TenantScope,
    input: {
      event_key: WhatsAppAutomationEvent;
      enabled: boolean;
      mode: WhatsAppAutomationMode;
      template_name: string;
      language_code: string;
      attach_pdf: boolean;
      custom_note?: string | null;
      updated_by?: string | null;
    }
  ): Promise<WhatsAppAutomationRuleDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappAutomationRules)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          eventKey: input.event_key,
          enabled: input.enabled,
          mode: input.mode,
          templateName: input.template_name,
          languageCode: input.language_code,
          attachPdf: input.attach_pdf,
          customNote: input.custom_note ?? null,
          updatedBy: input.updated_by ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [whatsappAutomationRules.companyId, whatsappAutomationRules.eventKey],
          set: {
            enabled: input.enabled,
            mode: input.mode,
            templateName: input.template_name,
            languageCode: input.language_code,
            attachPdf: input.attach_pdf,
            customNote: input.custom_note ?? null,
            updatedBy: input.updated_by ?? null,
            updatedAt: now,
          },
        })
        .returning()
    );
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      event_key: row.eventKey as WhatsAppAutomationEvent,
      enabled: row.enabled,
      mode: row.mode as WhatsAppAutomationMode,
      template_name: row.templateName,
      language_code: row.languageCode,
      attach_pdf: row.attachPdf,
      custom_note: row.customNote ?? null,
      updated_by: row.updatedBy ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  // ---- Admin Users ----
  static async listAdminUsers(scope: TenantScope): Promise<WhatsAppAdminUserDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappAdminUsers)
        .where(eq(whatsappAdminUsers.companyId, companyUuid))
        .orderBy(desc(whatsappAdminUsers.updatedAt))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id),
      company_id: legacyCompanyId,
      normalized_phone: r.normalizedPhone,
      display_name: r.displayName,
      email: r.email ?? null,
      role: r.role as WhatsAppAdminRole,
      permissions: r.permissions,
      is_active: r.isActive,
      last_active_at: r.lastActiveAt ?? null,
      created_by: r.createdBy ?? null,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    }));
  }

  static async findActiveAdminByPhone(
    scope: TenantScope,
    normalizedPhone: string
  ): Promise<WhatsAppAdminUserDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappAdminUsers)
        .where(
          and(
            eq(whatsappAdminUsers.companyId, companyUuid),
            eq(whatsappAdminUsers.normalizedPhone, normalizedPhone),
            eq(whatsappAdminUsers.isActive, true)
          )
        )
        .limit(1)
    );
    const r = rows[0];
    if (!r) return null;
    return {
      _id: toIdLike(r.id),
      company_id: legacyCompanyId,
      normalized_phone: r.normalizedPhone,
      display_name: r.displayName,
      email: r.email ?? null,
      role: r.role as WhatsAppAdminRole,
      permissions: r.permissions,
      is_active: r.isActive,
      last_active_at: r.lastActiveAt ?? null,
      created_by: r.createdBy ?? null,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }

  static async upsertAdminUser(
    scope: TenantScope,
    input: {
      normalized_phone: string;
      display_name: string;
      email?: string | null;
      role: WhatsAppAdminRole;
      permissions: WhatsAppAdminPermissions;
      is_active: boolean;
      created_by?: string | null;
    }
  ): Promise<WhatsAppAdminUserDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappAdminUsers)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          normalizedPhone: input.normalized_phone,
          displayName: input.display_name,
          email: input.email ?? null,
          role: input.role,
          permissions: input.permissions,
          isActive: input.is_active,
          createdBy: input.created_by ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [whatsappAdminUsers.companyId, whatsappAdminUsers.normalizedPhone],
          set: {
            displayName: input.display_name,
            email: input.email ?? null,
            role: input.role,
            permissions: input.permissions,
            isActive: input.is_active,
            updatedAt: now,
          },
        })
        .returning()
    );
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      normalized_phone: row.normalizedPhone,
      display_name: row.displayName,
      email: row.email ?? null,
      role: row.role as WhatsAppAdminRole,
      permissions: row.permissions,
      is_active: row.isActive,
      last_active_at: row.lastActiveAt ?? null,
      created_by: row.createdBy ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  static async deleteAdminUser(scope: TenantScope, id: string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(whatsappAdminUsers)
        .where(and(eq(whatsappAdminUsers.companyId, companyUuid), buildIdMatchFilter(whatsappAdminUsers.id, whatsappAdminUsers.id, id)))
        .returning({ id: whatsappAdminUsers.id })
    );
    return deleted.length > 0;
  }

  static async touchAdminActivity(scope: TenantScope, normalizedPhone: string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappAdminUsers)
        .set({ lastActiveAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(whatsappAdminUsers.companyId, companyUuid),
            eq(whatsappAdminUsers.normalizedPhone, normalizedPhone)
          )
        )
    );
  }

  // ---- Outbox Jobs ----
  static async insertOutboxJob(
    scope: TenantScope,
    input: Omit<WhatsAppOutboxJobDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppOutboxJobDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const billUuid = input.bill_id ? await resolveMigratedEntityUuid('bills', input.bill_id) : null;
    const convUuid = input.conversation_id
      ? await resolveMigratedEntityUuid('whatsapp_conversations', input.conversation_id)
      : null;
    const now = new Date();
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappOutboxJobs)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          eventKey: input.event_key,
          billId: billUuid,
          conversationId: convUuid,
          recipientPhone: input.recipient_phone,
          recipientName: input.recipient_name ?? null,
          status: input.status,
          attempts: input.attempts ?? 0,
          maxAttempts: input.max_attempts ?? 3,
          payload: input.payload,
          providerMessageId: input.provider_message_id ?? null,
          messageId: input.message_id ?? null,
          lastError: input.last_error ?? null,
          nextAttemptAt: input.next_attempt_at ?? null,
          completedAt: input.completed_at ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
    );
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      event_key: row.eventKey as WhatsAppAutomationEvent,
      bill_id: row.billId ?? null,
      conversation_id: row.conversationId ?? null,
      recipient_phone: row.recipientPhone,
      recipient_name: row.recipientName ?? null,
      status: row.status as WhatsAppOutboxStatus,
      attempts: row.attempts,
      max_attempts: row.maxAttempts,
      payload: row.payload,
      provider_message_id: row.providerMessageId ?? null,
      message_id: row.messageId ?? null,
      last_error: row.lastError ?? null,
      next_attempt_at: row.nextAttemptAt ?? null,
      completed_at: row.completedAt ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  static async updateOutboxJob(
    scope: TenantScope,
    jobId: string,
    update: Partial<Omit<WhatsAppOutboxJobDoc, '_id' | 'company_id' | 'created_at'>>
  ): Promise<WhatsAppOutboxJobDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(whatsappOutboxJobs)
        .set({
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.attempts !== undefined ? { attempts: update.attempts } : {}),
          ...(update.provider_message_id !== undefined ? { providerMessageId: update.provider_message_id } : {}),
          ...(update.message_id !== undefined ? { messageId: update.message_id } : {}),
          ...(update.last_error !== undefined ? { lastError: update.last_error } : {}),
          ...(update.next_attempt_at !== undefined ? { nextAttemptAt: update.next_attempt_at } : {}),
          ...(update.completed_at !== undefined ? { completedAt: update.completed_at } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(whatsappOutboxJobs.companyId, companyUuid), buildIdMatchFilter(whatsappOutboxJobs.id, whatsappOutboxJobs.id, jobId)))
        .returning()
    );
    const row = rows[0];
    if (!row) return null;
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      event_key: row.eventKey as WhatsAppAutomationEvent,
      bill_id: row.billId ?? null,
      conversation_id: row.conversationId ?? null,
      recipient_phone: row.recipientPhone,
      recipient_name: row.recipientName ?? null,
      status: row.status as WhatsAppOutboxStatus,
      attempts: row.attempts,
      max_attempts: row.maxAttempts,
      payload: row.payload,
      provider_message_id: row.providerMessageId ?? null,
      message_id: row.messageId ?? null,
      last_error: row.lastError ?? null,
      next_attempt_at: row.nextAttemptAt ?? null,
      completed_at: row.completedAt ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  static async findOutboxJobById(scope: TenantScope, jobId: string): Promise<WhatsAppOutboxJobDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappOutboxJobs)
        .where(and(eq(whatsappOutboxJobs.companyId, companyUuid), buildIdMatchFilter(whatsappOutboxJobs.id, whatsappOutboxJobs.id, jobId)))
        .limit(1)
    );
    const row = rows[0];
    if (!row) return null;
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      event_key: row.eventKey as WhatsAppAutomationEvent,
      bill_id: row.billId ?? null,
      conversation_id: row.conversationId ?? null,
      recipient_phone: row.recipientPhone,
      recipient_name: row.recipientName ?? null,
      status: row.status as WhatsAppOutboxStatus,
      attempts: row.attempts,
      max_attempts: row.maxAttempts,
      payload: row.payload,
      provider_message_id: row.providerMessageId ?? null,
      message_id: row.messageId ?? null,
      last_error: row.lastError ?? null,
      next_attempt_at: row.nextAttemptAt ?? null,
      completed_at: row.completedAt ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  static async listOutboxJobs(scope: TenantScope, limit = 50): Promise<WhatsAppOutboxJobDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappOutboxJobs)
        .where(eq(whatsappOutboxJobs.companyId, companyUuid))
        .orderBy(desc(whatsappOutboxJobs.createdAt))
        .limit(limit)
    );
    return rows.map((row) => ({
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      event_key: row.eventKey as WhatsAppAutomationEvent,
      bill_id: row.billId ?? null,
      conversation_id: row.conversationId ?? null,
      recipient_phone: row.recipientPhone,
      recipient_name: row.recipientName ?? null,
      status: row.status as WhatsAppOutboxStatus,
      attempts: row.attempts,
      max_attempts: row.maxAttempts,
      payload: row.payload,
      provider_message_id: row.providerMessageId ?? null,
      message_id: row.messageId ?? null,
      last_error: row.lastError ?? null,
      next_attempt_at: row.nextAttemptAt ?? null,
      completed_at: row.completedAt ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }

  // ---- Assistant Logs ----
  static async insertAssistantLog(
    scope: TenantScope,
    input: Omit<WhatsAppAssistantLogDoc, '_id' | 'company_id' | 'created_at'>
  ): Promise<WhatsAppAssistantLogDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const convUuid = input.conversation_id
      ? await resolveMigratedEntityUuid('whatsapp_conversations', input.conversation_id)
      : null;
    const [row] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(whatsappAssistantLogs)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          conversationId: convUuid,
          actorPhone: input.actor_phone,
          actorName: input.actor_name ?? null,
          actorRole: input.actor_role,
          messageType: input.message_type,
          inputText: input.input_text,
          intent: input.intent,
          actionTaken: input.action_taken,
          status: input.status,
          details: input.details ?? null,
          createdAt: new Date(),
        })
        .returning()
    );
    return {
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      conversation_id: row.conversationId ?? null,
      actor_phone: row.actorPhone,
      actor_name: row.actorName ?? null,
      actor_role: row.actorRole,
      message_type: row.messageType,
      input_text: row.inputText,
      intent: row.intent,
      action_taken: row.actionTaken,
      status: row.status,
      details: row.details ?? null,
      created_at: row.createdAt,
    };
  }

  static async listAssistantLogs(scope: TenantScope, limit = 50): Promise<WhatsAppAssistantLogDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(whatsappAssistantLogs)
        .where(eq(whatsappAssistantLogs.companyId, companyUuid))
        .orderBy(desc(whatsappAssistantLogs.createdAt))
        .limit(limit)
    );
    return rows.map((row) => ({
      _id: toIdLike(row.id),
      company_id: legacyCompanyId,
      conversation_id: row.conversationId ?? null,
      actor_phone: row.actorPhone,
      actor_name: row.actorName ?? null,
      actor_role: row.actorRole,
      message_type: row.messageType,
      input_text: row.inputText,
      intent: row.intent,
      action_taken: row.actionTaken,
      status: row.status,
      details: row.details ?? null,
      created_at: row.createdAt,
    }));
  }

  // ---- Analytics ----
  static async getAnalyticsSummary(scope: TenantScope): Promise<WhatsAppAnalyticsSummary> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const [msgs, convs, tpls, outbox] = await Promise.all([
        tx
          .select({
            direction: whatsappMessages.direction,
            providerStatus: whatsappMessages.providerStatus,
            type: whatsappMessages.type,
          })
          .from(whatsappMessages)
          .where(eq(whatsappMessages.companyId, companyUuid)),
        tx
          .select({
            id: whatsappConversations.id,
            lastCustomerMessageAt: whatsappConversations.lastCustomerMessageAt,
            needsHuman: whatsappConversations.needsHuman,
            automationPaused: whatsappConversations.automationPaused,
          })
          .from(whatsappConversations)
          .where(eq(whatsappConversations.companyId, companyUuid)),
        tx
          .select({
            name: whatsappTemplates.name,
            status: whatsappTemplates.status,
            usageCount: whatsappTemplates.usageCount,
          })
          .from(whatsappTemplates)
          .where(eq(whatsappTemplates.companyId, companyUuid)),
        tx
          .select({ status: whatsappOutboxJobs.status })
          .from(whatsappOutboxJobs)
          .where(eq(whatsappOutboxJobs.companyId, companyUuid)),
      ]);

      let outboundTotal = 0;
      let sentCount = 0;
      let deliveredCount = 0;
      let readCount = 0;
      let failedCount = 0;
      let inboundCount = 0;

      for (const m of msgs) {
        if (m.direction === 'outbound') {
          outboundTotal += 1;
          if (m.providerStatus === 'sent') sentCount += 1;
          else if (m.providerStatus === 'delivered') deliveredCount += 1;
          else if (m.providerStatus === 'read') readCount += 1;
          else if (m.providerStatus === 'failed') failedCount += 1;
        } else if (m.direction === 'inbound') {
          inboundCount += 1;
        }
      }

      const acceptedOrBetter = sentCount + deliveredCount + readCount;
      const deliveredOrRead = deliveredCount + readCount;
      const totalConversations = convs.length;
      const activeCustomerThreads = convs.filter((c) => Boolean(c.lastCustomerMessageAt)).length;
      const humanTakeoverThreads = convs.filter((c) => c.automationPaused || c.needsHuman).length;

      return {
        messages_submitted: outboundTotal,
        messages_accepted: acceptedOrBetter,
        messages_delivered: deliveredOrRead,
        messages_read: readCount,
        messages_failed: failedCount,
        messages_inbound: inboundCount,
        delivery_rate_pct: outboundTotal > 0 ? Math.round((deliveredOrRead / outboundTotal) * 1000) / 10 : 0,
        total_conversations: totalConversations,
        customer_response_rate_pct:
          totalConversations > 0 ? Math.round((activeCustomerThreads / totalConversations) * 1000) / 10 : 0,
        human_takeover_conversations: humanTakeoverThreads,
        failed_outbox_jobs: outbox.filter((o) => o.status === 'failed').length,
        pending_outbox_jobs: outbox.filter((o) => o.status === 'queued' || o.status === 'processing').length,
        template_usage: tpls.map((t) => ({
          name: t.name,
          status: t.status,
          usage_count: t.usageCount,
        })),
      };
    });
  }
}

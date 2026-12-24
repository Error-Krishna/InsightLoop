import { ObjectId } from 'mongodb';
import type {
  WhatsAppAdminPermissions,
  WhatsAppAdminRole,
  WhatsAppAutomationEvent,
  WhatsAppAutomationMode,
  WhatsAppOutboxStatus,
  WhatsAppTemplateCategory,
  WhatsAppTemplateStatus,
} from '@insightloop/shared';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgWhatsAppSuiteRepository } from '../../db/pg/whatsappSuite.pg.js';
import type { TenantScope } from '../../types/tenant.js';
import type { WhatsAppConversationDoc } from './inbox.repository.js';
import type { WhatsAppMessageDoc } from './whatsapp.repository.js';

export interface WhatsAppTemplateDoc {
  _id: ObjectId;
  company_id: string;
  waba_id: string;
  meta_template_id: string | null;
  name: string;
  category: WhatsAppTemplateCategory;
  language: string;
  status: WhatsAppTemplateStatus;
  rejected_reason?: string | null;
  components: Record<string, unknown>[];
  usage_count: number;
  last_synced_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppAutomationRuleDoc {
  _id: ObjectId;
  company_id: string;
  event_key: WhatsAppAutomationEvent;
  enabled: boolean;
  mode: WhatsAppAutomationMode;
  template_name: string;
  language_code: string;
  attach_pdf: boolean;
  custom_note?: string | null;
  updated_by?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppAdminUserDoc {
  _id: ObjectId;
  company_id: string;
  normalized_phone: string;
  display_name: string;
  email?: string | null;
  role: WhatsAppAdminRole;
  permissions: WhatsAppAdminPermissions;
  is_active: boolean;
  last_active_at?: Date | null;
  created_by?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppOutboxJobDoc {
  _id: ObjectId;
  company_id: string;
  event_key: WhatsAppAutomationEvent;
  bill_id?: string | null;
  conversation_id?: string | null;
  recipient_phone: string;
  recipient_name?: string | null;
  status: WhatsAppOutboxStatus;
  attempts: number;
  max_attempts: number;
  payload: Record<string, unknown>;
  provider_message_id?: string | null;
  message_id?: string | null;
  last_error?: string | null;
  next_attempt_at?: Date | null;
  completed_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppAssistantLogDoc {
  _id: ObjectId;
  company_id: string;
  conversation_id?: string | null;
  actor_phone: string;
  actor_name?: string | null;
  actor_role: string;
  message_type: string;
  input_text: string;
  intent: string;
  action_taken: string;
  status: string;
  details?: Record<string, unknown> | null;
  created_at: Date;
}

export interface WhatsAppAnalyticsSummary {
  messages_submitted: number;
  messages_accepted: number;
  messages_delivered: number;
  messages_read: number;
  messages_failed: number;
  messages_inbound: number;
  delivery_rate_pct: number;
  total_conversations: number;
  customer_response_rate_pct: number;
  human_takeover_conversations: number;
  failed_outbox_jobs: number;
  pending_outbox_jobs: number;
  template_usage: { name: string; status: string; usage_count: number }[];
}

class MongoWhatsAppSuiteRepository {
  // ---- Templates ----
  static async listTemplates(scope: TenantScope): Promise<WhatsAppTemplateDoc[]> {
    return getCollection<WhatsAppTemplateDoc>('whatsapp_templates')
      .find({ company_id: scope.companyId })
      .sort({ updated_at: -1 })
      .toArray();
  }

  static async upsertTemplate(
    scope: TenantScope,
    input: Omit<WhatsAppTemplateDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppTemplateDoc> {
    const col = getCollection<WhatsAppTemplateDoc>('whatsapp_templates');
    const now = new Date();
    const res = await col.findOneAndUpdate(
      { company_id: scope.companyId, name: input.name, language: input.language },
      {
        $set: {
          ...input,
          company_id: scope.companyId,
          last_synced_at: input.last_synced_at ?? now,
          updated_at: now,
        },
        $setOnInsert: {
          created_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return res!;
  }

  static async deleteTemplate(scope: TenantScope, id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await getCollection<WhatsAppTemplateDoc>('whatsapp_templates').deleteOne({
      _id: new ObjectId(id),
      company_id: scope.companyId,
    });
    return res.deletedCount > 0;
  }

  static async incrementTemplateUsage(scope: TenantScope, name: string, language: string): Promise<void> {
    await getCollection<WhatsAppTemplateDoc>('whatsapp_templates').updateOne(
      { company_id: scope.companyId, name, language },
      { $inc: { usage_count: 1 }, $set: { updated_at: new Date() } }
    );
  }

  // ---- Automation Rules ----
  static async listAutomationRules(scope: TenantScope): Promise<WhatsAppAutomationRuleDoc[]> {
    return getCollection<WhatsAppAutomationRuleDoc>('whatsapp_automation_rules')
      .find({ company_id: scope.companyId })
      .toArray();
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
    const col = getCollection<WhatsAppAutomationRuleDoc>('whatsapp_automation_rules');
    const now = new Date();
    const res = await col.findOneAndUpdate(
      { company_id: scope.companyId, event_key: input.event_key },
      {
        $set: {
          ...input,
          company_id: scope.companyId,
          updated_at: now,
        },
        $setOnInsert: { created_at: now },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return res!;
  }

  // ---- Admin Users ----
  static async listAdminUsers(scope: TenantScope): Promise<WhatsAppAdminUserDoc[]> {
    return getCollection<WhatsAppAdminUserDoc>('whatsapp_admin_users')
      .find({ company_id: scope.companyId })
      .sort({ updated_at: -1 })
      .toArray();
  }

  static async findActiveAdminByPhone(
    scope: TenantScope,
    normalizedPhone: string
  ): Promise<WhatsAppAdminUserDoc | null> {
    return getCollection<WhatsAppAdminUserDoc>('whatsapp_admin_users').findOne({
      company_id: scope.companyId,
      normalized_phone: normalizedPhone,
      is_active: true,
    });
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
    const col = getCollection<WhatsAppAdminUserDoc>('whatsapp_admin_users');
    const now = new Date();
    const res = await col.findOneAndUpdate(
      { company_id: scope.companyId, normalized_phone: input.normalized_phone },
      {
        $set: {
          display_name: input.display_name,
          email: input.email ?? null,
          role: input.role,
          permissions: input.permissions,
          is_active: input.is_active,
          updated_at: now,
        },
        $setOnInsert: {
          company_id: scope.companyId,
          normalized_phone: input.normalized_phone,
          created_by: input.created_by ?? null,
          created_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return res!;
  }

  static async deleteAdminUser(scope: TenantScope, id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await getCollection<WhatsAppAdminUserDoc>('whatsapp_admin_users').deleteOne({
      _id: new ObjectId(id),
      company_id: scope.companyId,
    });
    return res.deletedCount > 0;
  }

  static async touchAdminActivity(scope: TenantScope, normalizedPhone: string): Promise<void> {
    await getCollection<WhatsAppAdminUserDoc>('whatsapp_admin_users').updateOne(
      { company_id: scope.companyId, normalized_phone: normalizedPhone },
      { $set: { last_active_at: new Date(), updated_at: new Date() } }
    );
  }

  // ---- Outbox Jobs ----
  static async insertOutboxJob(
    scope: TenantScope,
    input: Omit<WhatsAppOutboxJobDoc, '_id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<WhatsAppOutboxJobDoc> {
    const col = getCollection<WhatsAppOutboxJobDoc>('whatsapp_outbox_jobs');
    const now = new Date();
    const doc = {
      ...input,
      company_id: scope.companyId,
      created_at: now,
      updated_at: now,
    } as WhatsAppOutboxJobDoc;
    const res = await col.insertOne(doc);
    return { ...doc, _id: res.insertedId };
  }

  static async updateOutboxJob(
    scope: TenantScope,
    jobId: string,
    update: Partial<Omit<WhatsAppOutboxJobDoc, '_id' | 'company_id' | 'created_at'>>
  ): Promise<WhatsAppOutboxJobDoc | null> {
    if (!ObjectId.isValid(jobId)) return null;
    return getCollection<WhatsAppOutboxJobDoc>('whatsapp_outbox_jobs').findOneAndUpdate(
      { _id: new ObjectId(jobId), company_id: scope.companyId },
      { $set: { ...update, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async findOutboxJobById(scope: TenantScope, jobId: string): Promise<WhatsAppOutboxJobDoc | null> {
    if (!ObjectId.isValid(jobId)) return null;
    return getCollection<WhatsAppOutboxJobDoc>('whatsapp_outbox_jobs').findOne({
      _id: new ObjectId(jobId),
      company_id: scope.companyId,
    });
  }

  static async listOutboxJobs(scope: TenantScope, limit = 50): Promise<WhatsAppOutboxJobDoc[]> {
    return getCollection<WhatsAppOutboxJobDoc>('whatsapp_outbox_jobs')
      .find({ company_id: scope.companyId })
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();
  }

  // ---- Assistant Logs ----
  static async insertAssistantLog(
    scope: TenantScope,
    input: Omit<WhatsAppAssistantLogDoc, '_id' | 'company_id' | 'created_at'>
  ): Promise<WhatsAppAssistantLogDoc> {
    const col = getCollection<WhatsAppAssistantLogDoc>('whatsapp_assistant_logs');
    const doc = {
      ...input,
      company_id: scope.companyId,
      created_at: new Date(),
    } as WhatsAppAssistantLogDoc;
    const res = await col.insertOne(doc);
    return { ...doc, _id: res.insertedId };
  }

  static async listAssistantLogs(scope: TenantScope, limit = 50): Promise<WhatsAppAssistantLogDoc[]> {
    return getCollection<WhatsAppAssistantLogDoc>('whatsapp_assistant_logs')
      .find({ company_id: scope.companyId })
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();
  }

  // ---- Analytics ----
  static async getAnalyticsSummary(scope: TenantScope): Promise<WhatsAppAnalyticsSummary> {
    const [msgs, convs, tpls, outbox] = await Promise.all([
      getCollection<WhatsAppMessageDoc>('whatsapp_messages')
        .find({ company_id: scope.companyId })
        .toArray(),
      getCollection<WhatsAppConversationDoc>('whatsapp_conversations')
        .find({ company_id: scope.companyId })
        .toArray(),
      getCollection<WhatsAppTemplateDoc>('whatsapp_templates')
        .find({ company_id: scope.companyId })
        .toArray(),
      getCollection<WhatsAppOutboxJobDoc>('whatsapp_outbox_jobs')
        .find({ company_id: scope.companyId })
        .toArray(),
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
        if (m.provider_status === 'sent') sentCount += 1;
        else if (m.provider_status === 'delivered') deliveredCount += 1;
        else if (m.provider_status === 'read') readCount += 1;
        else if (m.provider_status === 'failed') failedCount += 1;
      } else if (m.direction === 'inbound') {
        inboundCount += 1;
      }
    }

    const acceptedOrBetter = sentCount + deliveredCount + readCount;
    const deliveredOrRead = deliveredCount + readCount;
    const totalConversations = convs.length;
    const activeCustomerThreads = convs.filter((c) => Boolean(c.last_customer_message_at)).length;
    const humanTakeoverThreads = convs.filter((c) => c.automation_paused || c.needs_human).length;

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
        usage_count: t.usage_count,
      })),
    };
  }
}

export const WhatsAppSuiteRepository = createModuleRepoProxy(
  'whatsapp',
  MongoWhatsAppSuiteRepository,
  PgWhatsAppSuiteRepository
);

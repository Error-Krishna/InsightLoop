import { ObjectId } from 'mongodb';
import type { WhatsAppMessageIntent, WhatsAppProcessingStatus } from '@insightloop/shared';
import type { WhatsAppAdminSessionContext } from '../../db/schema/comms.js';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgWhatsAppInboxRepository } from '../../db/pg/notebookAndWhatsapp.pg.js';
import type { TenantScope } from '../../types/tenant.js';
import type { BillDoc } from '../bills/bills.repository.js';
import type { BusinessActionProposalDoc } from '../approvals/approvals.repository.js';
import type { WhatsAppMessageDoc } from './whatsapp.repository.js';

export interface WhatsAppContactDoc {
  _id: ObjectId;
  company_id: string;
  normalized_phone: string;
  display_name?: string | null;
  linked_customer_name?: string | null;
  linked_worker_id?: string | null;
  opt_in_status?: 'unknown' | 'opted_in' | 'opted_out';
  opt_in_source?: string | null;
  opt_in_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface WhatsAppConversationDoc {
  _id: ObjectId;
  company_id: string;
  contact_id: string;
  normalized_phone: string;
  display_name?: string | null;
  last_message_preview: string;
  last_message_direction: string;
  last_message_at: Date;
  last_customer_message_at?: Date | null;
  last_intent?: WhatsAppMessageIntent | null;
  last_processing_status?: WhatsAppProcessingStatus | null;
  unread_count: number;
  has_customer_match: boolean;
  status: 'open' | 'archived';
  automation_paused?: boolean;
  paused_by?: string | null;
  paused_at?: Date | null;
  assigned_to?: string | null;
  needs_human?: boolean;
  is_admin_thread?: boolean;
  admin_session_context?: WhatsAppAdminSessionContext | null;
  created_at: Date;
  updated_at: Date;
}

export interface ConversationFilterOptions {
  search?: string;
  unreadOnly?: boolean;
  intent?: string;
  processingStatus?: string;
  hasCustomerMatch?: boolean;
  limit?: number;
}

class MongoWhatsAppInboxRepository {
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
    const col = getCollection<WhatsAppContactDoc>('whatsapp_contacts');
    const now = new Date();
    const setFields: Partial<WhatsAppContactDoc> = {
      updated_at: now,
    };
    if (input.displayName) setFields.display_name = input.displayName;
    if (input.linkedCustomerName) setFields.linked_customer_name = input.linkedCustomerName;
    if (input.linkedWorkerId) setFields.linked_worker_id = input.linkedWorkerId;
    if (input.optInStatus) {
      setFields.opt_in_status = input.optInStatus;
      setFields.opt_in_at = now;
    }
    if (input.optInSource) setFields.opt_in_source = input.optInSource;

    const updated = await col.findOneAndUpdate(
      { company_id: scope.companyId, normalized_phone: input.normalizedPhone },
      {
        $set: setFields,
        $setOnInsert: {
          company_id: scope.companyId,
          normalized_phone: input.normalizedPhone,
          created_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return updated!;
  }

  static async findContactById(scope: TenantScope, id: string): Promise<WhatsAppContactDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<WhatsAppContactDoc>('whatsapp_contacts').findOne({
      _id: new ObjectId(id),
      company_id: scope.companyId,
    });
  }

  static async findContactByPhone(
    scope: TenantScope,
    normalizedPhone: string
  ): Promise<WhatsAppContactDoc | null> {
    return getCollection<WhatsAppContactDoc>('whatsapp_contacts').findOne({
      company_id: scope.companyId,
      normalized_phone: normalizedPhone,
    });
  }

  static async listContacts(scope: TenantScope, limit = 100): Promise<WhatsAppContactDoc[]> {
    return getCollection<WhatsAppContactDoc>('whatsapp_contacts')
      .find({ company_id: scope.companyId })
      .sort({ updated_at: -1 })
      .limit(limit)
      .toArray();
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
    const col = getCollection<WhatsAppConversationDoc>('whatsapp_conversations');
    const now = new Date();
    const setFields: Record<string, unknown> = {
      contact_id: input.contactId,
      last_message_preview: input.lastMessagePreview.slice(0, 200),
      last_message_direction: input.lastMessageDirection,
      last_message_at: input.lastMessageAt,
      updated_at: now,
    };
    if (input.displayName) setFields.display_name = input.displayName;
    if (input.isInboundCustomer) setFields.last_customer_message_at = input.lastMessageAt;
    if (input.hasCustomerMatch !== undefined) setFields.has_customer_match = input.hasCustomerMatch;
    if (input.lastIntent !== undefined) setFields.last_intent = input.lastIntent;
    if (input.lastProcessingStatus !== undefined) {
      setFields.last_processing_status = input.lastProcessingStatus;
    }

    const updated = await col.findOneAndUpdate(
      { company_id: scope.companyId, normalized_phone: input.normalizedPhone },
      {
        $set: setFields,
        ...(input.incrementUnread ? { $inc: { unread_count: 1 } } : {}),
        $setOnInsert: {
          company_id: scope.companyId,
          normalized_phone: input.normalizedPhone,
          status: 'open',
          ...(!input.incrementUnread ? { unread_count: 0 } : {}),
          ...(input.hasCustomerMatch === undefined ? { has_customer_match: false } : {}),
          created_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return updated!;
  }

  static async findConversationById(
    scope: TenantScope,
    conversationId: string
  ): Promise<WhatsAppConversationDoc | null> {
    if (!ObjectId.isValid(conversationId)) return null;
    return getCollection<WhatsAppConversationDoc>('whatsapp_conversations').findOne({
      _id: new ObjectId(conversationId),
      company_id: scope.companyId,
    });
  }

  static async listConversations(
    scope: TenantScope,
    filters: ConversationFilterOptions = {}
  ): Promise<WhatsAppConversationDoc[]> {
    const query: Record<string, unknown> = { company_id: scope.companyId };
    if (filters.unreadOnly) {
      query.unread_count = { $gt: 0 };
    }
    if (filters.intent) {
      query.last_intent = filters.intent;
    }
    if (filters.processingStatus) {
      query.last_processing_status = filters.processingStatus;
    }
    if (filters.hasCustomerMatch !== undefined) {
      query.has_customer_match = filters.hasCustomerMatch;
    }
    if (filters.search?.trim()) {
      const escaped = filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped search input is sanitized
      const rx = new RegExp(escaped, 'i');
      query.$or = [
        { display_name: { $regex: rx } },
        { normalized_phone: { $regex: rx } },
        { last_message_preview: { $regex: rx } },
      ];
    }

    return getCollection<WhatsAppConversationDoc>('whatsapp_conversations')
      .find(query)
      .sort({ last_message_at: -1 })
      .limit(filters.limit ?? 50)
      .toArray();
  }

  static async markConversationRead(scope: TenantScope, conversationId: string): Promise<void> {
    if (!ObjectId.isValid(conversationId)) return;
    await getCollection<WhatsAppConversationDoc>('whatsapp_conversations').updateOne(
      { _id: new ObjectId(conversationId), company_id: scope.companyId },
      { $set: { unread_count: 0, updated_at: new Date() } }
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
    if (!ObjectId.isValid(conversationId)) return;
    const setFields: Record<string, unknown> = { updated_at: new Date() };
    if (update.lastIntent !== undefined) setFields.last_intent = update.lastIntent;
    if (update.lastProcessingStatus !== undefined) {
      setFields.last_processing_status = update.lastProcessingStatus;
    }
    if (update.hasCustomerMatch !== undefined) setFields.has_customer_match = update.hasCustomerMatch;
    if (update.displayName) setFields.display_name = update.displayName;
    await getCollection<WhatsAppConversationDoc>('whatsapp_conversations').updateOne(
      { _id: new ObjectId(conversationId), company_id: scope.companyId },
      { $set: setFields }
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
    if (!ObjectId.isValid(conversationId)) return null;
    const setFields: Record<string, unknown> = { updated_at: new Date() };
    if (update.automationPaused !== undefined) setFields.automation_paused = update.automationPaused;
    if (update.pausedBy !== undefined) setFields.paused_by = update.pausedBy;
    if (update.pausedAt !== undefined) setFields.paused_at = update.pausedAt;
    if (update.assignedTo !== undefined) setFields.assigned_to = update.assignedTo;
    if (update.needsHuman !== undefined) setFields.needs_human = update.needsHuman;
    if (update.isAdminThread !== undefined) setFields.is_admin_thread = update.isAdminThread;
    return getCollection<WhatsAppConversationDoc>('whatsapp_conversations').findOneAndUpdate(
      { _id: new ObjectId(conversationId), company_id: scope.companyId },
      { $set: setFields },
      { returnDocument: 'after' }
    );
  }

  static async updateAdminSessionContext(
    scope: TenantScope,
    conversationId: string,
    context: WhatsAppAdminSessionContext
  ): Promise<void> {
    if (!ObjectId.isValid(conversationId)) return;
    await getCollection<WhatsAppConversationDoc>('whatsapp_conversations').updateOne(
      { _id: new ObjectId(conversationId), company_id: scope.companyId },
      { $set: { admin_session_context: context, is_admin_thread: true, updated_at: new Date() } }
    );
  }

  static async listMessagesByConversation(
    scope: TenantScope,
    conversationId: string,
    limit = 100
  ): Promise<WhatsAppMessageDoc[]> {
    return getCollection<WhatsAppMessageDoc>('whatsapp_messages')
      .find({ company_id: scope.companyId, conversation_id: conversationId })
      .sort({ timestamp: 1 })
      .limit(limit)
      .toArray();
  }

  static async listMessagesByBill(
    scope: TenantScope,
    billId: string,
    limit = 25
  ): Promise<WhatsAppMessageDoc[]> {
    return getCollection<WhatsAppMessageDoc>('whatsapp_messages')
      .find({ company_id: scope.companyId, bill_id: billId })
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();
  }

  static async findMessageById(
    scope: TenantScope,
    messageId: string
  ): Promise<WhatsAppMessageDoc | null> {
    if (!ObjectId.isValid(messageId)) return null;
    return getCollection<WhatsAppMessageDoc>('whatsapp_messages').findOne({
      _id: new ObjectId(messageId),
      company_id: scope.companyId,
    });
  }

  static async updateMessageFields(
    scope: TenantScope,
    messageId: string,
    update: Partial<WhatsAppMessageDoc>
  ): Promise<WhatsAppMessageDoc | null> {
    if (!ObjectId.isValid(messageId)) return null;
    return getCollection<WhatsAppMessageDoc>('whatsapp_messages').findOneAndUpdate(
      { _id: new ObjectId(messageId), company_id: scope.companyId },
      { $set: { ...update, updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  static async findCustomerBillsByPhones(scope: TenantScope, phoneCandidates: string[]): Promise<BillDoc[]> {
    if (phoneCandidates.length === 0) return [];
    return getCollection<BillDoc>('bills')
      .find({
        company_id: scope.companyId,
        'buyer.phone': { $in: phoneCandidates },
      })
      .sort({ created_at: -1 })
      .limit(20)
      .toArray();
  }

  static async findBillById(scope: TenantScope, billId: string): Promise<BillDoc | null> {
    if (!ObjectId.isValid(billId)) return null;
    return getCollection<BillDoc>('bills').findOne({
      _id: new ObjectId(billId),
      company_id: scope.companyId,
    });
  }

  static async findCompanyByScope(scope: TenantScope): Promise<Record<string, unknown> | null> {
    return getCollection('company').findOne({ company_id: scope.companyId });
  }

  static async listProposalsForConversation(
    scope: TenantScope,
    conversationId: string,
    messageIds: string[]
  ): Promise<BusinessActionProposalDoc[]> {
    const col = getCollection<BusinessActionProposalDoc>('business_action_proposals');
    const query =
      messageIds.length > 0
        ? {
            company_id: scope.companyId,
            $or: [{ source_id: { $in: messageIds } }, { conversation_id: conversationId }],
          }
        : { company_id: scope.companyId, conversation_id: conversationId };
    return col.find(query).sort({ created_at: -1 }).limit(20).toArray();
  }
}

export const WhatsAppInboxRepository = createModuleRepoProxy(
  'whatsapp',
  MongoWhatsAppInboxRepository,
  PgWhatsAppInboxRepository
);

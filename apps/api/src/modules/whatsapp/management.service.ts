import {
  normalizePhoneNumber,
  WHATSAPP_AUTOMATION_EVENTS,
  type WhatsAppAdminPermissions,
  type WhatsAppAdminRole,
  type WhatsAppAdminUserUpsertInput,
  type WhatsAppAutomationEvent,
  type WhatsAppAutomationMode,
  type WhatsAppAutomationRuleInput,
  type WhatsAppBusinessProfile,
  type WhatsAppConversationControlInput,
  type WhatsAppEmbeddedSignupInput,
  type WhatsAppTemplateCreateInput,
} from '@insightloop/shared';
import { env } from '../../config/env.js';
import type { TenantScope } from '../../types/tenant.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { decryptSecret, encryptSecret } from '../../utils/tokenCrypto.js';
import { isPgErrorCode } from '../../db/pg/compat.js';
import { MetaApiError, MetaWhatsAppAdapter } from './meta.adapter.js';
import { WhatsAppInboxRepository } from './inbox.repository.js';
import { WhatsAppRepository } from './whatsapp.repository.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';
import {
  WhatsAppSuiteRepository,
  type WhatsAppAdminUserDoc,
  type WhatsAppAutomationRuleDoc,
  type WhatsAppOutboxJobDoc,
  type WhatsAppTemplateDoc,
} from './whatsappSuite.repository.js';

const DEFAULT_AUTOMATION_DEFAULTS: Record<
  WhatsAppAutomationEvent,
  { enabled: boolean; mode: WhatsAppAutomationMode; template_name: string; attach_pdf: boolean }
> = {
  invoice_created: { enabled: true, mode: 'auto_send', template_name: 'bill_share', attach_pdf: true },
  invoice_converted_pakka: { enabled: true, mode: 'auto_send', template_name: 'bill_share', attach_pdf: true },
  payment_received: { enabled: true, mode: 'auto_send', template_name: 'payment_receipt', attach_pdf: true },
  payment_reminder: { enabled: false, mode: 'require_approval', template_name: 'payment_reminder', attach_pdf: false },
  order_confirmed: { enabled: false, mode: 'require_approval', template_name: 'order_update', attach_pdf: false },
  order_in_production: { enabled: false, mode: 'disabled', template_name: 'order_update', attach_pdf: false },
  order_ready_to_ship: { enabled: false, mode: 'require_approval', template_name: 'order_update', attach_pdf: false },
  order_dispatched: { enabled: true, mode: 'auto_send', template_name: 'order_dispatched', attach_pdf: false },
};

export function getDefaultPermissionsForRole(role: WhatsAppAdminRole): WhatsAppAdminPermissions {
  if (role === 'owner' || role === 'admin') {
    return {
      can_view_sales: true,
      can_view_customers: true,
      can_manage_customers: true,
      can_view_inventory: true,
      can_manage_inventory: true,
      can_create_bills: true,
      can_send_invoices: true,
      can_record_payments: true,
      can_manage_orders: true,
      can_manage_workers: true,
      require_confirmation_for_writes: true,
    };
  }
  if (role === 'accountant') {
    return {
      can_view_sales: true,
      can_view_customers: true,
      can_manage_customers: false,
      can_view_inventory: true,
      can_manage_inventory: false,
      can_create_bills: true,
      can_send_invoices: true,
      can_record_payments: true,
      can_manage_orders: false,
      can_manage_workers: false,
      require_confirmation_for_writes: true,
    };
  }
  if (role === 'sales') {
    return {
      can_view_sales: true,
      can_view_customers: true,
      can_manage_customers: true,
      can_view_inventory: true,
      can_manage_inventory: false,
      can_create_bills: true,
      can_send_invoices: true,
      can_record_payments: false,
      can_manage_orders: true,
      can_manage_workers: false,
      require_confirmation_for_writes: true,
    };
  }
  if (role === 'operations') {
    return {
      can_view_sales: false,
      can_view_customers: true,
      can_manage_customers: false,
      can_view_inventory: true,
      can_manage_inventory: true,
      can_create_bills: false,
      can_send_invoices: false,
      can_record_payments: false,
      can_manage_orders: true,
      can_manage_workers: true,
      require_confirmation_for_writes: true,
    };
  }
  return {
    can_view_sales: false,
    can_view_customers: true,
    can_manage_customers: false,
    can_view_inventory: true,
    can_manage_inventory: false,
    can_create_bills: false,
    can_send_invoices: false,
    can_record_payments: false,
    can_manage_orders: false,
    can_manage_workers: false,
    require_confirmation_for_writes: true,
  };
}

function serializeTemplate(t: WhatsAppTemplateDoc) {
  return {
    id: t._id.toString(),
    waba_id: t.waba_id,
    meta_template_id: t.meta_template_id,
    name: t.name,
    category: t.category,
    language: t.language,
    status: t.status,
    rejected_reason: t.rejected_reason ?? null,
    components: t.components,
    usage_count: t.usage_count,
    last_synced_at: t.last_synced_at ? t.last_synced_at.toISOString() : null,
    updated_at: t.updated_at.toISOString(),
  };
}

function serializeAdminUser(u: WhatsAppAdminUserDoc) {
  return {
    id: u._id.toString(),
    normalized_phone: u.normalized_phone,
    display_name: u.display_name,
    email: u.email ?? null,
    role: u.role,
    permissions: u.permissions,
    is_active: u.is_active,
    last_active_at: u.last_active_at ? u.last_active_at.toISOString() : null,
    created_by: u.created_by ?? null,
    updated_at: u.updated_at.toISOString(),
  };
}

function serializeOutboxJob(j: WhatsAppOutboxJobDoc) {
  return {
    id: j._id.toString(),
    event_key: j.event_key,
    bill_id: j.bill_id ?? null,
    conversation_id: j.conversation_id ?? null,
    recipient_phone: j.recipient_phone,
    recipient_name: j.recipient_name ?? null,
    status: j.status,
    attempts: j.attempts,
    max_attempts: j.max_attempts,
    provider_message_id: j.provider_message_id ?? null,
    message_id: j.message_id ?? null,
    last_error: j.last_error ?? null,
    completed_at: j.completed_at ? j.completed_at.toISOString() : null,
    created_at: j.created_at.toISOString(),
  };
}

export class WhatsAppManagementService {
  static getOnboardingConfig() {
    const appId = (env.META_APP_ID || '').trim();
    const configId = (env.META_EMBEDDED_SIGNUP_CONFIG_ID || '').trim();
    return {
      embedded_signup_enabled: Boolean(appId && configId && env.META_APP_SECRET?.trim()),
      meta_app_id: appId || null,
      embedded_signup_config_id: configId || null,
      graph_api_version: env.META_GRAPH_API_VERSION,
      coexistence_supported: true,
      feature_status: env.WHATSAPP_ENABLED ? ('available' as const) : ('in_development' as const),
    };
  }

  static async completeEmbeddedSignup(
    scope: TenantScope,
    userEmail: string,
    input: WhatsAppEmbeddedSignupInput
  ) {
    const appId = (env.META_APP_ID || '').trim();
    const appSecret = (env.META_APP_SECRET || '').trim();
    if (!appId || !appSecret) {
      throw new ValidationError(
        'Meta Embedded Signup is not configured on this server (META_APP_ID and META_APP_SECRET are required).'
      );
    }

    const { accessToken } = await MetaWhatsAppAdapter.exchangeEmbeddedSignupCode({
      code: input.code,
      appId,
      appSecret,
      redirectUri: input.redirect_uri,
      apiVersion: env.META_GRAPH_API_VERSION,
    });

    const wabaId = (input.waba_id || '').trim();
    const phoneNumberId = (input.phone_number_id || '').trim();
    if (!wabaId || !phoneNumberId) {
      throw new ValidationError(
        'waba_id and phone_number_id from the Meta Embedded Signup session are required.'
      );
    }

    await MetaWhatsAppAdapter.subscribeAppToWaba(wabaId, accessToken, env.META_GRAPH_API_VERSION);

    let verifiedName: string | null = null;
    let qualityRating: string | null = null;
    let messagingLimitTier: string | null = null;
    let isOfficial = false;
    let coexistenceStatus: string | null = input.onboarding_mode === 'coexistence' ? 'COEXISTENCE_ACTIVE' : 'CLOUD_API_ONLY';
    let displayNumber = normalizePhoneNumber(input.display_number || '');

    try {
      const details = await MetaWhatsAppAdapter.getPhoneNumberDetails(
        phoneNumberId,
        accessToken,
        env.META_GRAPH_API_VERSION
      );
      displayNumber = normalizePhoneNumber(details.display_phone_number) || displayNumber || phoneNumberId;
      verifiedName = details.verified_name;
      qualityRating = details.quality_rating;
      messagingLimitTier = details.messaging_limit_tier;
      isOfficial = details.is_official_business_account;
      if (details.is_on_biz_app || details.platform_type === 'SMB') {
        coexistenceStatus = 'COEXISTENCE_ACTIVE';
      }
    } catch (err: unknown) {
      logger.warn({ err, companyId: scope.companyId, phoneNumberId }, 'Could not inspect phone details during Embedded Signup');
    }

    let businessProfile: WhatsAppBusinessProfile | null = null;
    try {
      businessProfile = await MetaWhatsAppAdapter.getBusinessProfile({
        phoneNumberId,
        accessToken,
        apiVersion: env.META_GRAPH_API_VERSION,
      });
    } catch {
      // SILENT-FALLBACK-REASON: Business profile read is optional during initial onboarding
    }

    const encryptedToken = encryptSecret(accessToken);
    try {
      await WhatsAppRepository.upsertConnection(scope, {
        provider: 'meta',
        onboarding_mode: coexistenceStatus === 'COEXISTENCE_ACTIVE' ? 'coexistence' : input.onboarding_mode,
        waba_id: wabaId,
        phone_number_id: phoneNumberId,
        display_number: displayNumber || phoneNumberId,
        encrypted_access_token: encryptedToken,
        permissions: ['whatsapp_business_messaging', 'whatsapp_business_management'],
        status: 'CONNECTED',
        connected_by: userEmail,
        last_error: null,
        verified_name: verifiedName,
        quality_rating: qualityRating,
        messaging_limit_tier: messagingLimitTier,
        is_official_business_account: isOfficial,
        coexistence_status: coexistenceStatus,
        business_profile: businessProfile,
      });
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

    return WhatsAppFoundationService.getConnectionStatus(scope);
  }

  static async syncBusinessProfile(scope: TenantScope) {
    const creds = await WhatsAppFoundationService.getActiveMetaCredentials(scope);
    const [phoneDetails, profile] = await Promise.all([
      MetaWhatsAppAdapter.getPhoneNumberDetails(creds.phoneNumberId, creds.accessToken, creds.apiVersion),
      MetaWhatsAppAdapter.getBusinessProfile(creds),
    ]);
    const coexistenceStatus =
      phoneDetails.is_on_biz_app || phoneDetails.platform_type === 'SMB'
        ? 'COEXISTENCE_ACTIVE'
        : 'CLOUD_API_ONLY';

    await WhatsAppRepository.updateConnectionFields(scope, {
      verified_name: phoneDetails.verified_name,
      quality_rating: phoneDetails.quality_rating,
      messaging_limit_tier: phoneDetails.messaging_limit_tier,
      is_official_business_account: phoneDetails.is_official_business_account,
      coexistence_status: coexistenceStatus,
      business_profile: profile,
      last_error: null,
    });
    return WhatsAppFoundationService.getConnectionStatus(scope);
  }

  static async updateBusinessProfile(scope: TenantScope, profile: WhatsAppBusinessProfile) {
    const creds = await WhatsAppFoundationService.getActiveMetaCredentials(scope);
    await MetaWhatsAppAdapter.updateBusinessProfile(creds, profile);
    const refreshed = await MetaWhatsAppAdapter.getBusinessProfile(creds).catch(() => profile);
    await WhatsAppRepository.updateConnectionFields(scope, {
      business_profile: refreshed,
      last_error: null,
    });
    return refreshed;
  }

  // ---- Templates ----
  static async listTemplates(scope: TenantScope) {
    const docs = await WhatsAppSuiteRepository.listTemplates(scope);
    return docs.map(serializeTemplate);
  }

  static async syncTemplatesFromMeta(scope: TenantScope) {
    const conn = await WhatsAppRepository.findConnectionByCompany(scope);
    if (!conn?.encrypted_access_token || conn.status === 'DISCONNECTED' || conn.status === 'NOT_CONNECTED') {
      throw new ValidationError('Connect a WhatsApp Business account before syncing templates.');
    }
    const accessToken = decryptSecret(conn.encrypted_access_token);
    const remote = await MetaWhatsAppAdapter.listTemplates(conn.waba_id, accessToken, env.META_GRAPH_API_VERSION);
    const saved = [];
    for (const tpl of remote) {
      const doc = await WhatsAppSuiteRepository.upsertTemplate(scope, {
        waba_id: conn.waba_id,
        meta_template_id: tpl.id || null,
        name: tpl.name,
        category: tpl.category,
        language: tpl.language,
        status: tpl.status,
        rejected_reason: tpl.rejected_reason,
        components: tpl.components,
        usage_count: 0,
        last_synced_at: new Date(),
      });
      saved.push(serializeTemplate(doc));
    }
    return saved;
  }

  static async createTemplate(scope: TenantScope, input: WhatsAppTemplateCreateInput) {
    const conn = await WhatsAppRepository.findConnectionByCompany(scope);
    if (!conn?.encrypted_access_token || conn.status === 'DISCONNECTED' || conn.status === 'NOT_CONNECTED') {
      throw new ValidationError('Connect a WhatsApp Business account before creating templates.');
    }
    const accessToken = decryptSecret(conn.encrypted_access_token);

    const components: Record<string, unknown>[] = [];
    if (input.header_type === 'DOCUMENT') {
      components.push({ type: 'HEADER', format: 'DOCUMENT' });
    } else if (input.header_type === 'TEXT' && input.header_text) {
      components.push({ type: 'HEADER', format: 'TEXT', text: input.header_text });
    }
    const bodyComponent: Record<string, unknown> = {
      type: 'BODY',
      text: input.body_text,
    };
    if (input.example_values.length > 0) {
      bodyComponent.example = { body_text: [input.example_values] };
    }
    components.push(bodyComponent);
    if (input.footer_text) {
      components.push({ type: 'FOOTER', text: input.footer_text });
    }

    const created = await MetaWhatsAppAdapter.createTemplate(
      conn.waba_id,
      accessToken,
      {
        name: input.name,
        category: input.category,
        language: input.language,
        components,
      },
      env.META_GRAPH_API_VERSION
    );

    const doc = await WhatsAppSuiteRepository.upsertTemplate(scope, {
      waba_id: conn.waba_id,
      meta_template_id: created.id || null,
      name: input.name,
      category: input.category,
      language: input.language,
      status: created.status,
      rejected_reason: null,
      components,
      usage_count: 0,
      last_synced_at: new Date(),
    });
    return serializeTemplate(doc);
  }

  static async deleteTemplate(scope: TenantScope, id: string) {
    const templates = await WhatsAppSuiteRepository.listTemplates(scope);
    const target = templates.find((t) => t._id.toString() === id);
    if (!target) {
      throw new NotFoundError('Template not found.');
    }

    const conn = await WhatsAppRepository.findConnectionByCompany(scope);
    if (conn?.encrypted_access_token && conn.status === 'CONNECTED') {
      try {
        const accessToken = decryptSecret(conn.encrypted_access_token);
        await MetaWhatsAppAdapter.deleteTemplate(
          conn.waba_id,
          accessToken,
          target.name,
          env.META_GRAPH_API_VERSION
        );
      } catch (err: unknown) {
        if (err instanceof MetaApiError && err.isAuthError) throw err;
        logger.warn({ err, companyId: scope.companyId, templateName: target.name }, 'Meta template delete returned warning; removing local record');
      }
    }

    await WhatsAppSuiteRepository.deleteTemplate(scope, id);
    return { deleted: true, id };
  }

  // ---- Automations ----
  static async listAutomationRules(scope: TenantScope) {
    const existing = await WhatsAppSuiteRepository.listAutomationRules(scope);
    const map = new Map<WhatsAppAutomationEvent, WhatsAppAutomationRuleDoc>();
    for (const r of existing) {
      map.set(r.event_key, r);
    }

    return WHATSAPP_AUTOMATION_EVENTS.map((eventKey) => {
      const saved = map.get(eventKey);
      const def = DEFAULT_AUTOMATION_DEFAULTS[eventKey];
      return {
        event_key: eventKey,
        enabled: saved ? saved.enabled : def.enabled,
        mode: saved ? saved.mode : def.mode,
        template_name: saved ? saved.template_name : def.template_name,
        language_code: saved ? saved.language_code : 'en_US',
        attach_pdf: saved ? saved.attach_pdf : def.attach_pdf,
        custom_note: saved?.custom_note ?? null,
        updated_by: saved?.updated_by ?? null,
        updated_at: saved?.updated_at ? saved.updated_at.toISOString() : null,
      };
    });
  }

  static async upsertAutomationRule(
    scope: TenantScope,
    userEmail: string,
    input: WhatsAppAutomationRuleInput
  ) {
    const saved = await WhatsAppSuiteRepository.upsertAutomationRule(scope, {
      event_key: input.event_key,
      enabled: input.enabled,
      mode: input.mode,
      template_name: input.template_name,
      language_code: input.language_code,
      attach_pdf: input.attach_pdf,
      custom_note: input.custom_note ?? null,
      updated_by: userEmail,
    });
    return {
      event_key: saved.event_key,
      enabled: saved.enabled,
      mode: saved.mode,
      template_name: saved.template_name,
      language_code: saved.language_code,
      attach_pdf: saved.attach_pdf,
      custom_note: saved.custom_note ?? null,
      updated_by: saved.updated_by ?? null,
      updated_at: saved.updated_at.toISOString(),
    };
  }

  // ---- Admin Users & RBAC ----
  static async listAdminUsers(scope: TenantScope) {
    const users = await WhatsAppSuiteRepository.listAdminUsers(scope);
    return users.map(serializeAdminUser);
  }

  static async upsertAdminUser(
    scope: TenantScope,
    actorEmail: string,
    input: WhatsAppAdminUserUpsertInput
  ) {
    const normalizedPhone = normalizePhoneNumber(input.phone);
    if (!normalizedPhone || normalizedPhone.length < 10) {
      throw new ValidationError('A valid WhatsApp phone number is required.');
    }
    const permissions = input.permissions ?? getDefaultPermissionsForRole(input.role);
    const saved = await WhatsAppSuiteRepository.upsertAdminUser(scope, {
      normalized_phone: normalizedPhone,
      display_name: input.display_name,
      email: input.email || null,
      role: input.role,
      permissions,
      is_active: input.is_active,
      created_by: actorEmail,
    });
    return serializeAdminUser(saved);
  }

  static async deleteAdminUser(scope: TenantScope, id: string) {
    const deleted = await WhatsAppSuiteRepository.deleteAdminUser(scope, id);
    if (!deleted) {
      throw new NotFoundError('Authorized admin user not found.');
    }
    return { deleted: true, id };
  }

  static async listAssistantLogs(scope: TenantScope, limit = 50) {
    const logs = await WhatsAppSuiteRepository.listAssistantLogs(scope, limit);
    return logs.map((l) => ({
      id: l._id.toString(),
      conversation_id: l.conversation_id ?? null,
      actor_phone: l.actor_phone,
      actor_name: l.actor_name ?? null,
      actor_role: l.actor_role,
      message_type: l.message_type,
      input_text: l.input_text,
      intent: l.intent,
      action_taken: l.action_taken,
      status: l.status,
      details: l.details ?? null,
      created_at: l.created_at.toISOString(),
    }));
  }

  // ---- Conversation Controls (Human Takeover & Opt-In) ----
  static async updateConversationControl(
    scope: TenantScope,
    conversationId: string,
    actorEmail: string,
    input: WhatsAppConversationControlInput
  ) {
    const existing = await WhatsAppInboxRepository.findConversationById(scope, conversationId);
    if (!existing) {
      throw new NotFoundError('Conversation not found.');
    }

    if (input.opt_in_status) {
      await WhatsAppInboxRepository.upsertContact(scope, {
        normalizedPhone: existing.normalized_phone,
        optInStatus: input.opt_in_status,
        optInSource: `dashboard:${actorEmail}`,
      });
    }

    const updated = await WhatsAppInboxRepository.updateConversationControl(scope, conversationId, {
      ...(input.automation_paused !== undefined
        ? {
            automationPaused: input.automation_paused,
            pausedBy: input.automation_paused ? actorEmail : null,
            pausedAt: input.automation_paused ? new Date() : null,
          }
        : {}),
      ...(input.assigned_to !== undefined ? { assignedTo: input.assigned_to } : {}),
      ...(input.needs_human !== undefined ? { needsHuman: input.needs_human } : {}),
    });

    const contact = await WhatsAppInboxRepository.findContactByPhone(scope, existing.normalized_phone);
    return {
      id: (updated ?? existing)._id.toString(),
      automation_paused: Boolean((updated ?? existing).automation_paused),
      paused_by: (updated ?? existing).paused_by ?? null,
      assigned_to: (updated ?? existing).assigned_to ?? null,
      needs_human: Boolean((updated ?? existing).needs_human),
      opt_in_status: contact?.opt_in_status ?? 'unknown',
    };
  }

  // ---- Analytics & Outbox ----
  static async getAnalyticsAndHealth(scope: TenantScope) {
    const [summary, outboxJobs, connection] = await Promise.all([
      WhatsAppSuiteRepository.getAnalyticsSummary(scope),
      WhatsAppSuiteRepository.listOutboxJobs(scope, 30),
      WhatsAppFoundationService.getConnectionStatus(scope),
    ]);
    return {
      summary,
      connection_health: {
        status: connection.status,
        quality_rating: connection.quality_rating ?? null,
        messaging_limit_tier: connection.messaging_limit_tier ?? null,
        coexistence_status: connection.coexistence_status ?? null,
        last_webhook_at: connection.last_webhook_at,
        last_send_at: connection.last_send_at,
        last_receive_at: connection.last_receive_at,
        last_error: connection.last_error,
      },
      outbox_jobs: outboxJobs.map(serializeOutboxJob),
    };
  }
}

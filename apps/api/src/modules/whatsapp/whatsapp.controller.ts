import type { Request, Response } from 'express';
import {
  SendInboxMessageSchema,
  WhatsAppAdminUserUpsertSchema,
  WhatsAppAutomationRuleSchema,
  WhatsAppBusinessProfileSchema,
  WhatsAppConnectSchema,
  WhatsAppConversationControlSchema,
  WhatsAppEmbeddedSignupSchema,
  WhatsAppSendReminderSchema,
  WhatsAppTemplateCreateSchema,
  WhatsAppTestSendSchema,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { WhatsAppAutomationService } from './automation.service.js';
import { WhatsAppInboxService } from './inbox.service.js';
import { WhatsAppManagementService } from './management.service.js';
import { WhatsAppRepository } from './whatsapp.repository.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';

export class WhatsAppController {
  static async getConnection(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const status = await WhatsAppFoundationService.getConnectionStatus(scope);
    res.status(200).json(status);
  }

  static getOnboardingConfig(_req: Request, res: Response): void {
    res.status(200).json(WhatsAppManagementService.getOnboardingConfig());
  }

  static async embeddedSignup(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppEmbeddedSignupSchema.parse(req.body);
    const status = await WhatsAppManagementService.completeEmbeddedSignup(
      scope,
      req.user?.email ?? 'owner',
      input
    );
    res.status(200).json(status);
  }

  static async syncProfile(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const status = await WhatsAppManagementService.syncBusinessProfile(scope);
    res.status(200).json(status);
  }

  static async updateProfile(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppBusinessProfileSchema.parse(req.body);
    const profile = await WhatsAppManagementService.updateBusinessProfile(scope, input);
    res.status(200).json(profile);
  }

  static async connect(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppConnectSchema.parse(req.body);
    const status = await WhatsAppFoundationService.connect(scope, req.user?.email ?? 'owner', input);
    res.status(200).json(status);
  }

  static async disconnect(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const status = await WhatsAppFoundationService.disconnect(scope, req.user?.email ?? 'owner');
    res.status(200).json(status);
  }

  static async testSend(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppTestSendSchema.parse(req.body);
    const result = await WhatsAppFoundationService.sendTestMessage(scope, input);
    res.status(200).json(result);
  }

  static async listConversations(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const q = req.query as Record<string, string | undefined>;
    const conversations = await WhatsAppInboxService.listConversations(scope, {
      search: q.search,
      unreadOnly: q.unreadOnly === 'true',
      intent: q.intent || undefined,
      processingStatus: q.processingStatus || undefined,
      hasCustomerMatch:
        q.hasCustomerMatch === 'true'
          ? true
          : q.hasCustomerMatch === 'false'
          ? false
          : undefined,
    });
    res.status(200).json(conversations);
  }

  static async listContacts(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const contacts = await WhatsAppInboxService.listContacts(scope);
    res.status(200).json(contacts);
  }

  static async getConversationMessages(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const detail = await WhatsAppInboxService.getConversationDetail(scope, id);
    res.status(200).json(detail);
  }

  static async updateConversationControl(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const input = WhatsAppConversationControlSchema.parse(req.body);
    const updated = await WhatsAppManagementService.updateConversationControl(
      scope,
      id,
      req.user?.email ?? 'owner',
      input
    );
    res.status(200).json(updated);
  }

  static async sendMessage(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = SendInboxMessageSchema.parse(req.body);
    const creds = await WhatsAppFoundationService.getActiveMetaCredentials(scope);
    const msg = await WhatsAppInboxService.sendInboxMessage(scope, creds, input, async (errMsg) => {
      await WhatsAppRepository.updateConnectionFields(scope, {
        status: 'REAUTH_REQUIRED',
        last_error: errMsg,
      });
    });
    res.status(201).json(msg);
  }

  static async sendPaymentReminder(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppSendReminderSchema.parse(req.body);
    const result = await WhatsAppAutomationService.sendPaymentReminder(scope, input);
    res.status(200).json(result);
  }

  static async getMedia(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const messageId = req.params.messageId as string;
    const { buffer, mimeType, filename } = await WhatsAppInboxService.getPrivateMedia(scope, messageId);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.status(200).send(buffer);
  }

  // ---- Templates ----
  static async listTemplates(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const templates = await WhatsAppManagementService.listTemplates(scope);
    res.status(200).json(templates);
  }

  static async syncTemplates(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const templates = await WhatsAppManagementService.syncTemplatesFromMeta(scope);
    res.status(200).json(templates);
  }

  static async createTemplate(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppTemplateCreateSchema.parse(req.body);
    const created = await WhatsAppManagementService.createTemplate(scope, input);
    res.status(201).json(created);
  }

  static async deleteTemplate(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const result = await WhatsAppManagementService.deleteTemplate(scope, id);
    res.status(200).json(result);
  }

  // ---- Automations ----
  static async listAutomations(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const rules = await WhatsAppManagementService.listAutomationRules(scope);
    res.status(200).json(rules);
  }

  static async upsertAutomation(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppAutomationRuleSchema.parse(req.body);
    const saved = await WhatsAppManagementService.upsertAutomationRule(
      scope,
      req.user?.email ?? 'owner',
      input
    );
    res.status(200).json(saved);
  }

  // ---- Admin Assistant Users & Logs ----
  static async listAdminUsers(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const users = await WhatsAppManagementService.listAdminUsers(scope);
    res.status(200).json(users);
  }

  static async upsertAdminUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppAdminUserUpsertSchema.parse(req.body);
    const saved = await WhatsAppManagementService.upsertAdminUser(
      scope,
      req.user?.email ?? 'owner',
      input
    );
    res.status(200).json(saved);
  }

  static async deleteAdminUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const result = await WhatsAppManagementService.deleteAdminUser(scope, id);
    res.status(200).json(result);
  }

  static async listAssistantLogs(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const logs = await WhatsAppManagementService.listAssistantLogs(scope);
    res.status(200).json(logs);
  }

  // ---- Analytics & Outbox ----
  static async getAnalytics(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const data = await WhatsAppManagementService.getAnalyticsAndHealth(scope);
    res.status(200).json(data);
  }

  static async retryOutboxJob(req: Request, res: Response): Promise<void> {
    WhatsAppFoundationService.assertFeatureAvailable();
    const scope: TenantScope = { companyId: req.companyId! };
    const jobId = req.params.id as string;
    const job = await WhatsAppAutomationService.retryOutboxJob(scope, jobId);
    res.status(200).json({
      id: job._id.toString(),
      status: job.status,
      attempts: job.attempts,
      provider_message_id: job.provider_message_id ?? null,
      last_error: job.last_error ?? null,
    });
  }

  // ---- Webhooks ----
  static verifyWebhook(req: Request, res: Response): void {
    const challenge = WhatsAppFoundationService.verifyWebhookChallenge(req.query);
    res.status(200).type('text/plain').send(challenge);
  }

  static async receiveWebhook(req: Request, res: Response): Promise<void> {
    const signatureHeader =
      typeof req.headers['x-hub-signature-256'] === 'string'
        ? req.headers['x-hub-signature-256']
        : undefined;
    const result = await WhatsAppFoundationService.ingestWebhook(req.rawBody, signatureHeader, req.body);
    res.status(200).json(result);
  }
}

import type { Request, Response } from 'express';
import {
  SendInboxMessageSchema,
  WhatsAppConnectSchema,
  WhatsAppTestSendSchema,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';
import { WhatsAppInboxService } from './inbox.service.js';
import { WhatsAppRepository } from './whatsapp.repository.js';

export class WhatsAppController {
  static async getConnection(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const status = await WhatsAppFoundationService.getConnectionStatus(scope);
    res.status(200).json(status);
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

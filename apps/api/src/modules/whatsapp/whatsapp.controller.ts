import type { Request, Response } from 'express';
import { WhatsAppConnectSchema, WhatsAppTestSendSchema } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { WhatsAppFoundationService } from './whatsapp.service.js';

export class WhatsAppController {
  static async getConnection(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const status = await WhatsAppFoundationService.getConnectionStatus(scope);
    res.status(200).json(status);
  }

  static async connect(req: Request, res: Response): Promise<void> {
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
    const scope: TenantScope = { companyId: req.companyId! };
    const input = WhatsAppTestSendSchema.parse(req.body);
    const result = await WhatsAppFoundationService.sendTestMessage(scope, input);
    res.status(200).json(result);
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

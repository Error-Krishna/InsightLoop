import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { createKeyRateLimiter } from '../../middleware/rateLimiter.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { WhatsAppController } from './whatsapp.controller.js';

const sendRateLimiter = createKeyRateLimiter({
  namespace: 'whatsapp_send',
  windowMs: 60 * 1000,
  maxRequests: 60,
});

const webhookRateLimiter = createKeyRateLimiter({
  namespace: 'whatsapp_webhook',
  windowMs: 60 * 1000,
  maxRequests: 240,
});

export const whatsappRouter = Router();

whatsappRouter.use(requireAuth);

whatsappRouter.get('/connection', asyncHandler(WhatsAppController.getConnection));
whatsappRouter.post('/connect', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.connect));
whatsappRouter.post('/disconnect', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.disconnect));
whatsappRouter.post('/test-send', sendRateLimiter, asyncHandler(WhatsAppController.testSend));
whatsappRouter.get('/conversations', asyncHandler(WhatsAppController.listConversations));
whatsappRouter.get('/contacts', asyncHandler(WhatsAppController.listContacts));
whatsappRouter.get('/conversations/:id/messages', asyncHandler(WhatsAppController.getConversationMessages));
whatsappRouter.post('/messages', sendRateLimiter, asyncHandler(WhatsAppController.sendMessage));
whatsappRouter.get('/media/:messageId', asyncHandler(WhatsAppController.getMedia));

export const whatsappWebhookRouter = Router();

whatsappWebhookRouter.get('/', (req, res) => {
  WhatsAppController.verifyWebhook(req, res);
});
whatsappWebhookRouter.post('/', webhookRateLimiter, asyncHandler(WhatsAppController.receiveWebhook));

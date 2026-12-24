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
whatsappRouter.get('/onboarding/config', (req, res) => {
  WhatsAppController.getOnboardingConfig(req, res);
});
whatsappRouter.post('/onboarding/embedded-signup', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.embeddedSignup));
whatsappRouter.post('/profile/sync', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.syncProfile));
whatsappRouter.put('/profile', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.updateProfile));
whatsappRouter.post('/connect', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.connect));
whatsappRouter.post('/disconnect', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.disconnect));
whatsappRouter.post('/test-send', sendRateLimiter, asyncHandler(WhatsAppController.testSend));

whatsappRouter.get('/conversations', asyncHandler(WhatsAppController.listConversations));
whatsappRouter.get('/contacts', asyncHandler(WhatsAppController.listContacts));
whatsappRouter.get('/conversations/:id/messages', asyncHandler(WhatsAppController.getConversationMessages));
whatsappRouter.put('/conversations/:id/control', asyncHandler(WhatsAppController.updateConversationControl));
whatsappRouter.post('/messages', sendRateLimiter, asyncHandler(WhatsAppController.sendMessage));
whatsappRouter.post('/reminders', sendRateLimiter, asyncHandler(WhatsAppController.sendPaymentReminder));
whatsappRouter.get('/media/:messageId', asyncHandler(WhatsAppController.getMedia));

whatsappRouter.get('/templates', asyncHandler(WhatsAppController.listTemplates));
whatsappRouter.post('/templates/sync', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.syncTemplates));
whatsappRouter.post('/templates', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.createTemplate));
whatsappRouter.delete('/templates/:id', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.deleteTemplate));

whatsappRouter.get('/automations', asyncHandler(WhatsAppController.listAutomations));
whatsappRouter.put('/automations', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.upsertAutomation));

whatsappRouter.get('/admin-users', asyncHandler(WhatsAppController.listAdminUsers));
whatsappRouter.post('/admin-users', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.upsertAdminUser));
whatsappRouter.delete('/admin-users/:id', requireRole(['owner', 'admin']), asyncHandler(WhatsAppController.deleteAdminUser));
whatsappRouter.get('/assistant-logs', asyncHandler(WhatsAppController.listAssistantLogs));

whatsappRouter.get('/analytics', asyncHandler(WhatsAppController.getAnalytics));
whatsappRouter.post('/outbox/:id/retry', sendRateLimiter, asyncHandler(WhatsAppController.retryOutboxJob));

export const whatsappWebhookRouter = Router();

whatsappWebhookRouter.get('/', (req, res) => {
  WhatsAppController.verifyWebhook(req, res);
});
whatsappWebhookRouter.post('/', webhookRateLimiter, asyncHandler(WhatsAppController.receiveWebhook));

import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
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

whatsappRouter.get('/connection', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.getConnection));
whatsappRouter.get('/onboarding/config', requirePermission('whatsapp.view'), (req, res) => {
  WhatsAppController.getOnboardingConfig(req, res);
});
whatsappRouter.post('/onboarding/embedded-signup', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.embeddedSignup));
whatsappRouter.post('/profile/sync', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.syncProfile));
whatsappRouter.put('/profile', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.updateProfile));
whatsappRouter.post('/connect', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.connect));
whatsappRouter.post('/disconnect', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.disconnect));
whatsappRouter.post('/test-send', requirePermission('whatsapp.create'), sendRateLimiter, asyncHandler(WhatsAppController.testSend));

whatsappRouter.get('/conversations', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listConversations));
whatsappRouter.get('/contacts', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listContacts));
whatsappRouter.get('/conversations/:id/messages', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.getConversationMessages));
whatsappRouter.put('/conversations/:id/control', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.updateConversationControl));
whatsappRouter.post('/messages', requirePermission('whatsapp.create'), sendRateLimiter, asyncHandler(WhatsAppController.sendMessage));
whatsappRouter.post('/reminders', requirePermission('whatsapp.create'), sendRateLimiter, asyncHandler(WhatsAppController.sendPaymentReminder));
whatsappRouter.get('/media/:messageId', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.getMedia));

whatsappRouter.get('/templates', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listTemplates));
whatsappRouter.post('/templates/sync', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.syncTemplates));
whatsappRouter.post('/templates', requirePermission('whatsapp.create'), asyncHandler(WhatsAppController.createTemplate));
whatsappRouter.delete('/templates/:id', requirePermission('whatsapp.delete'), asyncHandler(WhatsAppController.deleteTemplate));

whatsappRouter.get('/automations', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listAutomations));
whatsappRouter.put('/automations', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.upsertAutomation));

whatsappRouter.get('/admin-users', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listAdminUsers));
whatsappRouter.post('/admin-users', requirePermission('whatsapp.edit'), asyncHandler(WhatsAppController.upsertAdminUser));
whatsappRouter.delete('/admin-users/:id', requirePermission('whatsapp.delete'), asyncHandler(WhatsAppController.deleteAdminUser));
whatsappRouter.get('/assistant-logs', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.listAssistantLogs));

whatsappRouter.get('/analytics', requirePermission('whatsapp.view'), asyncHandler(WhatsAppController.getAnalytics));
whatsappRouter.post('/outbox/:id/retry', requirePermission('whatsapp.create'), sendRateLimiter, asyncHandler(WhatsAppController.retryOutboxJob));

export const whatsappWebhookRouter = Router();

whatsappWebhookRouter.get('/', (req, res) => {
  WhatsAppController.verifyWebhook(req, res);
});
whatsappWebhookRouter.post('/', webhookRateLimiter, asyncHandler(WhatsAppController.receiveWebhook));

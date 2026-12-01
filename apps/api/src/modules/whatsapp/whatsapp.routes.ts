import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { WhatsAppController } from './whatsapp.controller.js';

export const whatsappRouter = Router();

whatsappRouter.use(requireAuth);

whatsappRouter.get('/connection', asyncHandler(WhatsAppController.getConnection));
whatsappRouter.post('/connect', asyncHandler(WhatsAppController.connect));
whatsappRouter.post('/disconnect', asyncHandler(WhatsAppController.disconnect));
whatsappRouter.post('/test-send', asyncHandler(WhatsAppController.testSend));

export const whatsappWebhookRouter = Router();

whatsappWebhookRouter.get('/', (req, res) => {
  WhatsAppController.verifyWebhook(req, res);
});
whatsappWebhookRouter.post('/', asyncHandler(WhatsAppController.receiveWebhook));

import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { LedgerController } from './ledger.controller.js';

export const ledgerRouter = Router();

ledgerRouter.use(requireAuth);

ledgerRouter.get('/entries', asyncHandler(LedgerController.listEntries));
ledgerRouter.get('/reconcile', asyncHandler(LedgerController.reconcile));
ledgerRouter.post('/groups/:groupId/reverse', requireRole(['owner', 'admin']), asyncHandler(LedgerController.reverseGroup));

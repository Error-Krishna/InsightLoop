import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { LedgerController } from './ledger.controller.js';

export const ledgerRouter = Router();

ledgerRouter.use(requireAuth);

ledgerRouter.get('/entries', requirePermission('financial_ledger.view'), asyncHandler(LedgerController.listEntries));
ledgerRouter.get('/reconcile', requirePermission('financial_ledger.view'), asyncHandler(LedgerController.reconcile));
ledgerRouter.post('/groups/:groupId/reverse', requirePermission('financial_ledger.approve'), asyncHandler(LedgerController.reverseGroup));

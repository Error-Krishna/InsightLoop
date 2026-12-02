import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { createKeyRateLimiter } from '../../middleware/rateLimiter.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApprovalsController } from './approvals.controller.js';

const approvalRateLimiter = createKeyRateLimiter({
  namespace: 'business_action_approval',
  windowMs: 60 * 1000,
  maxRequests: 60,
});

export const businessActionsRouter = Router();

businessActionsRouter.use(requireAuth);

businessActionsRouter.get('/', asyncHandler(ApprovalsController.listProposals));
businessActionsRouter.get('/:id', asyncHandler(ApprovalsController.getProposal));
businessActionsRouter.patch('/:id', requireRole(['owner', 'admin']), asyncHandler(ApprovalsController.editProposal));
businessActionsRouter.post(
  '/:id/approve',
  requireRole(['owner', 'admin']),
  approvalRateLimiter,
  asyncHandler(ApprovalsController.approveProposal)
);
businessActionsRouter.post(
  '/:id/reject',
  requireRole(['owner', 'admin']),
  approvalRateLimiter,
  asyncHandler(ApprovalsController.rejectProposal)
);
businessActionsRouter.get('/:id/audit', asyncHandler(ApprovalsController.getAudit));

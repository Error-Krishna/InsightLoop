import { Router } from 'express';
import { UpsertApprovalRuleSchema } from '@insightloop/shared';
import { requireAuth } from '../../middleware/auth.js';
import { requireOwner, requirePermission } from '../../middleware/requireRole.js';
import { createKeyRateLimiter } from '../../middleware/rateLimiter.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApprovalsController } from './approvals.controller.js';

const approvalRateLimiter = createKeyRateLimiter({
  namespace: 'business_action_approval',
  windowMs: 60 * 1000,
  maxRequests: 60,
});

export const businessActionsRouter = Router();

businessActionsRouter.use(requireAuth);

// Approval policy rules (must be registered before /:id)
businessActionsRouter.get('/rules', requirePermission('approvals.view'), asyncHandler(ApprovalsController.listRules));
businessActionsRouter.put(
  '/rules/:actionType',
  requireOwner,
  validateRequest({ body: UpsertApprovalRuleSchema }),
  asyncHandler(ApprovalsController.upsertRule)
);

businessActionsRouter.get(
  '/',
  requirePermission(['approvals.view', 'business_actions.view'], 'any'),
  asyncHandler(ApprovalsController.listProposals)
);
businessActionsRouter.get(
  '/:id',
  requirePermission(['approvals.view', 'business_actions.view'], 'any'),
  asyncHandler(ApprovalsController.getProposal)
);
businessActionsRouter.patch(
  '/:id',
  requirePermission(['approvals.approve', 'business_actions.edit'], 'any'),
  asyncHandler(ApprovalsController.editProposal)
);
businessActionsRouter.post(
  '/:id/approve',
  requirePermission('approvals.approve'),
  approvalRateLimiter,
  asyncHandler(ApprovalsController.approveProposal)
);
businessActionsRouter.post(
  '/:id/reject',
  requirePermission('approvals.approve'),
  approvalRateLimiter,
  asyncHandler(ApprovalsController.rejectProposal)
);
businessActionsRouter.get(
  '/:id/audit',
  requirePermission(['approvals.view', 'business_actions.view', 'audit_logs.view'], 'any'),
  asyncHandler(ApprovalsController.getAudit)
);

import { Router } from 'express';
import { DashboardController } from './dashboard.controller.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const dashboardRouter = Router();

dashboardRouter.use(requireAuth);

dashboardRouter.get('/overview', requirePermission('dashboard.view'), asyncHandler(DashboardController.getOverview));
dashboardRouter.get('/summary', requirePermission('dashboard.view'), asyncHandler(DashboardController.getSummary));
dashboardRouter.get(
  '/rev-exp',
  requirePermission(['reports.view', 'financial_ledger.view', 'bills.view'], 'any'),
  asyncHandler(DashboardController.getRevExp)
);
dashboardRouter.get(
  '/profit-trends',
  requirePermission(['reports.view', 'financial_ledger.view', 'bills.view'], 'any'),
  asyncHandler(DashboardController.getProfitTrends)
);
dashboardRouter.get(
  '/workers',
  requirePermission(['workers.view', 'dashboard.view'], 'any'),
  asyncHandler(DashboardController.getWorkers)
);
dashboardRouter.get(
  '/top-workers',
  requirePermission(['workers.view', 'dashboard.view'], 'any'),
  asyncHandler(DashboardController.getTopWorkers)
);
dashboardRouter.get('/export/:type', requirePermission('exports.export'), asyncHandler(DashboardController.exportReport));

import { Router } from 'express';
import { WorkersController } from './workers.controller.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const workersRouter = Router();

workersRouter.use(requireAuth);

// 1. Workers Collection
workersRouter.get('/', requirePermission(['workers.view', 'production.view'], 'any'), asyncHandler(WorkersController.listWorkers));
workersRouter.post('/', requirePermission('workers.create'), asyncHandler(WorkersController.createWorker));

// 2. Specific actions (batches & complete)
workersRouter.post(
  '/materials/:assignment_id/batches',
  requirePermission(['production.create', 'production.edit'], 'any'),
  asyncHandler(WorkersController.addBatch)
);
workersRouter.post(
  '/materials/:assignment_id/issues',
  requirePermission(['production.create', 'production.edit'], 'any'),
  asyncHandler(WorkersController.issueRawMaterial)
);
workersRouter.put(
  '/materials/:assignment_id/complete',
  requirePermission('production.edit'),
  asyncHandler(WorkersController.completeAssignment)
);
workersRouter.put(
  '/materials/:assignment_id/cancel',
  requirePermission(['production.delete', 'production.edit'], 'any'),
  asyncHandler(WorkersController.cancelAssignment)
);
workersRouter.put(
  '/payments/:payment_id/mark-paid',
  requirePermission(['payroll.edit', 'payments.create'], 'any'),
  asyncHandler(WorkersController.markPaymentPaid)
);
workersRouter.post(
  '/payments/:payment_id/record-payment',
  requirePermission(['payroll.edit', 'payments.create'], 'any'),
  asyncHandler(WorkersController.recordPartialPayment)
);

// 3. Worker-scoped sub-routes
workersRouter.get(
  '/:worker_id/materials',
  requirePermission(['workers.view', 'production.view'], 'any'),
  asyncHandler(WorkersController.listMaterials)
);
workersRouter.post(
  '/:worker_id/materials',
  requirePermission('production.create'),
  asyncHandler(WorkersController.createMaterial)
);
workersRouter.get('/:worker_id/payments', requirePermission('payroll.view'), asyncHandler(WorkersController.listPayments));
workersRouter.post(
  '/:worker_id/payments',
  requirePermission(['payroll.create', 'payments.create'], 'any'),
  asyncHandler(WorkersController.createPayment)
);

// 4. Worker Detail
workersRouter.get(
  '/:worker_id',
  requirePermission(['workers.view', 'production.view'], 'any'),
  asyncHandler(WorkersController.getWorker)
);
workersRouter.put('/:worker_id', requirePermission('workers.edit'), asyncHandler(WorkersController.updateWorker));
workersRouter.delete('/:worker_id', requirePermission('workers.delete'), asyncHandler(WorkersController.deleteWorker));

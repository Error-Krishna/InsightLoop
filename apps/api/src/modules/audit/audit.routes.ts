import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { MethodNotAllowedError } from '../../utils/errors.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { AuditController } from './audit.controller.js';

export const auditRouter = Router();

auditRouter.use(requireAuth);

auditRouter.get('/', requirePermission('audit_logs.view'), asyncHandler(AuditController.listLogs));

// Audit logs are strictly append-only through internal application services.
auditRouter.all('*', () => {
  throw new MethodNotAllowedError('Audit logs are immutable and cannot be modified or deleted.');
});

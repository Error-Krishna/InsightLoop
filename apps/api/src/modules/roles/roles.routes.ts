import { Router } from 'express';
import { CreateRoleSchema, SecuritySettingsSchema, UpdateRoleSchema } from '@insightloop/shared';
import { requireAuth } from '../../middleware/auth.js';
import { requireOwner, requirePermission } from '../../middleware/requireRole.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { RolesController } from './roles.controller.js';

export const rolesRouter = Router();

rolesRouter.use(requireAuth);

rolesRouter.get('/permissions', requirePermission('roles.view'), RolesController.getPermissionsCatalog);
rolesRouter.get(
  '/security-settings',
  requirePermission(['roles.view', 'settings.view'], 'any'),
  asyncHandler(RolesController.getSecuritySettings)
);
rolesRouter.put(
  '/security-settings',
  requireOwner,
  validateRequest({ body: SecuritySettingsSchema }),
  asyncHandler(RolesController.updateSecuritySettings)
);
rolesRouter.get('/', requirePermission('roles.view'), asyncHandler(RolesController.listRoles));
rolesRouter.post(
  '/',
  requirePermission('roles.create'),
  validateRequest({ body: CreateRoleSchema }),
  asyncHandler(RolesController.createRole)
);
rolesRouter.patch(
  '/:id',
  requirePermission('roles.edit'),
  validateRequest({ body: UpdateRoleSchema }),
  asyncHandler(RolesController.updateRole)
);
rolesRouter.delete('/:id', requirePermission('roles.delete'), asyncHandler(RolesController.deleteRole));

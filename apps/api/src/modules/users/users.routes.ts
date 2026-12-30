import { Router } from 'express';
import { CreateStaffUserSchema, UpdateStaffUserSchema } from '@insightloop/shared';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { UsersController } from './users.controller.js';

export const usersRouter = Router();

usersRouter.use(requireAuth);

usersRouter.get('/', requirePermission('users.view'), asyncHandler(UsersController.listUsers));
usersRouter.get('/:id', requirePermission('users.view'), asyncHandler(UsersController.getUser));
usersRouter.get('/:id/sessions', requirePermission('users.view'), asyncHandler(UsersController.getSessionsAndHistory));
usersRouter.post(
  '/',
  requirePermission('users.create'),
  validateRequest({ body: CreateStaffUserSchema }),
  asyncHandler(UsersController.createUser)
);
usersRouter.patch(
  '/:id',
  requirePermission('users.edit'),
  validateRequest({ body: UpdateStaffUserSchema }),
  asyncHandler(UsersController.updateUser)
);
usersRouter.post('/:id/deactivate', requirePermission('users.edit'), asyncHandler(UsersController.deactivateUser));
usersRouter.post('/:id/reactivate', requirePermission('users.edit'), asyncHandler(UsersController.reactivateUser));
usersRouter.post('/:id/revoke-sessions', requirePermission('users.edit'), asyncHandler(UsersController.revokeSessions));
usersRouter.post('/:id/reset-password', requirePermission('users.edit'), asyncHandler(UsersController.generateResetToken));

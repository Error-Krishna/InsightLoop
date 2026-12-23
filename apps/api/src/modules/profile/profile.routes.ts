import { Router } from 'express';
import multer from 'multer';
import { ProfileUpdateSchema, WorkspaceSettingsSchema } from '@insightloop/shared';
import { ProfileController } from './profile.controller.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});
export const profileRouter = Router();

profileRouter.use(requireAuth);

profileRouter.get('/', asyncHandler(ProfileController.getProfile));
profileRouter.put(
  '/',
  upload.fields([
    { name: 'logo', maxCount: 1 },
    { name: 'stamp', maxCount: 1 },
    { name: 'signature', maxCount: 1 },
  ]),
  validateRequest({ body: ProfileUpdateSchema.passthrough() }),
  asyncHandler(ProfileController.updateProfile)
);
profileRouter.get('/settings', asyncHandler(ProfileController.getSettings));
profileRouter.put(
  '/settings',
  requireRole(['owner', 'admin']),
  validateRequest({ body: WorkspaceSettingsSchema.passthrough() }),
  asyncHandler(ProfileController.updateSettings)
);

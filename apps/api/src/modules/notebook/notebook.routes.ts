import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { createKeyRateLimiter } from '../../middleware/rateLimiter.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { NotebookController } from './notebook.controller.js';

const notebookRateLimiter = createKeyRateLimiter({
  namespace: 'ai_notebook_create',
  windowMs: 60 * 1000,
  maxRequests: 30,
});

export const businessNotesRouter = Router();

businessNotesRouter.use(requireAuth);

businessNotesRouter.get('/', requirePermission('ai_notebook.view'), asyncHandler(NotebookController.listNotes));
businessNotesRouter.post('/', requirePermission('ai_notebook.create'), notebookRateLimiter, asyncHandler(NotebookController.createNote));
businessNotesRouter.get('/:id', requirePermission('ai_notebook.view'), asyncHandler(NotebookController.getNote));
businessNotesRouter.post('/:id/retry', requirePermission('ai_notebook.create'), notebookRateLimiter, asyncHandler(NotebookController.retryNote));
businessNotesRouter.post('/:id/followup', requirePermission('ai_notebook.create'), notebookRateLimiter, asyncHandler(NotebookController.followupNote));

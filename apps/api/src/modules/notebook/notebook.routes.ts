import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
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

businessNotesRouter.get('/', asyncHandler(NotebookController.listNotes));
businessNotesRouter.post('/', notebookRateLimiter, asyncHandler(NotebookController.createNote));
businessNotesRouter.get('/:id', asyncHandler(NotebookController.getNote));
businessNotesRouter.post('/:id/retry', notebookRateLimiter, asyncHandler(NotebookController.retryNote));
businessNotesRouter.post('/:id/followup', notebookRateLimiter, asyncHandler(NotebookController.followupNote));

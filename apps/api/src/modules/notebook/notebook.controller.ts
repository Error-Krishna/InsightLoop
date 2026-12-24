import type { Request, Response } from 'express';
import { CreateBusinessNoteSchema, FollowupBusinessNoteSchema } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { NotebookService } from './notebook.service.js';

export class NotebookController {
  static async listNotes(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const q = req.query as Record<string, string | undefined>;
    const notes = await NotebookService.listNotes(scope, {
      channel: q.channel || undefined,
      status: q.status || undefined,
      intent: q.intent || undefined,
      search: q.search || undefined,
    });
    res.status(200).json(notes);
  }

  static async createNote(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = CreateBusinessNoteSchema.parse(req.body);
    const result = await NotebookService.createWebsiteNote(scope, req.user?.email ?? 'owner', input.text);
    res.status(201).json(result);
  }

  static async getNote(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await NotebookService.getNoteDetail(scope, req.params.id as string);
    res.status(200).json(result);
  }

  static async retryNote(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await NotebookService.retryNote(scope, req.params.id as string);
    res.status(200).json(result);
  }

  static async followupNote(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = FollowupBusinessNoteSchema.parse(req.body);
    const result = await NotebookService.followupNote(
      scope,
      req.params.id as string,
      input.answer,
      req.user?.email ?? 'owner'
    );
    res.status(200).json(result);
  }
}

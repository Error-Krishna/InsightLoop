import type { Request, Response } from 'express';
import type { TenantScope } from '../../types/tenant.js';
import { AuditService } from './audit.service.js';

export class AuditController {
  static async listLogs(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const q = req.query as Record<string, string | undefined>;
    const limit = q.limit ? Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), 200) : 50;
    const offset = q.offset ? Math.max(parseInt(q.offset, 10) || 0, 0) : 0;

    const result = await AuditService.listLogs(scope, {
      module: q.module || undefined,
      action: q.action || undefined,
      actorUserId: q.actor_user_id || undefined,
      entityType: q.entity_type || undefined,
      entityId: q.entity_id || undefined,
      search: q.search || undefined,
      limit,
      offset,
    });

    res.status(200).json(result);
  }
}

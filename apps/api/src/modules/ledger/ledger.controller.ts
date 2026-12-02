import type { Request, Response } from 'express';
import { LedgerReversalSchema } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { LedgerService } from './ledger.service.js';

export class LedgerController {
  static async listEntries(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const entries = await LedgerService.listEntries(scope);
    res.status(200).json(entries);
  }

  static async reconcile(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const report = await LedgerService.reconcile(scope);
    res.status(200).json(report);
  }

  static async reverseGroup(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const groupId = req.params.groupId as string;
    const input = LedgerReversalSchema.parse(req.body);
    const result = await LedgerService.reverseGroup(scope, groupId, req.user?.email ?? 'owner', input.reason);
    res.status(200).json(result);
  }
}

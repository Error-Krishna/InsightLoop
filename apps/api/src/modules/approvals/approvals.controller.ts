import type { Request, Response } from 'express';
import { ApproveProposalSchema, EditProposalSchema, RejectProposalSchema } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { ApprovalsService } from './approvals.service.js';

export class ApprovalsController {
  static async listProposals(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const q = req.query as Record<string, string | undefined>;
    const result = await ApprovalsService.listProposals(scope, {
      status: q.status || undefined,
      sourceType: q.sourceType || undefined,
    });
    res.status(200).json(result);
  }

  static async getProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const detail = await ApprovalsService.getProposalDetail(scope, req.params.id as string);
    res.status(200).json(detail);
  }

  static async editProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = EditProposalSchema.parse(req.body);
    const updated = await ApprovalsService.editProposal(scope, req.params.id as string, input, {
      email: req.user?.email ?? 'owner',
      role: req.user?.role ?? 'owner',
    });
    res.status(200).json(updated);
  }

  static async approveProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = ApproveProposalSchema.parse(req.body);
    const result = await ApprovalsService.approveAndExecute(scope, req.params.id as string, input, {
      email: req.user?.email ?? 'owner',
      role: req.user?.role ?? 'owner',
      userId: req.user?.user_id ?? req.user?.email ?? 'owner',
    });
    res.status(200).json(result);
  }

  static async rejectProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = RejectProposalSchema.parse(req.body ?? {});
    const result = await ApprovalsService.rejectProposal(scope, req.params.id as string, input, {
      email: req.user?.email ?? 'owner',
      role: req.user?.role ?? 'owner',
    });
    res.status(200).json(result);
  }

  static async getAudit(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const logs = await ApprovalsService.getAuditHistory(scope, req.params.id as string);
    res.status(200).json(logs);
  }
}

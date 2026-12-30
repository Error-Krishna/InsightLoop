import type { Request, Response } from 'express';
import {
  ApproveProposalSchema,
  EditProposalSchema,
  RejectProposalSchema,
  type UpsertApprovalRuleInput,
  type UserRole,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { AuditService } from '../audit/audit.service.js';
import { ApprovalRulesService } from './approvalRules.service.js';
import { ApprovalsService } from './approvals.service.js';

export class ApprovalsController {
  static async listRules(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const rules = await ApprovalRulesService.listRules(scope);
    res.status(200).json(rules);
  }

  static async upsertRule(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const actionType = req.params.actionType as string;
    const rule = await ApprovalRulesService.upsertRule(
      scope,
      req.auth!,
      actionType,
      req.body as UpsertApprovalRuleInput
    );
    res.status(200).json(rule);
  }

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
      email: req.auth?.email ?? req.user?.email ?? 'owner',
      role: (req.auth?.primaryRoleSlug ?? req.user?.role ?? 'owner') as UserRole,
    });
    await AuditService.recordFromRequest(req, {
      action: 'UPDATE',
      module: 'approvals',
      entityType: 'business_action_proposal',
      entityId: req.params.id as string,
      newValues: input,
    });
    res.status(200).json(updated);
  }

  static async approveProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = ApproveProposalSchema.parse(req.body);
    const result = await ApprovalsService.approveAndExecute(scope, req.params.id as string, input, {
      email: req.auth?.email ?? req.user?.email ?? 'owner',
      role: (req.auth?.primaryRoleSlug ?? req.user?.role ?? 'owner') as UserRole,
      userId: req.auth?.userId ?? req.user?.user_id ?? req.user?.email ?? 'owner',
    });
    await AuditService.recordFromRequest(req, {
      action: 'APPROVE',
      module: 'approvals',
      entityType: 'business_action_proposal',
      entityId: req.params.id as string,
      newValues: { status: result.status, executed_record_ids: result.executed_record_ids },
    });
    res.status(200).json(result);
  }

  static async rejectProposal(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = RejectProposalSchema.parse(req.body ?? {});
    const result = await ApprovalsService.rejectProposal(scope, req.params.id as string, input, {
      email: req.auth?.email ?? req.user?.email ?? 'owner',
      role: (req.auth?.primaryRoleSlug ?? req.user?.role ?? 'owner') as UserRole,
    });
    await AuditService.recordFromRequest(req, {
      action: 'REJECT',
      module: 'approvals',
      entityType: 'business_action_proposal',
      entityId: req.params.id as string,
      newValues: { status: result.status, reason: input.reason ?? null },
    });
    res.status(200).json(result);
  }

  static async getAudit(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const logs = await ApprovalsService.getAuditHistory(scope, req.params.id as string);
    res.status(200).json(logs);
  }
}

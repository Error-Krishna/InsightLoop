import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { LedgerReversalSchema } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { ApprovalRulesService } from '../approvals/approvalRules.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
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

    const approvalCheck = await ApprovalRulesService.requiresApprovalForAction(
      scope,
      'PAYMENT_REVERSAL',
      null,
      req.auth
    );

    if (approvalCheck.required) {
      const proposal = await ApprovalsService.createProposal(scope, {
        sourceType: 'business_note',
        sourceId: `direct:ledger_reversal:${groupId}:${Date.now()}`,
        sourceChannel: 'website',
        actorLabel: req.auth?.email ?? req.user?.email ?? 'staff',
        originalText: `Reverse ledger group ${groupId}: ${input.reason}`,
        intent: 'LEDGER_MANAGEMENT',
        confidence: 1,
        rationale: `Requires approval per ${approvalCheck.rule?.label ?? 'PAYMENT_REVERSAL'} policy.`,
        operations: [
          {
            action_id: crypto.randomUUID(),
            action_code: 'REVERSE_LEDGER_GROUP',
            classification: 'ACCOUNT_TRANSFER',
            ledger_group_id: groupId,
            reason: input.reason,
          },
        ],
      });
      await AuditService.recordFromRequest(req, {
        action: 'APPROVAL_QUEUED',
        module: 'financial_ledger',
        entityType: 'journal_group',
        entityId: groupId,
        newValues: { proposal_id: proposal.id, reason: input.reason },
      });
      res.status(202).json({
        status: 'PENDING_APPROVAL',
        proposal_id: proposal.id,
        detail: 'Ledger reversal queued for authorized approval.',
      });
      return;
    }

    const result = await LedgerService.reverseGroup(
      scope,
      groupId,
      req.auth?.email ?? req.user?.email ?? 'owner',
      input.reason
    );
    await AuditService.recordFromRequest(req, {
      action: 'REVERSE',
      module: 'financial_ledger',
      entityType: 'journal_group',
      entityId: groupId,
      newValues: { reason: input.reason, reversal_group_id: result.reversal_group_id },
    });
    res.status(200).json(result);
  }
}

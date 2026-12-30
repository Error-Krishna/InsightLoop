import crypto from 'node:crypto';
import { UpsertApprovalRuleSchema, type UpsertApprovalRuleInput } from '@insightloop/shared';
import { and, asc, eq } from 'drizzle-orm';
import { getCollection } from '../../db/mongo.js';
import { resolveCompanyPgUuid } from '../../db/migration/idMap.js';
import { isPgEnabledForModule, withTenantPgSession } from '../../db/postgres.js';
import { approvalRules } from '../../db/schema/index.js';
import type { EffectiveAuthContext } from '../../types/express.js';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { ForbiddenError } from '../../utils/errors.js';
import { AuditService } from '../audit/audit.service.js';

export interface ApprovalRuleRecord {
  id: string;
  action_type: string;
  label: string;
  description: string;
  enabled: boolean;
  threshold_amount: number | null;
  required_permission: string;
  approver_role_slugs: string[];
  updated_at: string;
}

const DEFAULT_RULES: Omit<ApprovalRuleRecord, 'id' | 'updated_at'>[] = [
  {
    action_type: 'LARGE_INVOICE',
    label: 'Large Invoice Approval',
    description: 'Require approval before creating or converting invoices above the configured amount.',
    enabled: false,
    threshold_amount: 100000,
    required_permission: 'invoices.approve',
    approver_role_slugs: ['owner', 'admin'],
  },
  {
    action_type: 'PAYMENT_REVERSAL',
    label: 'Payment & Ledger Reversal',
    description: 'Require approval before reversing posted ledger journal groups or payments.',
    enabled: true,
    threshold_amount: null,
    required_permission: 'financial_ledger.approve',
    approver_role_slugs: ['owner', 'accountant'],
  },
  {
    action_type: 'PRICE_CHANGE',
    label: 'Significant Price Change',
    description: 'Require approval when product selling or cost price changes exceed threshold.',
    enabled: false,
    threshold_amount: 50000,
    required_permission: 'inventory.approve',
    approver_role_slugs: ['owner', 'admin'],
  },
  {
    action_type: 'FINANCIAL_ADJUSTMENT',
    label: 'Sensitive Financial Adjustment',
    description: 'Require approval for manual profit overrides or expense adjustments above threshold.',
    enabled: false,
    threshold_amount: 25000,
    required_permission: 'approvals.approve',
    approver_role_slugs: ['owner'],
  },
];

export class ApprovalRulesService {
  static async listRules(scope: TenantScope): Promise<ApprovalRuleRecord[]> {
    const companyId = getScopeCompanyId(scope);
    if (isPgEnabledForModule('approvals')) {
      const companyUuid = await resolveCompanyPgUuid(companyId);
      if (!companyUuid) return [];
      return withTenantPgSession(companyUuid, async (tx) => {
        const existing = await tx
          .select()
          .from(approvalRules)
          .where(eq(approvalRules.companyId, companyUuid))
          .orderBy(asc(approvalRules.actionType));

        if (existing.length === 0) {
          for (const d of DEFAULT_RULES) {
            await tx
              .insert(approvalRules)
              .values({
                companyId: companyUuid,
                actionType: d.action_type,
                label: d.label,
                description: d.description,
                enabled: d.enabled,
                thresholdAmount: d.threshold_amount !== null ? d.threshold_amount.toFixed(2) : null,
                requiredPermission: d.required_permission,
                approverRoleSlugs: d.approver_role_slugs,
              })
              .onConflictDoNothing();
          }
          const seeded = await tx
            .select()
            .from(approvalRules)
            .where(eq(approvalRules.companyId, companyUuid))
            .orderBy(asc(approvalRules.actionType));
          return seeded.map((r) => ({
            id: r.id,
            action_type: r.actionType,
            label: r.label,
            description: r.description,
            enabled: r.enabled,
            threshold_amount: r.thresholdAmount !== null ? Number(r.thresholdAmount) : null,
            required_permission: r.requiredPermission,
            approver_role_slugs: r.approverRoleSlugs,
            updated_at: r.updatedAt.toISOString(),
          }));
        }

        return existing.map((r) => ({
          id: r.id,
          action_type: r.actionType,
          label: r.label,
          description: r.description,
          enabled: r.enabled,
          threshold_amount: r.thresholdAmount !== null ? Number(r.thresholdAmount) : null,
          required_permission: r.requiredPermission,
          approver_role_slugs: r.approverRoleSlugs,
          updated_at: r.updatedAt.toISOString(),
        }));
      });
    }

    const col = getCollection<ApprovalRuleRecord & { company_id: string }>('approval_rules');
    let docs = await col.find({ company_id: companyId }).toArray();
    if (docs.length === 0) {
      const now = new Date().toISOString();
      for (const d of DEFAULT_RULES) {
        await col.insertOne({
          id: crypto.randomUUID(),
          company_id: companyId,
          ...d,
          updated_at: now,
        });
      }
      docs = await col.find({ company_id: companyId }).toArray();
    }
    return docs.map((d) => ({
      id: d.id,
      action_type: d.action_type,
      label: d.label,
      description: d.description,
      enabled: d.enabled,
      threshold_amount: d.threshold_amount,
      required_permission: d.required_permission,
      approver_role_slugs: d.approver_role_slugs,
      updated_at: d.updated_at,
    }));
  }

  static async upsertRule(
    scope: TenantScope,
    actor: EffectiveAuthContext,
    actionType: string,
    rawInput: UpsertApprovalRuleInput
  ): Promise<ApprovalRuleRecord> {
    if (!actor.isOwner) {
      throw new ForbiddenError('Only an active Owner may configure approval rules.');
    }
    const input = UpsertApprovalRuleSchema.parse({ ...rawInput, action_type: actionType });
    const companyId = getScopeCompanyId(scope);
    const prevRules = await this.listRules(scope);
    const prevRule = prevRules.find((r) => r.action_type === actionType) ?? null;

    let saved: ApprovalRuleRecord;
    if (isPgEnabledForModule('approvals')) {
      const companyUuid = await resolveCompanyPgUuid(companyId);
      if (!companyUuid) throw new Error(`Company not found in PG: ${companyId}`);
      saved = await withTenantPgSession(companyUuid, async (tx) => {
        const existing = await tx
          .select()
          .from(approvalRules)
          .where(and(eq(approvalRules.companyId, companyUuid), eq(approvalRules.actionType, actionType)))
          .limit(1);

        const now = new Date();
        if (existing[0]) {
          const [updated] = await tx
            .update(approvalRules)
            .set({
              label: input.label,
              description: input.description,
              enabled: input.enabled,
              thresholdAmount:
                input.threshold_amount !== null && input.threshold_amount !== undefined
                  ? Number(input.threshold_amount).toFixed(2)
                  : null,
              requiredPermission: input.required_permission,
              approverRoleSlugs: input.approver_role_slugs,
              updatedAt: now,
            })
            .where(eq(approvalRules.id, existing[0].id))
            .returning();
          return {
            id: updated.id,
            action_type: updated.actionType,
            label: updated.label,
            description: updated.description,
            enabled: updated.enabled,
            threshold_amount: updated.thresholdAmount !== null ? Number(updated.thresholdAmount) : null,
            required_permission: updated.requiredPermission,
            approver_role_slugs: updated.approverRoleSlugs,
            updated_at: updated.updatedAt.toISOString(),
          };
        }

        const [inserted] = await tx
          .insert(approvalRules)
          .values({
            companyId: companyUuid,
            actionType,
            label: input.label,
            description: input.description,
            enabled: input.enabled,
            thresholdAmount:
              input.threshold_amount !== null && input.threshold_amount !== undefined
                ? Number(input.threshold_amount).toFixed(2)
                : null,
            requiredPermission: input.required_permission,
            approverRoleSlugs: input.approver_role_slugs,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        return {
          id: inserted.id,
          action_type: inserted.actionType,
          label: inserted.label,
          description: inserted.description,
          enabled: inserted.enabled,
          threshold_amount: inserted.thresholdAmount !== null ? Number(inserted.thresholdAmount) : null,
          required_permission: inserted.requiredPermission,
          approver_role_slugs: inserted.approverRoleSlugs,
          updated_at: inserted.updatedAt.toISOString(),
        };
      });
    } else {
      const col = getCollection<ApprovalRuleRecord & { company_id: string }>('approval_rules');
      const now = new Date().toISOString();
      const existing = await col.findOne({ company_id: companyId, action_type: actionType });
      if (existing) {
        await col.updateOne(
          { company_id: companyId, action_type: actionType },
          {
            $set: {
              label: input.label,
              description: input.description,
              enabled: input.enabled,
              threshold_amount: input.threshold_amount ?? null,
              required_permission: input.required_permission,
              approver_role_slugs: input.approver_role_slugs,
              updated_at: now,
            },
          }
        );
        saved = {
          id: existing.id,
          action_type: actionType,
          label: input.label,
          description: input.description,
          enabled: input.enabled,
          threshold_amount: input.threshold_amount ?? null,
          required_permission: input.required_permission,
          approver_role_slugs: input.approver_role_slugs,
          updated_at: now,
        };
      } else {
        saved = {
          id: crypto.randomUUID(),
          action_type: actionType,
          label: input.label,
          description: input.description,
          enabled: input.enabled,
          threshold_amount: input.threshold_amount ?? null,
          required_permission: input.required_permission,
          approver_role_slugs: input.approver_role_slugs,
          updated_at: now,
        };
        await col.insertOne({ ...saved, company_id: companyId });
      }
    }

    await AuditService.record({
      scope,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: 'APPROVAL_RULE_UPDATE',
      module: 'approvals',
      entityType: 'approval_rule',
      entityId: actionType,
      previousValues: prevRule,
      newValues: saved,
    });

    return saved;
  }

  static async requiresApprovalForAction(
    scope: TenantScope,
    actionType: string,
    amount?: number | null,
    actor?: EffectiveAuthContext
  ): Promise<{ required: boolean; rule: ApprovalRuleRecord | null }> {
    const rules = await this.listRules(scope);
    const rule = rules.find((r) => r.action_type === actionType);
    if (!rule?.enabled) {
      return { required: false, rule: rule ?? null };
    }

    if (
      rule.threshold_amount !== null &&
      rule.threshold_amount !== undefined &&
      amount !== undefined &&
      amount !== null &&
      Number(amount) < Number(rule.threshold_amount)
    ) {
      return { required: false, rule };
    }

    if (!actor) {
      return { required: true, rule };
    }

    const isAuthorizedApprover =
      actor.isOwner ||
      actor.roleSlugs.some((slug) => rule.approver_role_slugs.includes(slug));
    // If actor is NOT in the configured approver roles, approval is mandatory.
    return { required: !isAuthorizedApprover, rule };
  }
}

import type { Request, Response } from 'express';
import {
  ACTION_LABELS,
  ALL_PERMISSION_DEFINITIONS,
  MODULE_LABELS,
  RBAC_ACTIONS,
  RBAC_MODULES,
  type CreateRoleInput,
  type SecuritySettingsInput,
  type UpdateRoleInput,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { RbacService } from '../rbac/rbac.service.js';

export class RolesController {
  static getPermissionsCatalog(_req: Request, res: Response): void {
    res.status(200).json({
      modules: RBAC_MODULES.map((key) => ({ key, label: MODULE_LABELS[key] })),
      actions: RBAC_ACTIONS.map((key) => ({ key, label: ACTION_LABELS[key] })),
      permissions: ALL_PERMISSION_DEFINITIONS,
    });
  }

  static async listRoles(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const roles = await RbacService.listRoles(scope);
    res.status(200).json(roles);
  }

  static async createRole(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as CreateRoleInput;
    const created = await RbacService.createRole(scope, req.auth!, input);
    res.status(201).json(created);
  }

  static async updateRole(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as UpdateRoleInput;
    const updated = await RbacService.updateRole(scope, req.auth!, req.params.id as string, input);
    res.status(200).json(updated);
  }

  static async deleteRole(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const force = req.query.force === 'true' || (req.body as { force?: boolean } | undefined)?.force === true;
    const reassignRoleId =
      (typeof req.query.reassign_role_id === 'string' ? req.query.reassign_role_id : undefined) ??
      (req.body as { reassign_role_id?: string } | undefined)?.reassign_role_id;
    const result = await RbacService.deleteRole(scope, req.auth!, req.params.id as string, {
      force,
      reassignRoleId,
    });
    res.status(200).json(result);
  }

  static async getSecuritySettings(_req: Request, res: Response): Promise<void> {
    const result = await RbacService.getSecuritySettings();
    res.status(200).json(result);
  }

  static async updateSecuritySettings(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as SecuritySettingsInput;
    const result = await RbacService.updateSecuritySettings(scope, req.auth!, input);
    res.status(200).json(result);
  }
}

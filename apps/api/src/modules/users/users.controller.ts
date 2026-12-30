import type { Request, Response } from 'express';
import type { CreateStaffUserInput, UpdateStaffUserInput } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { RbacService } from '../rbac/rbac.service.js';

export class UsersController {
  static async listUsers(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const users = await RbacService.listStaffUsers(scope);
    res.status(200).json(users);
  }

  static async getUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const user = await RbacService.getStaffUser(scope, req.params.id as string);
    res.status(200).json(user);
  }

  static async createUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as CreateStaffUserInput;
    const result = await RbacService.createStaffUser(scope, req.auth!, input);
    res.status(201).json(result);
  }

  static async updateUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const input = req.body as UpdateStaffUserInput;
    const updated = await RbacService.updateStaffUser(scope, req.auth!, req.params.id as string, input);
    res.status(200).json(updated);
  }

  static async deactivateUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const updated = await RbacService.updateStaffUser(scope, req.auth!, req.params.id as string, {
      is_active: false,
    });
    res.status(200).json(updated);
  }

  static async reactivateUser(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const updated = await RbacService.updateStaffUser(scope, req.auth!, req.params.id as string, {
      is_active: true,
    });
    res.status(200).json(updated);
  }

  static async revokeSessions(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await RbacService.revokeSessionsForUser(scope, req.auth!, req.params.id as string);
    res.status(200).json(result);
  }

  static async generateResetToken(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await RbacService.generateResetTokenForUser(scope, req.auth!, req.params.id as string);
    res.status(200).json(result);
  }

  static async getSessionsAndHistory(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await RbacService.getUserSessionsAndHistory(scope, req.params.id as string);
    res.status(200).json(result);
  }
}

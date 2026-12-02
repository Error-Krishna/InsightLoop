import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '@insightloop/shared';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

/**
 * Enforces role-based authorization on sensitive mutation endpoints.
 * Existing legacy tokens without an explicit role claim default to 'owner'
 * for backward compatibility with single-owner company workspaces.
 */
export function requireRole(allowedRoles: readonly UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new UnauthorizedError('Authentication credentials were not provided.');
    }
    const role: UserRole = req.user.role ?? 'owner';
    if (!allowedRoles.includes(role)) {
      throw new ForbiddenError('Only a workspace owner or admin may perform this action.');
    }
    next();
  };
}

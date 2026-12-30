import type { NextFunction, Request, Response } from 'express';
import {
  hasEffectivePermission,
  type PermissionKey,
  type UserRole,
} from '@insightloop/shared';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

/**
 * Enforces role-based authorization against live database role assignments
 * resolved on `req.auth` (never trusting stale JWT role claims).
 */
export function requireRole(allowedRoles: readonly UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user || !req.auth) {
      throw new UnauthorizedError('Authentication credentials were not provided.');
    }
    if (req.auth.isOwner && allowedRoles.includes('owner')) {
      next();
      return;
    }
    const normalizedAllowed = new Set<string>(allowedRoles);
    const hasMatch = req.auth.roleSlugs.some((slug) => normalizedAllowed.has(slug));
    if (!hasMatch) {
      throw new ForbiddenError('You do not have the required role to perform this action.');
    }
    next();
  };
}

/**
 * Enforces granular `<module>.<action>` permissions against live database RBAC state.
 */
export function requirePermission(
  required: PermissionKey | readonly PermissionKey[],
  matchMode: 'all' | 'any' = 'all'
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user || !req.auth) {
      throw new UnauthorizedError('Authentication credentials were not provided.');
    }
    if (req.auth.isOwner) {
      next();
      return;
    }
    if (!hasEffectivePermission(req.auth.permissions, required, matchMode)) {
      throw new ForbiddenError('You do not have permission to perform this action.');
    }
    next();
  };
}

export function requireOwner(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user || !req.auth) {
    throw new UnauthorizedError('Authentication credentials were not provided.');
  }
  if (!req.auth.isOwner) {
    throw new ForbiddenError('Only an active Owner may perform this action.');
  }
  next();
}

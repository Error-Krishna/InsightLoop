import type { NextFunction, Request, Response } from 'express';
import { RbacService } from '../modules/rbac/rbac.service.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import { verifyToken } from '../utils/jwt.js';

const PASSWORD_CHANGE_EXEMPT_PATHS = new Set([
  '/api/v1/auth/change-password',
  '/api/v1/auth/change-password/',
  '/api/v1/auth/me',
  '/api/v1/auth/me/',
  '/api/v1/auth/logout',
  '/api/v1/auth/logout/',
  '/api/v1/auth/logout-all',
  '/api/v1/auth/logout-all/',
]);

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  void (async () => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        throw new UnauthorizedError('Authentication credentials were not provided.');
      }

      const token = authHeader.split(' ')[1];
      let payload;
      try {
        payload = verifyToken(token, 'access');
      } catch {
        throw new UnauthorizedError('Given token not valid for any token type');
      }

      const authCtx = await RbacService.resolveEffectiveAuthContext({
        userId: payload.user_id,
        companyIdHint: payload.company_id,
        sessionId: payload.sid,
        tokenVersion: payload.tv,
        jwtRole: payload.role,
      });

      if (!authCtx) {
        throw new UnauthorizedError(
          'Session is invalid, expired, or account has been deactivated.',
          'token_not_valid'
        );
      }

      req.user = payload;
      req.auth = authCtx;
      req.companyId = authCtx.companyId;

      const fullPath = `${req.baseUrl}${req.path}`;
      if (authCtx.mustChangePassword && !PASSWORD_CHANGE_EXEMPT_PATHS.has(fullPath)) {
        throw new ForbiddenError(
          'You must change your temporary password before accessing the system.',
          'PASSWORD_CHANGE_REQUIRED'
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  })();
}

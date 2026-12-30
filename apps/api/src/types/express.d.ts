import type { PermissionKey } from '@insightloop/shared';
import type { TokenPayload } from '../utils/jwt.js';

export interface EffectiveAuthContext {
  userId: string;
  email: string;
  name: string;
  username?: string;
  companyId: string;
  companyName: string;
  primaryRoleSlug: string;
  roleSlugs: string[];
  permissions: Set<PermissionKey>;
  isOwner: boolean;
  mustChangePassword: boolean;
  sessionId?: string;
}

declare global {
  namespace Express {
    interface Request {
      id?: string;
      requestId?: string;
      user?: TokenPayload;
      auth?: EffectiveAuthContext;
      companyId?: string;
      rawBody?: Buffer;
    }
  }
}

export {};

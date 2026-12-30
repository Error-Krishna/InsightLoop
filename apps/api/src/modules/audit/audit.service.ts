import type { Request } from 'express';
import type { TenantScope } from '../../types/tenant.js';
import { logger } from '../../utils/logger.js';
import { AuditRepository, type AuditLogDoc, type AuditLogFilter } from './audit.repository.js';

const SENSITIVE_KEY_PATTERN =
  /(password|passcode|secret|token|authorization|cookie|credential|recovery_codes|private_key|api_key)/i;

export function sanitizeAuditSnapshot(value: unknown, depth = 0): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (depth > 5) return { truncated: true };
  if (typeof value !== 'object') return { value };

  if (Array.isArray(value)) {
    return {
      items: (value as unknown[]).slice(0, 50).map((item): unknown => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          return sanitizeAuditSnapshot(item, depth + 1);
        }
        return item;
      }),
    };
  }

  const out: Record<string, unknown> = {};
  for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (rawVal instanceof Date) {
      out[key] = rawVal.toISOString();
    } else if (rawVal && typeof rawVal === 'object') {
      if ('toHexString' in rawVal && typeof (rawVal as { toHexString?: unknown }).toHexString === 'function') {
        out[key] = String(rawVal);
      } else if (Array.isArray(rawVal)) {
        out[key] = (rawVal as unknown[]).slice(0, 50).map((el): unknown =>
          el && typeof el === 'object' ? sanitizeAuditSnapshot(el, depth + 1) : el
        );
      } else {
        out[key] = sanitizeAuditSnapshot(rawVal, depth + 1);
      }
    } else {
      out[key] = rawVal;
    }
  }
  return out;
}

export interface RecordAuditInput {
  scope: TenantScope;
  actorUserId?: string | null;
  actorEmail: string;
  actorName?: string | null;
  action: string;
  module: string;
  entityType: string;
  entityId?: string | null;
  previousValues?: unknown;
  newValues?: unknown;
  requestId?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown> | null;
}

export function extractAuditActorFromReq(req: Request): {
  actorUserId: string | null;
  actorEmail: string;
  actorName: string | null;
  requestId: string | null;
  ipAddress: string | null;
} {
  return {
    actorUserId: req.auth?.userId ?? req.user?.user_id ?? null,
    actorEmail: req.auth?.email ?? req.user?.email ?? 'system',
    actorName: req.auth?.name ?? req.user?.name ?? null,
    requestId: req.requestId ?? req.id ?? null,
    ipAddress: req.ip || req.socket?.remoteAddress || null,
  };
}

export class AuditService {
  static async record(input: RecordAuditInput): Promise<AuditLogDoc | null> {
    if (!input.scope.companyId && !input.scope.company_id) {
      return null;
    }
    try {
      return await AuditRepository.insertEvent(input.scope, {
        actor_user_id: input.actorUserId ?? null,
        actor_email: input.actorEmail,
        actor_name: input.actorName ?? null,
        action: input.action,
        module: input.module,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        previous_values: sanitizeAuditSnapshot(input.previousValues),
        new_values: sanitizeAuditSnapshot(input.newValues),
        request_id: input.requestId ?? null,
        ip_address: input.ipAddress ?? null,
        metadata: sanitizeAuditSnapshot(input.metadata),
        created_at: new Date(),
      });
    } catch (err: unknown) {
      logger.error(
        {
          err,
          action: input.action,
          module: input.module,
          entityType: input.entityType,
          entityId: input.entityId,
        },
        'Failed to write audit log event'
      );
      return null;
    }
  }

  static async recordFromRequest(
    req: Request,
    params: Omit<RecordAuditInput, 'scope' | 'actorUserId' | 'actorEmail' | 'actorName' | 'requestId' | 'ipAddress'>
  ): Promise<AuditLogDoc | null> {
    const actor = extractAuditActorFromReq(req);
    const companyId = req.companyId ?? req.auth?.companyId ?? '';
    return this.record({
      scope: { companyId },
      ...actor,
      ...params,
    });
  }

  static async listLogs(scope: TenantScope, filter: AuditLogFilter = {}) {
    const { items, total } = await AuditRepository.listEvents(scope, filter);
    return {
      total,
      items: items.map((item) => ({
        id: item._id.toString(),
        actor_user_id: item.actor_user_id ?? null,
        actor_email: item.actor_email,
        actor_name: item.actor_name ?? null,
        action: item.action,
        module: item.module,
        entity_type: item.entity_type,
        entity_id: item.entity_id ?? null,
        previous_values: item.previous_values ?? null,
        new_values: item.new_values ?? null,
        request_id: item.request_id ?? null,
        ip_address: item.ip_address ?? null,
        metadata: item.metadata ?? null,
        created_at: item.created_at.toISOString(),
      })),
    };
  }
}

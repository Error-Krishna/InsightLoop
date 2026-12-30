import { ObjectId } from 'mongodb';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgAuditRepository } from '../../db/pg/audit.pg.js';
import type { TenantScope } from '../../types/tenant.js';

export interface AuditLogDoc {
  _id: ObjectId;
  company_id: string;
  actor_user_id?: string | null;
  actor_email: string;
  actor_name?: string | null;
  action: string;
  module: string;
  entity_type: string;
  entity_id?: string | null;
  previous_values?: Record<string, unknown> | null;
  new_values?: Record<string, unknown> | null;
  request_id?: string | null;
  ip_address?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: Date;
}

export interface AuditLogFilter {
  module?: string;
  action?: string;
  actorUserId?: string;
  entityType?: string;
  entityId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

class MongoAuditRepository {
  static async insertEvent(
    scope: TenantScope,
    doc: Omit<AuditLogDoc, '_id' | 'company_id'>
  ): Promise<AuditLogDoc> {
    const col = getCollection<AuditLogDoc>('audit_logs');
    const fullDoc = {
      ...doc,
      company_id: scope.companyId ?? '',
    } as AuditLogDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async listEvents(
    scope: TenantScope,
    filter: AuditLogFilter = {}
  ): Promise<{ items: AuditLogDoc[]; total: number }> {
    const col = getCollection<AuditLogDoc>('audit_logs');
    const query: Record<string, unknown> = { company_id: scope.companyId };
    if (filter.module) query.module = filter.module;
    if (filter.action) query.action = filter.action;
    if (filter.actorUserId) query.actor_user_id = filter.actorUserId;
    if (filter.entityType) query.entity_type = filter.entityType;
    if (filter.entityId) query.entity_id = filter.entityId;
    if (filter.search) {
      // eslint-disable-next-line security/detect-non-literal-regexp -- reason: filter.search is regex-escaped before constructing the search pattern
      const rx = new RegExp(filter.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [
        { actor_email: rx },
        { actor_name: rx },
        { action: rx },
        { module: rx },
        { entity_type: rx },
        { entity_id: rx },
      ];
    }

    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const offset = Math.max(filter.offset ?? 0, 0);

    const [items, total] = await Promise.all([
      col.find(query).sort({ created_at: -1 }).skip(offset).limit(limit).toArray(),
      col.countDocuments(query),
    ]);
    return { items, total };
  }
}

export const AuditRepository = createModuleRepoProxy('audit', MongoAuditRepository, PgAuditRepository);

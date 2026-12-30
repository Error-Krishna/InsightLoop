import crypto from 'node:crypto';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import type { AuditLogDoc, AuditLogFilter } from '../../modules/audit/audit.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { isUuid, resolveCompanyPgUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import { auditLogs } from '../schema/index.js';
import { toIdLike } from './compat.js';

function mapAuditRow(row: typeof auditLogs.$inferSelect, legacyCompanyId: string): AuditLogDoc {
  return {
    _id: toIdLike(row.id),
    company_id: legacyCompanyId,
    actor_user_id: row.actorUserId ?? null,
    actor_email: row.actorEmail,
    actor_name: row.actorName ?? null,
    action: row.action,
    module: row.module,
    entity_type: row.entityType,
    entity_id: row.entityId ?? null,
    previous_values: row.previousValues ?? null,
    new_values: row.newValues ?? null,
    request_id: row.requestId ?? null,
    ip_address: row.ipAddress ?? null,
    metadata: row.metadata ?? null,
    created_at: row.createdAt,
  };
}

export class PgAuditRepository {
  static async insertEvent(
    scope: TenantScope,
    doc: Omit<AuditLogDoc, '_id' | 'company_id'>
  ): Promise<AuditLogDoc> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) {
      throw new Error(`Company not found in PG for audit insert: ${legacyCompanyId}`);
    }

    const id = crypto.randomUUID();
    const actorUuid = doc.actor_user_id && isUuid(doc.actor_user_id) ? doc.actor_user_id.toLowerCase() : null;

    return withTenantPgSession(companyUuid, async (tx) => {
      const [inserted] = await tx
        .insert(auditLogs)
        .values({
          id,
          companyId: companyUuid,
          actorUserId: actorUuid,
          actorEmail: doc.actor_email,
          actorName: doc.actor_name ?? null,
          action: doc.action,
          module: doc.module,
          entityType: doc.entity_type,
          entityId: doc.entity_id ?? null,
          previousValues: doc.previous_values ?? null,
          newValues: doc.new_values ?? null,
          requestId: doc.request_id ?? null,
          ipAddress: doc.ip_address ?? null,
          metadata: doc.metadata ?? null,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        })
        .returning();

      return mapAuditRow(inserted, legacyCompanyId);
    });
  }

  static async listEvents(
    scope: TenantScope,
    filter: AuditLogFilter = {}
  ): Promise<{ items: AuditLogDoc[]; total: number }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) return { items: [], total: 0 };

    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const offset = Math.max(filter.offset ?? 0, 0);

    return withTenantPgSession(companyUuid, async (tx) => {
      const conditions: SQL[] = [eq(auditLogs.companyId, companyUuid)];
      if (filter.module) conditions.push(eq(auditLogs.module, filter.module));
      if (filter.action) conditions.push(eq(auditLogs.action, filter.action));
      if (filter.actorUserId && isUuid(filter.actorUserId)) {
        conditions.push(eq(auditLogs.actorUserId, filter.actorUserId.toLowerCase()));
      }
      if (filter.entityType) conditions.push(eq(auditLogs.entityType, filter.entityType));
      if (filter.entityId) conditions.push(eq(auditLogs.entityId, filter.entityId));
      if (filter.search?.trim()) {
        const pattern = `%${filter.search.trim()}%`;
        conditions.push(
          or(
            ilike(auditLogs.actorEmail, pattern),
            ilike(auditLogs.actorName, pattern),
            ilike(auditLogs.action, pattern),
            ilike(auditLogs.module, pattern),
            ilike(auditLogs.entityType, pattern),
            ilike(auditLogs.entityId, pattern)
          )!
        );
      }

      const whereClause = and(...conditions);
      const [rows, countRows] = await Promise.all([
        tx
          .select()
          .from(auditLogs)
          .where(whereClause)
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit)
          .offset(offset),
        tx
          .select({ total: sql<number>`count(*)::int` })
          .from(auditLogs)
          .where(whereClause),
      ]);

      return {
        items: rows.map((r) => mapAuditRow(r, legacyCompanyId)),
        total: countRows[0]?.total ?? 0,
      };
    });
  }
}

import { ObjectId } from 'mongodb';
import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { isUuid } from '../migration/idMap.js';
import type { PgDbOrTx } from '../postgres.js';

/**
 * Wraps a PostgreSQL UUID (or legacy 24-hex ObjectId) into an ObjectId-compatible object
 * so existing services and serializers calling `.toString()`, `.toHexString()`, or `JSON.stringify`
 * work identically for both migrated ObjectIds and newly generated UUIDs.
 */
export function toIdLike(pgUuid: string, legacyMongoId?: string | null): ObjectId {
  const externalId = legacyMongoId && ObjectId.isValid(legacyMongoId) ? legacyMongoId : pgUuid;
  if (ObjectId.isValid(externalId)) {
    return new ObjectId(externalId);
  }
  const compat = {
    _bsontype: 'ObjectId',
    toString: () => pgUuid,
    toHexString: () => pgUuid,
    toJSON: () => pgUuid,
    equals: (other: unknown) => {
      if (!other) return false;
      const str = typeof other === 'object' && 'toString' in other ? String(other) : String(other);
      return str === pgUuid || (Boolean(legacyMongoId) && str === legacyMongoId);
    },
  };
  return compat as unknown as ObjectId;
}

export function idToString(id: ObjectId | string | { toString(): string } | null | undefined): string {
  if (!id) return '';
  return typeof id === 'string' ? id : id.toString();
}

export function isPgErrorCode(err: unknown, targetCode: string): boolean {
  const obj = err as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  return obj?.code === targetCode || obj?.cause?.code === targetCode;
}

export function buildIdMatchFilter(
  pgIdCol: PgColumn,
  legacyIdCol: PgColumn,
  inputId: ObjectId | string
): SQL {
  const raw = idToString(inputId).trim();
  if (isUuid(raw)) {
    return or(eq(pgIdCol, raw.toLowerCase()), eq(legacyIdCol, raw))!;
  }
  return eq(legacyIdCol, raw);
}

/**
 * Resolves PostgreSQL internal UUID foreign keys back to external API IDs
 * (`legacyMongoId` if present for migrated/pre-assigned documents, else the PG UUID).
 */
export async function resolveExternalIdMap(
  tx: PgDbOrTx,
  table: PgTable & { id: PgColumn; legacyMongoId: PgColumn; companyId: PgColumn },
  companyUuid: string,
  ids: (string | null | undefined)[]
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  const map = new Map<string, string>();
  if (uniqueIds.length === 0) return map;

  const rows = await tx
    .select({
      id: table.id,
      legacyMongoId: table.legacyMongoId,
    })
    .from(table)
    .where(and(eq(table.companyId, companyUuid), inArray(table.id, uniqueIds)));

  for (const r of rows) {
    const idStr = String(r.id);
    const extStr = r.legacyMongoId ? String(r.legacyMongoId) : idStr;
    map.set(idStr, extStr);
  }
  return map;
}

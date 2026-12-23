import { ObjectId } from 'mongodb';
import { eq, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { isUuid } from '../migration/idMap.js';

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

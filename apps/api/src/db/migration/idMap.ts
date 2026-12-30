import crypto from 'node:crypto';
import { eq, inArray, or } from 'drizzle-orm';
import { migrationIdMappings, companies } from '../schema/index.js';
import { getPgDb } from '../postgres.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX24_REGEX = /^[0-9a-f]{24}$/i;

// Fixed RFC-4122 namespace UUID derived specifically for deterministic InsightLoop ETL ID mapping
const INSIGHTLOOP_NAMESPACE_BYTES = Buffer.from('7a9e6c14d3b84a1f9c2d5e8a1b4c7f01', 'hex');

const companyUuidMemo = new Map<string, string>();
const entityUuidMemo = new Map<string, string>();

export function isUuid(value: string | null | undefined): boolean {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

export function isHexObjectId(value: string | null | undefined): boolean {
  return Boolean(value && HEX24_REGEX.test(value.trim()));
}

export function isValidEntityId(value: unknown): boolean {
  if (typeof value === 'object' && value !== null && '_bsontype' in value) {
    return (value as { _bsontype?: string })._bsontype === 'ObjectId';
  }
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return HEX24_REGEX.test(trimmed) || UUID_REGEX.test(trimmed);
}

/**
 * Generates a deterministic RFC-4122 v5 UUID from (collectionName, legacyId).
 * If legacyId is already a valid UUID (e.g., company.company_id or journal_group_id),
 * returns its lowercase canonical form directly so UUID semantics stay 1:1.
 */
export function deterministicPgUuid(collectionName: string, legacyId: string): string {
  const cleanId = String(legacyId).trim();
  if (isUuid(cleanId)) {
    return cleanId.toLowerCase();
  }
  const cacheKey = `${collectionName}:${cleanId}`;
  const cached = entityUuidMemo.get(cacheKey);
  if (cached) return cached;

  const hash = crypto.createHash('sha1');
  hash.update(INSIGHTLOOP_NAMESPACE_BYTES);
  hash.update(`${collectionName}:${cleanId}`, 'utf8');
  const bytes = hash.digest().subarray(0, 16);
  // Set version 5 (0101) and RFC 4122 variant (10xx)
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;

  if (entityUuidMemo.size > 50_000) {
    entityUuidMemo.clear();
  }
  entityUuidMemo.set(cacheKey, uuid);
  return uuid;
}

export function clearIdMapCache(): void {
  companyUuidMemo.clear();
  entityUuidMemo.clear();
}

/**
 * Resolves a legacy Mongo company_id (UUID string or ObjectId) or PG companies.id to PG UUID.
 */
export async function resolveCompanyPgUuid(companyIdentifier: string): Promise<string | null> {
  const trimmed = companyIdentifier.trim();
  if (!trimmed) return null;
  const memoized = companyUuidMemo.get(trimmed);
  if (memoized) return memoized;

  const db = getPgDb();
  const rows = isUuid(trimmed)
    ? await db
        .select({ id: companies.id, legacyCompanyId: companies.legacyCompanyId })
        .from(companies)
        .where(or(eq(companies.id, trimmed), eq(companies.legacyCompanyId, trimmed)))
        .limit(1)
    : await db
        .select({ id: companies.id, legacyCompanyId: companies.legacyCompanyId })
        .from(companies)
        .where(or(eq(companies.legacyCompanyId, trimmed), eq(companies.legacyMongoId, trimmed)))
        .limit(1);

  if (rows.length === 0) return null;
  const resolved = rows[0].id;
  if (companyUuidMemo.size > 10_000) {
    companyUuidMemo.clear();
  }
  companyUuidMemo.set(trimmed, resolved);
  companyUuidMemo.set(rows[0].legacyCompanyId, resolved);
  return resolved;
}

/**
 * Resolves any migrated collection ID (Mongo _id string or already PG UUID) to its PG UUID.
 */
export async function resolveMigratedEntityUuid(
  collectionName: string,
  idOrUuid: string | null | undefined
): Promise<string | null> {
  if (!idOrUuid) return null;
  const trimmed = idOrUuid.trim();
  if (!trimmed) return null;
  if (isUuid(trimmed)) return trimmed.toLowerCase();

  const cacheKey = `map:${collectionName}:${trimmed}`;
  const memoized = entityUuidMemo.get(cacheKey);
  if (memoized) return memoized;

  const db = getPgDb();
  const mapped = await db
    .select({ pgUuid: migrationIdMappings.pgUuid })
    .from(migrationIdMappings)
    .where(eq(migrationIdMappings.mongoId, trimmed))
    .limit(1);

  if (mapped.length > 0) {
    if (entityUuidMemo.size > 50_000) {
      entityUuidMemo.clear();
    }
    entityUuidMemo.set(cacheKey, mapped[0].pgUuid);
    return mapped[0].pgUuid;
  }
  return deterministicPgUuid(collectionName, trimmed);
}

/**
 * Batch-resolves an array of entity IDs (UUIDs or legacy Mongo IDs) in at most a single SQL query.
 */
export async function resolveMigratedEntityUuids(
  collectionName: string,
  idsOrUuids: readonly (string | null | undefined)[]
): Promise<string[]> {
  if (idsOrUuids.length === 0) return [];
  const results = new Set<string>();
  const pendingLegacy: string[] = [];

  for (const raw of idsOrUuids) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isUuid(trimmed)) {
      results.add(trimmed.toLowerCase());
      continue;
    }
    const memoized = entityUuidMemo.get(`map:${collectionName}:${trimmed}`);
    if (memoized) {
      results.add(memoized);
    } else {
      pendingLegacy.push(trimmed);
    }
  }

  if (pendingLegacy.length > 0) {
    const uniquePending = Array.from(new Set(pendingLegacy));
    const db = getPgDb();
    const mappedRows = await db
      .select({ mongoId: migrationIdMappings.mongoId, pgUuid: migrationIdMappings.pgUuid })
      .from(migrationIdMappings)
      .where(inArray(migrationIdMappings.mongoId, uniquePending));

    const mappedMap = new Map<string, string>();
    for (const row of mappedRows) {
      mappedMap.set(row.mongoId, row.pgUuid);
      entityUuidMemo.set(`map:${collectionName}:${row.mongoId}`, row.pgUuid);
    }

    for (const id of uniquePending) {
      results.add(mappedMap.get(id) ?? deterministicPgUuid(collectionName, id));
    }
  }

  return Array.from(results);
}

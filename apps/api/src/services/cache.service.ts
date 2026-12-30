import { ensureRedisReady } from '../db/redis.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { appMetrics } from '../utils/metrics.js';

const inflightLoads = new Map<string, Promise<unknown>>();

interface LocalCacheEntry {
  serialized: string;
  expiresAt: number;
}

const MAX_LOCAL_CACHE_ENTRIES = 500;
const localFallbackCache = new Map<string, LocalCacheEntry>();

function isLocalFallbackEnabled(): boolean {
  return !process.env.VITEST && env.NODE_ENV !== 'test';
}

function setBoundedLocalCache(fullKey: string, entry: LocalCacheEntry): void {
  if (!localFallbackCache.has(fullKey) && localFallbackCache.size >= MAX_LOCAL_CACHE_ENTRIES) {
    const oldestKey = localFallbackCache.keys().next().value;
    if (oldestKey !== undefined) {
      localFallbackCache.delete(oldestKey);
    }
  }
  localFallbackCache.set(fullKey, entry);
}

function buildCacheKey(companyId: string, namespace: string, key: string): string {
  const safeCompany = companyId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeNamespace = namespace.replace(/[^a-zA-Z0-9_:-]/g, '_');
  return `il:c:${safeCompany}:${safeNamespace}:${key}`;
}

export class CacheService {
  /**
   * Reads JSON from Redis using company-scoped key isolation, preventing cache
   * stampedes via single-flight coalescing per key and degrading safely on Redis errors
   * with a bounded per-company in-memory cache fallback when Redis is unconfigured.
   */
  static async getOrSet<T>(
    companyId: string,
    namespace: string,
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>
  ): Promise<T> {
    if (!companyId || ttlSeconds <= 0) {
      return loader();
    }

    const fullKey = buildCacheKey(companyId, namespace, key);
    const redis = await ensureRedisReady();
    if (redis) {
      try {
        const cached = await redis.get(fullKey);
        if (cached !== null) {
          appMetrics.redisHitsTotal += 1;
          return JSON.parse(cached) as T;
        }
        appMetrics.redisMissesTotal += 1;
      } catch (err: unknown) {
        logger.warn({ err, key: fullKey }, 'Redis GET failed; falling back to source loader');
      }
    } else if (isLocalFallbackEnabled()) {
      const local = localFallbackCache.get(fullKey);
      if (local) {
        if (local.expiresAt > Date.now()) {
          return JSON.parse(local.serialized) as T;
        }
        localFallbackCache.delete(fullKey);
      }
    }

    const existingInflight = inflightLoads.get(fullKey) as Promise<T> | undefined;
    if (existingInflight) {
      return existingInflight;
    }

    const promise = (async () => {
      try {
        const value = await loader();
        const activeRedis = await ensureRedisReady();
        if (activeRedis && value !== undefined) {
          try {
            await activeRedis.set(fullKey, JSON.stringify(value), 'EX', ttlSeconds);
          } catch (err: unknown) {
            logger.warn({ err, key: fullKey }, 'Redis SET failed; response returned uncached');
          }
        } else if (!activeRedis && value !== undefined && isLocalFallbackEnabled()) {
          setBoundedLocalCache(fullKey, {
            serialized: JSON.stringify(value),
            expiresAt: Date.now() + ttlSeconds * 1000,
          });
        }
        return value;
      } finally {
        inflightLoads.delete(fullKey);
      }
    })();

    inflightLoads.set(fullKey, promise);
    return promise;
  }

  /**
   * Safely invalidates all keys inside a single company's cache namespace using
   * non-blocking cursor SCAN + DEL (never KEYS *), plus any local fallback entries.
   */
  static async invalidateCompanyNamespace(companyId: string, namespace: string): Promise<number> {
    if (!companyId) return 0;

    const prefix = buildCacheKey(companyId, namespace, '');
    let localDeleted = 0;
    for (const k of localFallbackCache.keys()) {
      if (k.startsWith(prefix)) {
        localFallbackCache.delete(k);
        localDeleted += 1;
      }
    }

    const redis = await ensureRedisReady();
    if (!redis) return localDeleted;

    const pattern = buildCacheKey(companyId, namespace, '*');
    let cursor = '0';
    let deleted = 0;
    try {
      do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = nextCursor;
        if (keys.length > 0) {
          deleted += await redis.del(...keys);
        }
      } while (cursor !== '0');
    } catch (err: unknown) {
      logger.warn({ err, companyId, namespace }, 'Redis cache invalidation failed cleanly');
    }
    return deleted;
  }
}

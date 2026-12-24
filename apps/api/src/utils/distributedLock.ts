import crypto from 'node:crypto';
import { ensureRedisReady } from '../db/redis.js';
import { logger } from '../utils/logger.js';

const localMutexMap = new Map<string, Promise<void>>();

const UNLOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

async function withLocalMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = localMutexMap.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  localMutexMap.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (localMutexMap.get(key) === chained) {
      localMutexMap.delete(key);
    }
  }
}

export interface DistributedLockOptions {
  ttlMs?: number;
  acquireTimeoutMs?: number;
  retryDelayMs?: number;
}

/**
 * Acquires a Redis SET NX PX lease across processes, serialized with a local mutex,
 * and falls back safely to the local mutex when Redis is unavailable.
 */
export async function withDistributedLock<T>(
  rawKey: string,
  fn: () => Promise<T>,
  options: DistributedLockOptions = {}
): Promise<T> {
  const ttlMs = options.ttlMs ?? 15000;
  const acquireTimeoutMs = options.acquireTimeoutMs ?? 5000;
  const retryDelayMs = options.retryDelayMs ?? 35;
  const lockKey = `il:lock:${rawKey}`;

  return withLocalMutex(rawKey, async () => {
    const redis = await ensureRedisReady();
    if (!redis) {
      return fn();
    }

    const token = crypto.randomUUID();
    const deadline = Date.now() + acquireTimeoutMs;
    let acquired = false;

    while (Date.now() < deadline) {
      try {
        const res = await redis.set(lockKey, token, 'PX', ttlMs, 'NX');
        if (res === 'OK') {
          acquired = true;
          break;
        }
      } catch (err: unknown) {
        logger.warn({ err, lockKey }, 'Redis lock acquire failed; executing under local mutex');
        return fn();
      }
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }

    if (!acquired) {
      throw new Error(`Timed out acquiring distributed lock for ${rawKey}`);
    }

    try {
      return await fn();
    } finally {
      try {
        await redis.eval(UNLOCK_LUA, 1, lockKey, token);
      } catch (err: unknown) {
        logger.warn({ err, lockKey }, 'Failed to release Redis distributed lock; TTL will expire it');
      }
    }
  });
}

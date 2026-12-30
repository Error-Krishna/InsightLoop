import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { ensureRedisReady } from '../db/redis.js';

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const MAX_FALLBACK_ENTRIES = 10_000;
const SWEEP_INTERVAL_MS = 60_000;

const ipStore = new Map<string, RateLimitRecord>();
const ipEmailStore = new Map<string, RateLimitRecord>();
const genericLimitStore = new Map<string, RateLimitRecord>();

let authEpoch = 1;
let genericEpoch = 1;

function sweepExpired(store: Map<string, RateLimitRecord>, now = Date.now()): void {
  for (const [k, rec] of store.entries()) {
    if (now > rec.resetAt) {
      store.delete(k);
    }
  }
}

function setBounded(store: Map<string, RateLimitRecord>, key: string, value: RateLimitRecord, now = Date.now()): void {
  if (!store.has(key) && store.size >= MAX_FALLBACK_ENTRIES) {
    sweepExpired(store, now);
    while (store.size >= MAX_FALLBACK_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }
  store.set(key, value);
}

const sweepTimer = setInterval(() => {
  const now = Date.now();
  sweepExpired(ipStore, now);
  sweepExpired(ipEmailStore, now);
  sweepExpired(genericLimitStore, now);
}, SWEEP_INTERVAL_MS);
sweepTimer.unref();

const INCR_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local pttl = redis.call("PTTL", KEYS[1])
if pttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

async function consumeRedisWindow(
  redisKey: string,
  windowMs: number
): Promise<{ count: number; pttlMs: number } | null> {
  const redis = await ensureRedisReady();
  if (!redis) return null;
  try {
    const res = (await redis.eval(INCR_WINDOW_LUA, 1, redisKey, String(windowMs))) as [number, number];
    return {
      count: Number(res[0] ?? 1),
      pttlMs: Math.max(0, Number(res[1] ?? windowMs)),
    };
  } catch {
    // SILENT-FALLBACK-REASON: Redis error degrades cleanly to bounded in-memory limiter
    return null;
  }
}

async function peekRedisWindow(redisKey: string): Promise<{ count: number; pttlMs: number } | null> {
  const redis = await ensureRedisReady();
  if (!redis) return null;
  try {
    const pipeline = redis.multi();
    pipeline.get(redisKey);
    pipeline.pttl(redisKey);
    const results = await pipeline.exec();
    const rawCount = results?.[0]?.[1] as string | null | undefined;
    const rawPttl = Number(results?.[1]?.[1] ?? -1);
    return {
      count: rawCount ? parseInt(rawCount, 10) || 0 : 0,
      pttlMs: Math.max(0, rawPttl),
    };
  } catch {
    // SILENT-FALLBACK-REASON: Redis peek failure falls back to in-memory limiter cleanly
    return null;
  }
}

function sendRateLimitExceeded(res: Response, req: Request, retryAfterSec: number, maxRequests: number): void {
  res.setHeader('Retry-After', Math.max(1, retryAfterSec));
  res.setHeader('X-RateLimit-Limit', maxRequests);
  res.setHeader('X-RateLimit-Remaining', 0);
  const requestId = req.id ?? req.requestId ?? 'unknown';
  res.status(429).json({
    detail: 'Too many requests. Please try again later.',
    code: 'TOO_MANY_REQUESTS',
    requestId,
  });
}

export function resetAuthRateLimits(): void {
  authEpoch += 1;
  ipStore.clear();
  ipEmailStore.clear();
}

export function resetGenericRateLimits(): void {
  genericEpoch += 1;
  genericLimitStore.clear();
}

/**
 * Extracts normalized client IP (respecting trust proxy when active).
 */
export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || '127.0.0.1';
}

/**
 * General IP-level rate limiter for auth routes (Redis-backed with bounded local fallback).
 */
export function authIpRateLimiter(req: Request, res: Response, next: NextFunction): void {
  void (async () => {
    const windowMs = env.AUTH_RATE_LIMIT_WINDOW_MS;
    const maxRequests = 100;
    const clientIp = getClientIp(req);
    const now = Date.now();

    const redisRes = await consumeRedisWindow(`il:rl:auth-ip:${authEpoch}:${clientIp}`, windowMs);
    if (redisRes) {
      if (redisRes.count > maxRequests) {
        sendRateLimitExceeded(res, req, Math.ceil(redisRes.pttlMs / 1000), maxRequests);
        return;
      }
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - redisRes.count));
      next();
      return;
    }

    const record = ipStore.get(clientIp);
    if (!record || now > record.resetAt) {
      setBounded(ipStore, clientIp, { count: 1, resetAt: now + windowMs }, now);
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', maxRequests - 1);
      next();
      return;
    }

    if (record.count >= maxRequests) {
      sendRateLimitExceeded(res, req, Math.ceil((record.resetAt - now) / 1000), maxRequests);
      return;
    }

    record.count += 1;
    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - record.count));
    next();
  })();
}

/**
 * Targeted brute-force protector for failed logins per IP+email (Redis + bounded fallback).
 */
export function loginBruteForceLimiter(req: Request, res: Response, next: NextFunction): void {
  void (async () => {
    const windowMs = env.AUTH_RATE_LIMIT_WINDOW_MS;
    const maxAttempts = env.AUTH_RATE_LIMIT_MAX_ATTEMPTS;
    const clientIp = getClientIp(req);
    const reqBody = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : undefined;
    const rawIdentifier =
      typeof reqBody?.identifier === 'string' && reqBody.identifier.trim()
        ? reqBody.identifier
        : typeof reqBody?.email === 'string'
        ? reqBody.email
        : '';
    const email = rawIdentifier.trim().toLowerCase();
    const now = Date.now();

    if (!email) {
      next();
      return;
    }

    const key = `${clientIp}::${email}`;
    const epochSnapshot = authEpoch;
    const redisKey = `il:rl:login:${epochSnapshot}:${key}`;

    const peek = await peekRedisWindow(redisKey);
    if (peek && peek.count >= maxAttempts) {
      sendRateLimitExceeded(res, req, Math.ceil(peek.pttlMs / 1000), maxAttempts);
      return;
    }

    if (!peek) {
      const record = ipEmailStore.get(key);
      if (record && now <= record.resetAt && record.count >= maxAttempts) {
        sendRateLimitExceeded(res, req, Math.ceil((record.resetAt - now) / 1000), maxAttempts);
        return;
      }
    }

    const originalJson = res.json.bind(res);
    res.json = (body: unknown): Response => {
      if (res.statusCode === 401) {
        void consumeRedisWindow(redisKey, windowMs);
        const current = ipEmailStore.get(key);
        if (!current || now > current.resetAt) {
          setBounded(ipEmailStore, key, { count: 1, resetAt: now + windowMs }, now);
        } else {
          current.count += 1;
        }
      } else if (res.statusCode === 200) {
        ipEmailStore.delete(key);
        void ensureRedisReady().then((r) => r?.del(redisKey));
      }
      return originalJson(body);
    };

    next();
  })();
}

/**
 * Reusable key-scoped rate limiter for webhooks, sends, AI classification, and approvals.
 */
export function createKeyRateLimiter(options: {
  namespace: string;
  windowMs: number;
  maxRequests: number;
  keyFn?: (req: Request) => string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const rawKey = options.keyFn ? options.keyFn(req) : req.companyId || getClientIp(req);
      const key = `${options.namespace}::${rawKey}`;
      const now = Date.now();

      const redisRes = await consumeRedisWindow(`il:rl:k:${genericEpoch}:${key}`, options.windowMs);
      if (redisRes) {
        if (redisRes.count > options.maxRequests) {
          sendRateLimitExceeded(res, req, Math.ceil(redisRes.pttlMs / 1000), options.maxRequests);
          return;
        }
        res.setHeader('X-RateLimit-Limit', options.maxRequests);
        res.setHeader('X-RateLimit-Remaining', Math.max(0, options.maxRequests - redisRes.count));
        next();
        return;
      }

      const record = genericLimitStore.get(key);
      if (!record || now > record.resetAt) {
        setBounded(genericLimitStore, key, { count: 1, resetAt: now + options.windowMs }, now);
        res.setHeader('X-RateLimit-Limit', options.maxRequests);
        res.setHeader('X-RateLimit-Remaining', options.maxRequests - 1);
        next();
        return;
      }

      if (record.count >= options.maxRequests) {
        sendRateLimitExceeded(res, req, Math.ceil((record.resetAt - now) / 1000), options.maxRequests);
        return;
      }

      record.count += 1;
      res.setHeader('X-RateLimit-Limit', options.maxRequests);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, options.maxRequests - record.count));
      next();
    })();
  };
}

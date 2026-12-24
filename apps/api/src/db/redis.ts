import crypto from 'node:crypto';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

let redisClient: Redis | null = null;
let redisSubscriber: Redis | null = null;
let lastConfiguredUrl = '';
const INSTANCE_ID = crypto.randomUUID();

function buildRedisRetryStrategy(times: number): number {
  return Math.min(times * 100, 3000);
}

export function getRedisClient(): Redis | null {
  const url = (env.REDIS_URL || '').trim();
  if (!url) {
    return null;
  }

  if (redisClient && lastConfiguredUrl !== url) {
    redisClient.disconnect();
    redisClient = null;
  }

  if (!redisClient) {
    lastConfiguredUrl = url;
    redisClient = new Redis(url, {
      maxRetriesPerRequest: 3,
      connectTimeout: 5000,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: buildRedisRetryStrategy,
    });
    redisClient.on('error', (err: unknown) => {
      logger.error({ err }, 'Redis connection error');
    });
  }
  return redisClient;
}

/**
 * Ensures the singleton Redis client has completed handshake when REDIS_URL is configured.
 * Returns null gracefully if Redis is disabled or temporarily unreachable.
 */
export async function ensureRedisReady(): Promise<Redis | null> {
  const client = getRedisClient();
  if (!client) return null;
  if (client.status === 'ready') return client;
  if (client.status === 'wait') {
    try {
      await client.connect();
      const statusAfter: string = client.status;
      return statusAfter === 'ready' ? client : null;
    } catch (err: unknown) {
      logger.warn({ err }, 'Redis lazy connect failed; continuing in fallback mode');
      return null;
    }
  }
  return null;
}

/**
 * Creates a dedicated ioredis connection configured per BullMQ requirements
 * (`maxRetriesPerRequest: null`, `enableReadyCheck: false`).
 */
export function createBullMqConnection(): Redis | null {
  const url = (env.REDIS_URL || '').trim();
  if (!url) return null;
  const conn = new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectTimeout: 5000,
    retryStrategy: buildRedisRetryStrategy,
  });
  conn.on('error', (err: unknown) => {
    logger.error({ err }, 'BullMQ Redis connection error');
  });
  return conn;
}

const WS_COORDINATION_CHANNEL = 'insightloop:ws:events';

export interface CoordinatedWsMessage {
  instanceId: string;
  event: 'dashboard.update' | 'whatsapp.event';
  payload: Record<string, unknown>;
}

/**
 * Publishes an internal real-time event across API instances when Redis is connected.
 */
export async function publishWsCoordinationEvent(
  event: 'dashboard.update' | 'whatsapp.event',
  payload: Record<string, unknown>
): Promise<boolean> {
  const client = await ensureRedisReady();
  if (!client) return false;
  try {
    const message: CoordinatedWsMessage = { instanceId: INSTANCE_ID, event, payload };
    await client.publish(WS_COORDINATION_CHANNEL, JSON.stringify(message));
    return true;
  } catch (err: unknown) {
    logger.warn({ err, event }, 'Failed to publish WS coordination event to Redis');
    return false;
  }
}

/**
 * Subscribes this server instance to cross-node WS coordination events, filtering
 * out messages originated by this same process instance to prevent duplicate emits.
 */
export async function subscribeWsCoordinationEvents(
  onMessage: (event: 'dashboard.update' | 'whatsapp.event', payload: Record<string, unknown>) => void
): Promise<boolean> {
  const url = (env.REDIS_URL || '').trim();
  if (!url) return false;
  if (!redisSubscriber) {
    const sub = new Redis(url, {
      maxRetriesPerRequest: null,
      connectTimeout: 5000,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: buildRedisRetryStrategy,
    });
    sub.on('error', (err: unknown) => {
      logger.error({ err }, 'Redis WS subscriber error');
    });
    sub.on('message', (_channel: string, raw: string) => {
      try {
        const parsed = JSON.parse(raw) as CoordinatedWsMessage;
        if (parsed.instanceId === INSTANCE_ID) return;
        onMessage(parsed.event, parsed.payload);
      } catch {
        // SILENT-FALLBACK-REASON: Malformed pub/sub payloads are ignored without crashing subscriber
      }
    });
    try {
      await sub.connect();
      await sub.subscribe(WS_COORDINATION_CHANNEL);
      redisSubscriber = sub;
    } catch (err: unknown) {
      logger.warn({ err }, 'Redis WS subscriber unavailable; continuing in single-instance WS mode');
      sub.disconnect();
      return false;
    }
  }
  return true;
}

export async function closeRedis(): Promise<void> {
  const targets: { name: string; client: Redis | null; clear: () => void }[] = [
    { name: 'subscriber', client: redisSubscriber, clear: () => { redisSubscriber = null; } },
    { name: 'primary', client: redisClient, clear: () => { redisClient = null; } },
  ];

  for (const target of targets) {
    if (!target.client) continue;
    try {
      await target.client.quit();
      logger.info({ client: target.name }, 'Redis connection closed cleanly');
    } catch (err: unknown) {
      logger.warn({ err, client: target.name }, 'Error closing Redis connection; forcing disconnect');
      target.client.disconnect();
    } finally {
      target.clear();
    }
  }
  lastConfiguredUrl = '';
}

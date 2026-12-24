import { getDb, getClient } from '../../db/mongo.js';
import { getPgClient } from '../../db/postgres.js';
import { getRedisClient } from '../../db/redis.js';
import { env } from '../../config/env.js';

export interface MongoHealthCheck {
  configured?: boolean;
  status: 'up' | 'down' | 'disabled';
  latency_ms: number;
  pool: {
    maxPoolSize: number;
    minPoolSize: number;
  };
}

export interface RedisHealthCheck {
  configured: boolean;
  status: 'up' | 'down' | 'disabled';
  latency_ms?: number;
}

export interface PostgresHealthCheck {
  configured: boolean;
  status: 'up' | 'down' | 'disabled';
  latency_ms?: number;
}

export class HealthRepository {
  static async checkMongo(): Promise<MongoHealthCheck> {
    const client = getClient();
    if (!client && env.DB_BACKEND === 'postgres') {
      return { configured: false, status: 'disabled', latency_ms: -1, pool: { maxPoolSize: 0, minPoolSize: 0 } };
    }
    const maxPoolSize = client?.options?.maxPoolSize ?? 100;
    const minPoolSize = client?.options?.minPoolSize ?? 0;
    try {
      const db = getDb();
      const start = performance.now();
      await db.command({ ping: 1 });
      const latency_ms = Number((performance.now() - start).toFixed(2));
      return { configured: true, status: 'up', latency_ms, pool: { maxPoolSize, minPoolSize } };
    } catch {
      // SILENT-FALLBACK-REASON: Health probe returns down status without throwing to allow readiness check evaluation
      return { configured: true, status: 'down', latency_ms: -1, pool: { maxPoolSize, minPoolSize } };
    }
  }

  static async pingMongo(): Promise<boolean> {
    const check = await this.checkMongo();
    return check.status === 'up';
  }

  static async checkRedis(): Promise<RedisHealthCheck> {
    const client = getRedisClient();
    if (!client) {
      return { configured: false, status: 'disabled' };
    }
    try {
      if (client.status === 'wait' && typeof client.connect === 'function') {
        await client.connect();
      } else if (client.status !== undefined && client.status !== 'ready') {
        return { configured: true, status: 'down', latency_ms: -1 };
      }
      const start = performance.now();
      await client.ping();
      const latency_ms = Number((performance.now() - start).toFixed(2));
      return { configured: true, status: 'up', latency_ms };
    } catch {
      // SILENT-FALLBACK-REASON: Redis probe returns down status without throwing to allow degraded operation
      return { configured: true, status: 'down', latency_ms: -1 };
    }
  }

  static async checkPostgres(): Promise<PostgresHealthCheck> {
    const client = getPgClient();
    if (!client) {
      return { configured: false, status: 'disabled' };
    }
    try {
      const start = performance.now();
      await client`SELECT 1`;
      const latency_ms = Number((performance.now() - start).toFixed(2));
      return { configured: true, status: 'up', latency_ms };
    } catch {
      // SILENT-FALLBACK-REASON: PostgreSQL health probe returns down status cleanly without throwing
      return { configured: true, status: 'down', latency_ms: -1 };
    }
  }
}

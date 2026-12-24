import type { Db } from 'mongodb';
import http from 'node:http';
import { app } from './app.js';
import { env } from './config/env.js';
import { connectMongo, closeMongo } from './db/mongo.js';
import { closePostgres, connectPostgres, isPgConfigured } from './db/postgres.js';
import { closeRedis } from './db/redis.js';
import { setupWebSocketGateway, closeWebSockets } from './ws/gateway.js';
import { assertRuntimeStartupInvariants } from './config/startupInvariants.js';
import { ensureRedisReady } from './db/redis.js';
import { isQueueSystemEnabled, startBullMqWorkers, stopQueuesAndWorkers } from './queues/queue.config.js';
import { logger } from './utils/logger.js';

const server = http.createServer(app);
server.requestTimeout = env.HTTP_REQUEST_TIMEOUT_MS;
server.headersTimeout = env.HTTP_REQUEST_TIMEOUT_MS + 5000;
server.keepAliveTimeout = 65000;

// Attach WebSocket gateway
setupWebSocketGateway(server);

let isShuttingDown = false;

export async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal }, 'Graceful shutdown initiated');

  const shutdownTimeout = setTimeout(() => {
    logger.error('Graceful shutdown timed out (10s), forcing exit');
    process.exit(1);
  }, 10000);
  shutdownTimeout.unref();

  try {
    // 1. Close WebSockets with code 1001 (Going Away)
    closeWebSockets(1001, 'Going Away');

    // 2. Stop accepting new HTTP connections and drain in-flight requests
    server.closeIdleConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    logger.info('HTTP server closed');

    // Allow in-flight closed connection handlers to settle
    await new Promise((r) => setTimeout(r, 100));

    // 3. Stop BullMQ queues & workers cleanly before database disconnect
    await stopQueuesAndWorkers();

    // 4. Close MongoDB connection pool
    await closeMongo();
    logger.info('MongoDB connection closed');

    // 5. Close PostgreSQL and Redis connections if active
    await closePostgres();
    await closeRedis();
    logger.info('PostgreSQL and Redis connections closed');

    clearTimeout(shutdownTimeout);
    logger.info('Graceful shutdown completed successfully');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during graceful shutdown');
    clearTimeout(shutdownTimeout);
    process.exit(1);
  }
}

process.on('uncaughtException', (err: unknown) => {
  const errName = (err as { name?: string })?.name;
  const errMsg = (err as Error)?.message || '';
  if (isShuttingDown && (errName === 'MongoClientClosedError' || errMsg.includes('client was closed'))) {
    return;
  }
  logger.error({ err }, 'Uncaught exception');
  process.exit(1);
});

process.on('SIGTERM', () => {
  void gracefulShutdown('SIGTERM');
});

process.on('SIGINT', () => {
  void gracefulShutdown('SIGINT');
});

async function start() {
  let mongoDb: Db | null = null;
  if (env.DB_BACKEND !== 'postgres') {
    mongoDb = await connectMongo();
  }
  if (env.DB_BACKEND === 'postgres' || isPgConfigured()) {
    await connectPostgres();
  }
  await assertRuntimeStartupInvariants(mongoDb);
  await ensureRedisReady();
  if (env.RUN_EMBEDDED_WORKERS && isQueueSystemEnabled()) {
    startBullMqWorkers();
  }
  server.listen(env.PORT, env.HOST, () => {
    logger.info({ host: env.HOST, port: env.PORT, dbBackend: env.DB_BACKEND }, 'InsightLoop Node API listening');
  });
}

// Only start listening if not running inside vitest
if (!process.env.VITEST) {
  start().catch((err: unknown) => {
    logger.error({ err }, 'Failed to start Node API server');
    process.exit(1);
  });
}

export { server };

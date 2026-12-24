import { env } from './config/env.js';
import { closeMongo, connectMongo } from './db/mongo.js';
import { closePostgres, connectPostgres, isPgConfigured } from './db/postgres.js';
import { closeRedis, ensureRedisReady } from './db/redis.js';
import { wireAiIntelligenceHooks } from './modules/ai-intelligence/aiIntelligence.service.js';
import { wireNotebookHooks } from './modules/notebook/notebook.service.js';
import { startBullMqWorkers, stopQueuesAndWorkers } from './queues/queue.config.js';
import { logger } from './utils/logger.js';

let isShuttingDown = false;

async function shutdownWorker(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal }, 'Worker process received shutdown signal');
  try {
    await stopQueuesAndWorkers();
    await closeMongo();
    await closePostgres();
    await closeRedis();
    logger.info('Worker process exited cleanly');
    process.exit(0);
  } catch (err: unknown) {
    logger.error({ err }, 'Error stopping worker process cleanly');
    process.exit(1);
  }
}

process.on('SIGTERM', () => {
  void shutdownWorker('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdownWorker('SIGINT');
});

async function main(): Promise<void> {
  if (!env.REDIS_URL) {
    throw new Error('REDIS_URL is required to run standalone BullMQ workers');
  }
  if (env.DB_BACKEND !== 'postgres') {
    await connectMongo();
  }
  if (env.DB_BACKEND === 'postgres' || isPgConfigured()) {
    await connectPostgres();
  }
  await ensureRedisReady();
  wireAiIntelligenceHooks();
  wireNotebookHooks();
  startBullMqWorkers();
  logger.info({ dbBackend: env.DB_BACKEND }, 'InsightLoop BullMQ worker daemon active');
}

if (!process.env.VITEST) {
  main().catch((err: unknown) => {
    logger.error({ err }, 'Worker daemon failed to start');
    process.exit(1);
  });
}

import { HealthRepository } from './health.repository.js';
import { env } from '../../config/env.js';
import { appMetrics } from '../../utils/metrics.js';

export class HealthService {
  static getLiveness() {
    return { status: 'ok', service: 'InsightLoop Node API' };
  }

  static async getReadiness() {
    const [mongo, postgresql] = await Promise.all([
      HealthRepository.checkMongo(),
      HealthRepository.checkPostgres(),
    ]);
    const ready = env.DB_BACKEND === 'postgres' ? postgresql.status === 'up' : mongo.status === 'up';

    return {
      status: ready ? 'ready' : 'unhealthy',
      ready,
      checks: {
        mongodb: mongo.status,
        postgresql: postgresql.status,
      },
    };
  }

  static async getDetailedHealth() {
    const startLag = performance.now();
    await new Promise((resolve) => setImmediate(resolve));
    const event_loop_lag_ms = Number((performance.now() - startLag).toFixed(3));

    const [mongo, postgresql, redis] = await Promise.all([
      HealthRepository.checkMongo(),
      HealthRepository.checkPostgres(),
      HealthRepository.checkRedis(),
    ]);

    const mem = process.memoryUsage();
    const primaryUp = env.DB_BACKEND === 'postgres' ? postgresql.status === 'up' : mongo.status === 'up';
    const isHealthy =
      primaryUp &&
      postgresql.status !== 'down' &&
      (env.DB_BACKEND === 'postgres' || mongo.status !== 'down') &&
      redis.status !== 'down';

    return {
      status: isHealthy ? 'healthy' : 'degraded',
      ready: primaryUp,
      db_backend: env.DB_BACKEND,
      uptime_seconds: Number(process.uptime().toFixed(2)),
      timestamp: new Date().toISOString(),
      event_loop_lag_ms,
      memory: {
        rss_bytes: mem.rss,
        heap_total_bytes: mem.heapTotal,
        heap_used_bytes: mem.heapUsed,
        external_bytes: mem.external,
      },
      checks: {
        mongodb: mongo,
        postgresql,
        redis,
      },
    };
  }

  static async getPrometheusMetrics(): Promise<string> {
    const detailed = await this.getDetailedHealth();
    return [
      '# HELP process_uptime_seconds Process uptime in seconds',
      '# TYPE process_uptime_seconds gauge',
      `process_uptime_seconds ${detailed.uptime_seconds}`,
      '# HELP nodejs_eventloop_lag_seconds Event loop lag in seconds',
      '# TYPE nodejs_eventloop_lag_seconds gauge',
      `nodejs_eventloop_lag_seconds ${(detailed.event_loop_lag_ms / 1000).toFixed(6)}`,
      '# HELP nodejs_memory_rss_bytes Resident Set Size memory',
      '# TYPE nodejs_memory_rss_bytes gauge',
      `nodejs_memory_rss_bytes ${detailed.memory.rss_bytes}`,
      '# HELP nodejs_memory_heap_used_bytes Heap used memory',
      '# TYPE nodejs_memory_heap_used_bytes gauge',
      `nodejs_memory_heap_used_bytes ${detailed.memory.heap_used_bytes}`,
      '# HELP mongodb_up MongoDB connection status (1 = up, 0 = down, -1 = disabled)',
      '# TYPE mongodb_up gauge',
      `mongodb_up ${detailed.checks.mongodb.status === 'up' ? 1 : detailed.checks.mongodb.status === 'down' ? 0 : -1}`,
      '# HELP mongodb_ping_latency_ms MongoDB ping latency in milliseconds',
      '# TYPE mongodb_ping_latency_ms gauge',
      `mongodb_ping_latency_ms ${Math.max(detailed.checks.mongodb.latency_ms, 0)}`,
      '# HELP redis_up Redis connection status (1 = up, 0 = down, -1 = disabled)',
      '# TYPE redis_up gauge',
      `redis_up ${detailed.checks.redis.status === 'up' ? 1 : detailed.checks.redis.status === 'down' ? 0 : -1}`,
      '# HELP insightloop_whatsapp_webhooks_total Total verified Meta webhooks processed',
      '# TYPE insightloop_whatsapp_webhooks_total counter',
      `insightloop_whatsapp_webhooks_total ${appMetrics.whatsappWebhooksTotal}`,
      '# HELP insightloop_whatsapp_messages_sent_total Total outbound WhatsApp messages sent',
      '# TYPE insightloop_whatsapp_messages_sent_total counter',
      `insightloop_whatsapp_messages_sent_total ${appMetrics.whatsappMessagesSentTotal}`,
      '# HELP insightloop_whatsapp_messages_send_failed_total Total failed outbound WhatsApp sends',
      '# TYPE insightloop_whatsapp_messages_send_failed_total counter',
      `insightloop_whatsapp_messages_send_failed_total ${appMetrics.whatsappMessagesSendFailedTotal}`,
      '# HELP insightloop_ai_classifications_total Total structured AI calls succeeded',
      '# TYPE insightloop_ai_classifications_total counter',
      `insightloop_ai_classifications_total ${appMetrics.aiClassificationsTotal}`,
      '# HELP insightloop_ai_classification_errors_total Total structured AI call failures',
      '# TYPE insightloop_ai_classification_errors_total counter',
      `insightloop_ai_classification_errors_total ${appMetrics.aiClassificationErrorsTotal}`,
      '# HELP insightloop_proposals_created_total Total business action proposals created',
      '# TYPE insightloop_proposals_created_total counter',
      `insightloop_proposals_created_total ${appMetrics.proposalsCreatedTotal}`,
      '# HELP insightloop_proposals_approved_total Total business action proposals executed',
      '# TYPE insightloop_proposals_approved_total counter',
      `insightloop_proposals_approved_total ${appMetrics.proposalsApprovedTotal}`,
      '# HELP insightloop_proposals_rejected_total Total business action proposals rejected',
      '# TYPE insightloop_proposals_rejected_total counter',
      `insightloop_proposals_rejected_total ${appMetrics.proposalsRejectedTotal}`,
      '# HELP insightloop_proposals_failed_total Total proposal execution failures',
      '# TYPE insightloop_proposals_failed_total counter',
      `insightloop_proposals_failed_total ${appMetrics.proposalsFailedTotal}`,
      '# HELP insightloop_ledger_reconciliation_exceptions_total Total ledger reconciliation mismatches detected',
      '# TYPE insightloop_ledger_reconciliation_exceptions_total counter',
      `insightloop_ledger_reconciliation_exceptions_total ${appMetrics.ledgerReconciliationExceptionsTotal}`,
      '# HELP postgres_up PostgreSQL connection status (1 = up, 0 = down, -1 = disabled)',
      '# TYPE postgres_up gauge',
      `postgres_up ${detailed.checks.postgresql.status === 'up' ? 1 : detailed.checks.postgresql.status === 'down' ? 0 : -1}`,
      '# HELP insightloop_pg_shadow_mismatches_total Total dual-shadow MongoDB vs PostgreSQL read mismatches',
      '# TYPE insightloop_pg_shadow_mismatches_total counter',
      `insightloop_pg_shadow_mismatches_total ${appMetrics.pgShadowMismatchesTotal}`,
      '# HELP insightloop_redis_hits_total Total Redis cache hits',
      '# TYPE insightloop_redis_hits_total counter',
      `insightloop_redis_hits_total ${appMetrics.redisHitsTotal}`,
      '# HELP insightloop_redis_misses_total Total Redis cache misses',
      '# TYPE insightloop_redis_misses_total counter',
      `insightloop_redis_misses_total ${appMetrics.redisMissesTotal}`,
      '# HELP insightloop_queue_jobs_enqueued_total Total BullMQ background jobs enqueued',
      '# TYPE insightloop_queue_jobs_enqueued_total counter',
      `insightloop_queue_jobs_enqueued_total ${appMetrics.queueJobsEnqueuedTotal}`,
      '# HELP insightloop_queue_jobs_completed_total Total BullMQ background jobs completed',
      '# TYPE insightloop_queue_jobs_completed_total counter',
      `insightloop_queue_jobs_completed_total ${appMetrics.queueJobsCompletedTotal}`,
      '# HELP insightloop_queue_jobs_failed_total Total BullMQ background jobs failed',
      '# TYPE insightloop_queue_jobs_failed_total counter',
      `insightloop_queue_jobs_failed_total ${appMetrics.queueJobsFailedTotal}`,
      '',
    ].join('\n');
  }
}

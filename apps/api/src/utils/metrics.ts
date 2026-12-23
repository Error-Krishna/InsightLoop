/**
 * Aggregate in-process Prometheus counters for WhatsApp, AI Intelligence,
 * Approval Engine, Financial Ledger, Cache, and Background Queue operations (strictly free of PII/tokens).
 */
export const appMetrics = {
  whatsappWebhooksTotal: 0,
  whatsappWebhookFailuresTotal: 0,
  whatsappMessagesSentTotal: 0,
  whatsappMessagesSendFailedTotal: 0,
  aiClassificationsTotal: 0,
  aiClassificationErrorsTotal: 0,
  proposalsCreatedTotal: 0,
  proposalsApprovedTotal: 0,
  proposalsRejectedTotal: 0,
  proposalsFailedTotal: 0,
  ledgerReconciliationExceptionsTotal: 0,
  redisHitsTotal: 0,
  redisMissesTotal: 0,
  queueJobsEnqueuedTotal: 0,
  queueJobsCompletedTotal: 0,
  queueJobsFailedTotal: 0,
  pgShadowMismatchesTotal: 0,
};

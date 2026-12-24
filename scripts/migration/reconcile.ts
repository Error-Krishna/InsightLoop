#!/usr/bin/env tsx
/**
 * scripts/migration/reconcile.ts
 *
 * Read-only reconciliation & financial parity audit between MongoDB (source of truth pre-cutover)
 * and PostgreSQL 17 (target cluster).
 */
import { closeMongo, connectMongo } from '../../apps/api/src/db/mongo.js';
import { closePostgres, connectPostgres } from '../../apps/api/src/db/postgres.js';
import { reconcileMongoVsPostgres } from '../../apps/api/src/db/migration/etl.js';

async function main() {
  const db = await connectMongo();
  await connectPostgres();
  try {
    const report = await reconcileMongoVsPostgres(db);
    console.log('=== InsightLoop MongoDB <-> PostgreSQL 17 Reconciliation Report ===');
    console.table(report.tableCounts);
    console.log('\nFinancial Parity:', JSON.stringify(report.financialParity, null, 2));
    if (!report.passed) {
      console.error('❌ Reconciliation FAILED.');
      process.exitCode = 1;
    } else {
      console.log('✅ Reconciliation PASSED cleanly.');
    }
  } finally {
    await closePostgres();
    await closeMongo();
  }
}

main().catch((err: unknown) => {
  console.error('Reconciliation failed:', err);
  process.exit(1);
});

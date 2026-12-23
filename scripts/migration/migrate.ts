#!/usr/bin/env tsx
/**
 * scripts/migration/migrate.ts
 *
 * Idempotent, checkpointed MongoDB -> PostgreSQL 17 backfill & verification script.
 * Usage:
 *   DATABASE_URL=... MONGODB_URI=... pnpm dlx tsx scripts/migration/migrate.ts [--batch-size=250] [--resume] [--dry-run]
 */
import path from 'node:path';
import { closeMongo, connectMongo } from '../../apps/api/src/db/mongo.js';
import { closePostgres, connectPostgres } from '../../apps/api/src/db/postgres.js';
import { collectMongoInventory, runMongoToPgBackfill } from '../../apps/api/src/db/migration/etl.js';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const resume = args.includes('--resume');
  const batchArg = args.find((a) => a.startsWith('--batch-size='));
  const batchSize = batchArg ? Number(batchArg.split('=')[1]) : 250;
  const checkpointArg = args.find((a) => a.startsWith('--checkpoint='));
  const checkpointPath = checkpointArg
    ? path.resolve(checkpointArg.split('=')[1])
    : path.resolve('scripts/migration/.checkpoint.json');

  const db = await connectMongo();
  if (!dryRun) {
    await connectPostgres();
  }

  try {
    const inventory = await collectMongoInventory(db);
    console.log('=== Source MongoDB Inventory ===');
    console.table(inventory);

    const report = await runMongoToPgBackfill({
      db,
      batchSize,
      checkpointPath,
      resume,
      dryRun,
    });

    console.log('\n=== Migration Backfill Summary ===');
    console.log(`Duration: ${report.durationMs}ms | Batch Size: ${report.batchSize} | Dry Run: ${dryRun}`);
    console.table(report.migratedCounts);

    if (report.anomalies.length > 0) {
      console.warn(`\n⚠️ Recorded ${report.anomalies.length} migration anomaly/anomalies:`);
      console.table(report.anomalies.slice(0, 25));
    } else {
      console.log('\n✅ Zero migration anomalies encountered.');
    }

    if (!dryRun) {
      console.log('\n=== Post-Backfill Reconciliation Report ===');
      console.table(report.reconciliation.tableCounts);
      console.log('Financial Parity:', report.reconciliation.financialParity);
      if (!report.reconciliation.passed) {
        console.error('❌ Reconciliation check FAILED. Inspect variances above before cutover.');
        process.exitCode = 1;
      } else {
        console.log('✅ Reconciliation PASSED cleanly (counts, payments, wages, and double-entry balance match).');
      }
    }
  } finally {
    await closePostgres();
    await closeMongo();
  }
}

main().catch((err: unknown) => {
  console.error('Migration script failed:', err);
  process.exit(1);
});

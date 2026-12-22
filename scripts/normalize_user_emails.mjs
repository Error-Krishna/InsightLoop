#!/usr/bin/env node
/**
 * scripts/normalize_user_emails.mjs
 *
 * Non-destructive audit & optional normalization helper for legacy user emails
 * prior to relying on exact lowercase indexed lookups on `{ email: 1 }`.
 *
 * Usage:
 *   node scripts/normalize_user_emails.mjs          # Dry-run audit (read-only)
 *   node scripts/normalize_user_emails.mjs --apply  # Normalize non-conflicting records
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { MongoClient } = require(path.join(rootDir, 'apps/api/node_modules/mongodb'));

const apply = process.argv.includes('--apply');
const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/InsightLoop_test';
const dbName = process.env.MONGODB_DB_NAME || 'InsightLoop_test';

async function main() {
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db(dbName);
    const usersCol = db.collection('user');

    const byLower = new Map();
    const cursor = usersCol.find({}, { projection: { _id: 1, email: 1 } });
    for await (const doc of cursor) {
      if (typeof doc.email !== 'string') continue;
      const lower = doc.email.trim().toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, []);
      byLower.get(lower).push({ _id: doc._id, email: doc.email });
    }

    const duplicates = [];
    const needsUpdate = [];
    for (const [lower, entries] of byLower.entries()) {
      if (entries.length > 1) {
        duplicates.push({ normalized: lower, count: entries.length, ids: entries.map((e) => String(e._id)) });
      } else if (entries[0].email !== lower) {
        needsUpdate.push({ _id: entries[0]._id, from: entries[0].email, to: lower });
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          totalUsersScanned: Array.from(byLower.values()).reduce((sum, list) => sum + list.length, 0),
          conflictingDuplicatesCount: duplicates.length,
          conflicts: duplicates,
          nonConflictingUpdatesNeeded: needsUpdate.length,
        },
        null,
        2
      )
    );

    if (duplicates.length > 0) {
      console.error('Conflicts detected; resolve duplicate case-variant accounts before normalizing overlapping emails.');
      if (apply) {
        process.exitCode = 1;
      }
    }

    if (apply && needsUpdate.length > 0) {
      let updated = 0;
      for (const item of needsUpdate) {
        await usersCol.updateOne({ _id: item._id }, { $set: { email: item.to } });
        updated += 1;
      }
      console.log(`Normalized ${updated} non-conflicting user email(s).`);
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('Email normalization check failed:', err);
  process.exit(1);
});

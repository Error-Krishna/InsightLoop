# InsightLoop: Database Migration & Schema Evolution Guide

**Document ID:** `docs/database/MIGRATION_GUIDE.md`  
**Date:** 2026-11-24  
**Author:** Database Administrator & Staff DevOps Engineer  
**Status:** Complete  

---

## 1. Schema Migration Strategy

InsightLoop manages schema evolution through deterministic, version-controlled migrations recorded in the `schema_migrations` collection.

### 1.1 Migration Tracking Invariant
- Collection: `schema_migrations`
- Current Schema Version: `1` (defined in `EXPECTED_SCHEMA_VERSION` in `apps/api/src/config/startupInvariants.ts`)
- Tracking Document:
  ```json
  {
    "_id": { "$oid": "..." },
    "name": "current_version",
    "version": 1,
    "applied_at": { "$date": "2026-10-18T12:00:00.000Z" }
  }
  ```
- **Fail-Fast Boot Gate**: During server boot, `assertStartupInvariants(db)` queries `schema_migrations`. If the database schema version does not equal `EXPECTED_SCHEMA_VERSION`, the server aborts startup immediately with a `StartupInvariantError`. This guarantees that outdated or unmigrated code cannot execute against incompatible data models.

---

## 2. Additive Index Migrations

Indexes are defined additively to ensure zero-downtime rolling upgrades on production replica sets:
- **Automatic Migration**: `ensureIndexes()` in `apps/api/src/db/mongo.ts` runs automatically upon `connectMongo()`.
- **Standalone Index Migration Script**:
  ```bash
  node scripts/apply_indexes_additive.mjs
  ```
  This script safely builds compound indexes with background/additive semantics and verifies that all existing collections possess their required unique constraints.

---

## 3. Step-by-Step Production Migration Runbook

Before executing any schema migration or data transformation on production MongoDB Atlas:

### Step 1: Pre-Migration Health & Snapshot Check
1. Verify cluster health:
   ```bash
   curl -s -H "Authorization: Bearer $METRICS_TOKEN" https://insightloop.onrender.com/health/detailed | jq .
   ```
2. Trigger an on-demand snapshot backup in MongoDB Atlas:
   - Navigate to **Atlas Dashboard -> Clusters -> InsightLoop -> Backup**.
   - Click **Take Snapshot Now**.
   - Note the snapshot ID before proceeding.

### Step 2: Dry-Run Migration on Staging / Test Replica
1. Seed the test database:
   ```bash
   pnpm tsx scripts/seed.ts mongodb://localhost:27017/InsightLoop_test
   ```
2. Execute migration script against test database:
   ```bash
   MONGODB_URI=mongodb://localhost:27017/InsightLoop_test node scripts/apply_indexes_additive.mjs
   ```
3. Run the complete automated test suite to confirm zero regressions:
   ```bash
   pnpm test
   pnpm test:contracts
   pnpm test:tenancy
   ```

### Step 3: Production Execution
1. Set maintenance window or announce brief maintenance.
2. Run migration script against production cluster:
   ```bash
   MONGODB_URI="$PROD_MONGODB_URI" MONGODB_DB_NAME="InsightLoop" node scripts/apply_indexes_additive.mjs
   ```
3. Deploy new application release on Render.
4. Verify startup invariant logs:
   ```bash
   render logs --service insightloop-api | grep "Connected to MongoDB"
   ```

### Step 4: Verification & Smoke Test
1. Query health endpoint:
   ```bash
   curl https://insightloop.onrender.com/health
   # Expected response: {"status":"ok","service":"InsightLoop Node API"}
   ```
2. Execute smoke tests against production endpoints (`scripts/smoke_test.mjs`).

---

## 4. Rollback Strategy

If a migration fails or unexpected data errors occur:
1. **Application Rollback**: Roll back the web service deployment on Render to the previous verified commit.
2. **Database Snapshot Restore**:
   - In MongoDB Atlas, select the pre-migration snapshot taken in Step 1.
   - Choose **Restore Snapshot -> Restore to this cluster** (or restore to a new target cluster if forensic analysis is needed).
3. **Verify Index Integrity**:
   - Check index status in Atlas to ensure replica set synchronization.

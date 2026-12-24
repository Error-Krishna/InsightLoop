# InsightLoop: MongoDB to PostgreSQL 17 Migration Runbook

**Status:** TESTED (Local Verification Completed Against MongoDB 8.2.5 rs0 + PostgreSQL 17.12 + Redis 8.8.0; Production Execution Requires Explicit Human Approval)  
**Target Branch:** `feat/modernisation-postgres`  
**Zero Data-Loss Guarantee:** Source MongoDB remains untouched (`read-only` extraction) throughout Stages A–J and is retained as a warm rollback source until production sign-off.

---

## 1. Environment Variables & Cutover Controls

Declared in `apps/api/src/config/env.ts`, `.env.example`, `render-blueprint.yaml`, and `docker-compose.yml`:

| Variable | Allowed Values / Default | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | `postgresql://<user>:<pass>@<host>:5432/<db>` (or unset during Mongo-only) | PostgreSQL 17 connection string (test safety guard requires `_test` suffix on localhost under `NODE_ENV=test` / `VITEST`) |
| `PG_POOL_MAX` | Integer, default `20` | `postgres` connection pool size per API/worker process |
| `DB_BACKEND` | `'mongo'` (default) \| `'dual_shadow'` \| `'postgres'` | Primary routing mode across all 14 module proxies in `apps/api/src/db/pg/router.ts` |
| `PG_MODULES` | Comma-separated module keys or `*` / `all` (default `""`) | Stage F selective module-by-module routing while `DB_BACKEND=mongo` or `dual_shadow` (`contact`, `auth`, `profile`, `inventory`, `workers`, `bills`, `ledger`, `approvals`, `entityResolver`, `notebook`, `whatsapp`, `whatsappInbox`, `dashboard`, `ai`) |

---

## 2. Phased Cutover Execution Procedure (Stages A–J)

### Stage A — Target Schema Provisioning & Least-Privilege RLS Setup

1. Create a non-superuser application database role with `NOBYPASSRLS` (for example `insightloop_app`) and grant `USAGE`, `CREATE` as needed for setup, while keeping schema ownership separate from the application role so PostgreSQL `FORCE ROW LEVEL SECURITY` (`0001_enable_rls.sql`) applies strictly even if table owners run maintenance queries.
2. Apply Drizzle migrations (`apps/api/drizzle/0000_initial_schema.sql`, `0001_enable_rls.sql`, `0002_add_cost_auto_calculated.sql`):
   ```bash
   DATABASE_URL="postgresql://<migration_role>@<host>:5432/<db>" \
     pnpm --filter @insightloop/api drizzle:migrate
   ```
3. Verify tables (`31` relational tables), `CHECK` constraints (`total_debit = total_credit`, `quantity >= 0`, `NOT (debit > 0 AND credit > 0)`), and RLS policies on all `27` tenant/nullable-tenant tables.

### Stage B — Dry-Run Inventory & Anomaly Scan

Inspect source collections, orphaned foreign keys, malformed/unbalanced ledger entries, or missing emails without writing to PostgreSQL:

```bash
MONGODB_URI="mongodb://..." \
  pnpm --filter @insightloop/api exec tsx ../../scripts/migration/migrate.ts --dry-run --batch-size=250
```

Review `report.anomalies` explicitly (`ORPHAN_COMPANY_FK`, `ORPHAN_WORKER_FK`, `ORPHAN_ITEM_FK`, `ORPHAN_FK`, `UNBALANCED_JOURNAL_ENTRY`, `MISSING_EMAIL`). Historical invalid records are never silently dropped — resolve or document each entry before Stage C.

### Stage C — Idempotent Checkpointed MongoDB -> PostgreSQL Backfill & Reconciliation

Execute the cursor-batched backfill (persists `.checkpoint.json` per collection for resumable `--resume` execution and records every mapping in `migration_id_mappings` via `deterministicPgUuid`):

```bash
MONGODB_URI="mongodb://..." DATABASE_URL="postgresql://..." \
  pnpm --filter @insightloop/api exec tsx ../../scripts/migration/migrate.ts --batch-size=250 --checkpoint=scripts/migration/.checkpoint.json
```

Verify reconciliation independently in read-only mode (`reconcileMongoVsPostgres`):

```bash
MONGODB_URI="mongodb://..." DATABASE_URL="postgresql://..." \
  pnpm --filter @insightloop/api exec tsx ../../scripts/migration/reconcile.ts
```

**Gate Criteria to Proceed:**
- `tableCounts` match cleanly across all `14` audited pairs (accounting only for explicitly reviewed anomalies).
- `billsTotalMatch === true`, `billsPaidMatch === true`, `workerPayMatch === true` (exact `BigInt` minor-unit paisa comparison via `toPaisa`).
- `pgJournalBalanced === true` (`SUM(debit) === SUM(credit)` across all migrated PostgreSQL journal entries).

### Stage D–E — Shadow-Read Verification (`DB_BACKEND=dual_shadow`)

Set `DB_BACKEND=dual_shadow` with `PG_MODULES=""` in staging:
- Application reads continue serving authoritative MongoDB results while asynchronously comparing PostgreSQL read outputs via `executeWithShadowRead` (`apps/api/src/db/dualRead.ts`).
- Monitor `insightloop_pg_shadow_mismatches_total` in `/metrics` and structured `Shadow read divergence` warnings in Pino logs. Confirm `0` unexplained divergences across active traffic.

### Stage F–H — Module-by-Module Cutover During Controlled Maintenance Window

> **Consistency Rule:** Do not run uncoordinated dual writes. Route cohesive module groups cleanly after freezing mutating traffic or running final delta sync:

1. Start with low-risk standalone modules:
   - `PG_MODULES="contact,auth,profile"` -> verify `/api/v1/auth/*`, `/api/v1/profile*`, `/api/v1/contact`.
2. Advance to operational inventory & analytics:
   - `PG_MODULES="contact,auth,profile,inventory,workers,bills"` -> verify stock deductions, bill invoicing (`company_sequences`), worker batches, and PDF exports.
3. Advance to communications, AI & ledger (atomic dependent group):
   - `PG_MODULES="contact,auth,profile,inventory,workers,bills,ledger,approvals,entityResolver,notebook,whatsapp,whatsappInbox,dashboard,ai"`.

### Stage I–J — Full PostgreSQL Cutover & GridFS -> Cloudflare R2 Sync

1. Run final delta sync & `scripts/migration/reconcile.ts` cleanly.
2. Migrate historical GridFS binaries cleanly (`STORAGE_DRIVER=s3` + `scripts/migrate_gridfs_to_r2.mjs`) with SHA-256 verification while keeping GridFS read fallback enabled.
3. Switch environment to `DB_BACKEND=postgres` (`PG_MODULES=""`) and verify `/api/v1/health/ready` (`checks.postgresql === "up"`, `ready === true`) and `/metrics` (`postgres_up 1`).
4. Retain MongoDB read-only backup untouched for the full post-cutover stability window prior to any archival retirement.

# InsightLoop: Rollback Runbook

**Status:** TESTED (Cutover/Fallback Routing Verified Automated in `apps/api/test/phase4_postgres_migration.test.ts` & `apps/api/test/phase4_postgres_modules.test.ts`)  
**Principle:** MongoDB is never modified destructively during migration or post-cutover stabilization. Both MongoDB and PostgreSQL share `isValidEntityId` compatibility and Redis cache invalidation remains multi-tenant scoped.

---

## 1. Trigger Conditions for Immediate Rollback

Initiate rollback immediately if any of the following occur in staging or production after shifting `PG_MODULES` or `DB_BACKEND=postgres`:

1. `/api/v1/health/ready` reports `ready: false` or `checks.postgresql: "down"` after pool retry recovery.
2. `insightloop_ledger_reconciliation_exceptions_total > 0` or any unexplained journal imbalance (`Total Debits !== Total Credits`).
3. Elevated `5xx` API error rate (`> 1%`), unexpected RLS `42501` permission denials on legitimate tenant queries, or connection pool saturation.
4. `insightloop_pg_shadow_mismatches_total` increases continuously under `DB_BACKEND=dual_shadow` with confirmed domain divergence.
5. Media asset checksum mismatch or R2 availability degradation (see Section 4).

---

## 2. Emergency Code & Traffic Rollback (Sub-60 Seconds, Zero Schema Drop)

### Case A: Before Exclusive PostgreSQL Traffic (`PG_MODULES` or `DB_BACKEND=dual_shadow`)

Because MongoDB was still the primary writer or only specific stateless modules shifted:

1. Update environment variables on API & BullMQ Worker services:
   ```bash
   DB_BACKEND=mongo
   PG_MODULES=""
   ```
2. Restart API and Worker services gracefully (`SIGTERM` drains in-flight requests and closes pools via `server.ts` and `worker.ts`).
3. Flush Redis read caches (`dashboard:overview:*`, `dashboard:summary:*`) if stale cached aggregates are suspected:
   ```bash
   redis-cli --scan --pattern "dashboard:*" | xargs -r redis-cli DEL
   ```
4. Verify `/api/v1/health/ready` (`checks.mongodb: "up"`, `ready: true`) and run `scripts/migration/reconcile.ts` to measure any writes landed during the window.

### Case B: After Exclusive PostgreSQL Writes Were Enabled (`DB_BACKEND=postgres`)

If writes already committed solely to PostgreSQL during the active window, follow this exact safe sequence so **zero post-cutover transactions are lost**:

1. **Halt Mutating Edge Traffic** cleanly (enable maintenance response or pause write workers) while keeping `DATABASE_URL` readable.
2. **Capture PostgreSQL Post-Cutover Delta** (every row created/updated after the cutover timestamp `T_cutover`, ordered by `updated_at` / `created_at`) before re-routing writes back to MongoDB, OR keep the deployment paused for forward-fix if the root cause is a single query/timeout fixable in minutes.
3. **Restore MongoDB Write Routing**: Set `DB_BACKEND=mongo` and `PG_MODULES=""`, restart API + worker processes, and replay/reconcile the delta records back into MongoDB collections before re-opening traffic.
4. **Do NOT run `DROP TABLE` or `TRUNCATE`** on PostgreSQL; inspect `pg_stat_activity`, server logs (Pino structured error logs), and `dead_letter_jobs` offline.

---

## 3. Application / Git Release Rollback

Rollback point on branch `feat/modernisation-postgres`:
- Clean `main` baseline prior to modernisation: commit `ab5d2347dc865efddf489199ce6b9e3860b78470`
- Phase 1 commit: `4d86870`
- Phase 2 commit: `8d10838`
- Phase 3 commit: `ad0c1f3`

All API response schemas (`_id` / `id`, pagination headers, JWT claims, WebSocket `/ws/dashboard/` and `/ws/whatsapp/` event envelopes) remain backward-compatible across Phase 1–4 commits, so rolling back the application container image to the previous Phase commit does not break existing SPA clients or external webhooks.

---

## 4. Storage & Background Job Rollback

- **Object Storage (`STORAGE_DRIVER=s3` -> `gridfs`)**: Because `scripts/migrate_gridfs_to_r2.mjs` copies objects non-destructively with SHA-256 checks, switching `STORAGE_DRIVER=gridfs` immediately falls back to MongoDB GridFS for reads and new writes without data loss. Any newly uploaded R2 keys since cutover remain downloadable during the reverse-copy window when `S3_*` credentials remain configured as secondary fallback in `StorageService` (`apps/api/src/modules/storage/storage.service.ts`).
- **BullMQ Queues**: Pending jobs persist in Redis DB (`bull:*`) across restarts; failed jobs after max retries are preserved in `dead_letter_jobs` for manual replay or inspection.

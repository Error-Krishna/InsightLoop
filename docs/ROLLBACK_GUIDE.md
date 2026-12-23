# InsightLoop: Free-Tier Deployment & Database Rollback Guide

**Last Updated:** 2026-12-23  
**Policy:** MongoDB source databases must **never** be dropped or modified during cutover. Every migration retains a clean rollback path.

---

## 1. Rolling Back Application Deployments

- **API (Render Free):**
  - Open Render Dashboard -> **InsightLoop API** -> **Events / Deploys** -> select the previous healthy deploy and click **Rollback to this deploy**.
- **Frontend SPA (Cloudflare Pages / Vercel):**
  - Open Deployments -> promote the previous verified production deployment instantaneously.

---

## 2. Rolling Back PostgreSQL Schema Migrations

- Always take a Neon branch or manual `pg_dump` snapshot prior to running new `pnpm --filter @insightloop/api drizzle:migrate` commands:
  ```bash
  pg_dump "$DIRECT_DATABASE_URL" -Fc -f pre_migration_backup.dump
  ```
- Neon Free supports instant **Point-in-Time Restore / Branching** inside its short-window retention period (e.g., restore a branch before the failed migration and point `DATABASE_URL` to the clean branch).
- For `storage_objects` (`0003_add_storage_objects.sql`), schema removal (only in emergency if reverting before PG runtime launch) leaves all `0000`–`0002` financial tables completely intact.

---

## 3. Rolling Back to Legacy MongoDB Mode (If Migrating Existing MongoDB Tenants)

If existing production tenants were backfilled from MongoDB via `scripts/migration/migrate.ts` and an unforeseen production issue happens shortly after switching `DB_BACKEND=postgres`:

1. Keep PostgreSQL online read-only or snapshot new records created since cutover before switching.
2. In Render Environment Variables, set:
   - `DB_BACKEND=mongo`
   - `STORAGE_DRIVER=gridfs`
   - `MONGODB_URI=<existing MongoDB Atlas URI>`
   - `MONGODB_DB_NAME=<existing DB name>`
3. Trigger Render manual restart (**no code revert required** — `createModuleRepoProxy`, `server.ts`, and `validateEnv` automatically switch back to MongoDB + GridFS cleanly).
4. Reconcile any transactions created in PostgreSQL during the post-cutover window before re-attempting PG cutover (`docs/modernisation/ROLLBACK_RUNBOOK.md`).

---

## 4. Rolling Back UI / Feature Flags Safely

- **WhatsApp Accidental Activation:** Set `WHATSAPP_ENABLED=false` in Render env and restart API — immediately restores `503 WHATSAPP_IN_DEVELOPMENT` server guard and In-Development UI badges across all workspaces.
- **Redis Connection Issues:** Clear `REDIS_URL` and set `QUEUE_ENABLED=false`, then restart API — immediately restores single-process in-memory rate limits and inline execution with zero downtime.

# InsightLoop: Modernisation Implementation Changelog

**Branch:** `feat/modernisation-postgres` (from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  

---

## Phase 0 — Repository Discovery & Baseline (`5c5baff`)
- Audited all 23 MongoDB collections + GridFS, 105 Express endpoints, 21 React pages, and deployment/CI gates.
- Authored baseline documentation (`MASTER_IMPLEMENTATION_PLAN.md`, `CURRENT_ARCHITECTURE.md`, `DATABASE_MAPPING.md`, `API_COMPATIBILITY_MATRIX.md`, `BASELINE_BENCHMARKS.md`) and recorded local baseline latencies.

## Phase 1 — Infrastructure, Auth & Immediate Query/Transaction Fixes (`4d86870`)
- Configured MongoDB connection pooling, graceful shutdown hooks, timeouts, and single-pass `ensureIndexes()` via `apps/api/src/db/mongo.ts` and `apps/api/src/config/startupInvariants.ts`.
- Replaced blocking `crypto.pbkdf2Sync` with async `argon2id` (`apps/api/src/utils/crypto.ts`), preserving PBKDF2 login verification and transparent login rehashing (`REHASH_PASSWORDS_ON_LOGIN`).
- Normalized emails to lowercase indexed lookups with `scripts/normalize_user_emails.mjs`.
- Propagated `AsyncLocalStorage<ClientSession>` inside `apps/api/src/db/transaction.ts` and `getCollection()`.
- Eliminated N+1 queries, double `updateOne`+`findOne` roundtrips, counter full-collection scans, and consolidated `/api/v1/dashboard/overview` while preserving optional pagination headers (`apps/api/src/utils/pagination.ts`).

## Phase 2 — Frontend State, Caching & UI Modernisation (`8d10838`)
- Introduced `@tanstack/react-query` v5 (`apps/web/src/lib/queryClient.tsx`) with strict `(userId, companyId)` cache key scoping and automatic session-switch cache isolation.
- Consolidated `DashboardPage` from 6 initial requests to 1 `/dashboard/overview/` query; added reference-counted coalesced WebSocket hub (`apps/web/src/lib/wsHub.ts`) eliminating duplicate reconnects and full-page reloads.
- Moved `<Suspense>` inside persistent `DashboardLayout`, fixed `GoogleSignInButton` re-initialization, replaced `structuredClone` keystroke copies on `ApprovalsCenterPage`, added `useDebouncedValue`, `useDeferredValue`, and `TablePagination`, bundled `@fontsource/inter`, and repaired invalid Tailwind `-150` classes.

## Phase 3 — Redis, BullMQ Background Workers & Cloudflare R2 (`ad0c1f3`)
- Activated `ioredis` (`apps/api/src/db/redis.ts`) with tenant-scoped `CacheService` single-flight stampede protection (`apps/api/src/services/cache.service.ts`), atomic Redis Lua sliding-window rate limiters (`rateLimiter.ts`), and distributed locking (`distributedLock.ts`).
- Built durable BullMQ worker queues (`apps/api/src/queues/queue.config.ts`, `apps/api/src/worker.ts`) for WhatsApp inbound messages/media, AI extraction, AI Notebook (`INTERPRETING` status + WS push), and SMTP emails with `dead_letter_jobs` archival.
- Implemented `@aws-sdk/client-s3` Cloudflare R2 storage driver (`apps/api/src/modules/storage/storage.service.ts`) with SHA-256 verification, presigned URLs, GridFS dual-read fallback, and `scripts/migrate_gridfs_to_r2.mjs`.

## Phase 4 — Safe MongoDB to PostgreSQL 17 Migration (`65a6162`)
- Created `31`-table Drizzle ORM schema (`apps/api/src/db/schema/{tenants,operations,financial,comms}.ts`), Drizzle migrations `0000`–`0002`, and `FORCE ROW LEVEL SECURITY` (`0001_enable_rls.sql`) on `27` tenant/nullable-tenant tables.
- Implemented fixed-point `BigInt` minor-unit money math (`apps/api/src/utils/decimal.ts`), `withTenantPgSession` & `AsyncLocalStorage<PgTx>` (`apps/api/src/db/postgres.ts`), shadow-read comparator (`apps/api/src/db/dualRead.ts`), and dual-mode repository routing proxies (`apps/api/src/db/pg/`).
- Implemented cursor-batched, checkpointed, resumable ETL and exact paisa reconciliation (`apps/api/src/db/migration/etl.ts`, `scripts/migration/{migrate,reconcile}.ts`) plus `MIGRATION_RUNBOOK.md` and `ROLLBACK_RUNBOOK.md`.

## Phase 5 — Backend Cleanup, Security Patches & Express vs Fastify Evaluation (`c32dc45`)
- Documented technical evaluation of Express vs Fastify v5 in `docs/modernisation/TARGET_ARCHITECTURE.md` (retaining hardened Express `4.21.2`).
- Upgraded vulnerable dependencies (`mongodb@^7.10.1`, `axios@^1.23.0`, `vite@^6.4.6`, plus `pnpm-workspace.yaml` overrides for `parse5` & `es-toolkit`), eliminating all high/critical CVEs in `pnpm audit`.
- Fixed MongoDB 7 parallel transaction-start issue in `bills.repository.ts` (`getNextInvoiceNumber`) and `inventory.repository.ts` (`getNextSku`).
- Enforced shared Zod validation middleware on `apps/api/src/modules/profile/profile.routes.ts` and cleaned redundant type casts.

## Phase 6 — Dual-Backend Testing, Benchmarks & Final Documentation
- Fixed PG external ID consistency (`resolveExternalIdMap` in `apps/api/src/db/pg/compat.ts` hydrated across `workers.pg.ts`, `bills.pg.ts`, `inventory.pg.ts`, `dashboardAndAi.pg.ts`) discovered when executing `scripts/e2e_order_flow.mjs` live against PostgreSQL 17, enabling full 17-step E2E + chaos resilience verification on both MongoDB and PostgreSQL 17.
- Updated standalone E2E/tenancy/chaos scripts (`scripts/e2e_order_flow.mjs`, `scripts/test_tenancy_security.mjs`, `scripts/test_chaos_resilience.mjs`) to close Redis and PostgreSQL pools cleanly on exit.
- Captured full Phase 6 benchmarks (`p50`/`p95`/`p99`, RSS/heap, event-loop lag, Redis hit/miss ratio, WS latency, BullMQ duration) and finalized `PERFORMANCE_RESULTS.md`, `SECURITY_CHECKLIST.md`, `TESTING_REPORT.md`, `MASTER_IMPLEMENTATION_PLAN.md`, `API_COMPATIBILITY_MATRIX.md`, `CURRENT_ARCHITECTURE.md`, and `EXECUTION_STATE.md`.

# InsightLoop Modernisation Execution State

**Last Updated:** 2026-12-23  
**Branch:** `feat/modernisation-postgres` (branched from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  
**Current Phase:** Phase 3 Verified & Tested -> Starting Phase 4 (PostgreSQL 17)  

## Phase Status Summary
- **Phase 0 (Discovery & Baselines):** TESTED (`67` API suites / `406` tests passed, `89.3%` branch coverage, `5` Phase 0 docs committed at `5c5baff`)
- **Phase 1 (Infra, Auth, Query Opts & Transactions):** TESTED (`68` API suites / `413` tests passed, `88.9%` total branch coverage / `check_branch_coverage.mjs` PASS, committed at `4d86870`)
- **Phase 2 (Frontend TanStack Query & UI Modernisation):** TESTED (`29` Web suites / `136` tests passed, `typecheck`, `eslint`, `vite build`, committed at `8d10838`)
- **Phase 3 (Redis, BullMQ Workers & Cloudflare R2):** TESTED (`69` API suites / `423` tests passed, `88.5%` total branch coverage, `check_branch_coverage.mjs` PASS, `70/70` env parity, `0` silent-error/wiring/citation violations)
- **Phase 4 (PostgreSQL 17 Schema, ETL & Phased Cutover):** IN_PROGRESS
- **Phase 5 (Backend & API Cleanup / Fastify Evaluation):** NOT_STARTED
- **Phase 6 (Complete Testing, Re-Benchmarking & Documentation):** NOT_STARTED

## Completed Tasks
1. **Phase 0 Baseline (`5c5baff`)**: Verified local toolchain (`Node v24.19.0`, `pnpm 11.25.0`, `mongod v8.2.5`, `redis-server v8.8.0`), started temporary local `rs0` replica set on `127.0.0.1:27017`, recorded Phase 0 latency/coverage/E2E/tenancy/chaos baselines, and committed Phase 0 specs.
2. **Phase 1 Backend Infra, Auth, Query Opts & Transactions (`4d86870`)**: Configured MongoDB pool & parallel deduplicated `ensureIndexes()`, async `argon2id` + legacy PBKDF2 verify + gradual rehash + indexed exact lowercase email lookup, proactive client JWT expiry pre-checks, query/counter/N+1/dashboard optimizations + optional pagination headers, and `AsyncLocalStorage<ClientSession>` ACID multi-collection transaction propagation.
3. **Phase 2 Frontend State & UI Modernisation (`8d10838`)**: Added `@tanstack/react-query` v5 (`apps/web/src/lib/queryClient.tsx`) with `(userId, companyId)` cache isolation, consolidated `/dashboard` down from 6 requests to 1 `/dashboard/overview/` query + reference-counted WS hub (`apps/web/src/lib/wsHub.ts`), persistent `DashboardLayout`, `@fontsource/inter`, RHF+Zod validation, immutable `ApprovalsCenterPage` edits, `useDebouncedValue`/`TablePagination`, and valid Tailwind classes.
4. **Phase 3 Redis Caching, BullMQ Workers & Cloudflare R2**:
   - Hardened `apps/api/src/db/redis.ts` with retry backoff, `ensureRedisReady()`, BullMQ connection factory, cross-node WS pub/sub (`INSTANCE_ID` loop filtering), and graceful offline degradation.
   - Added tenant-isolated `CacheService` (`apps/api/src/services/cache.service.ts`) with single-flight stampede protection & cursor `SCAN` invalidation for `/dashboard/overview/` and `/dashboard/summary/` (cached median `1.81 ms`, `-62.5%` vs Phase 0).
   - Replaced in-process `billLineMutexMap` (`workers.service.ts`) with Redis Lua `withDistributedLock` (`apps/api/src/utils/distributedLock.ts`), and replaced leaky rate-limiter Maps (`apps/api/src/middleware/rateLimiter.ts`) with atomic Redis Lua sliding window counters + bounded `10,000`-entry fallback maps.
   - Implemented durable BullMQ queues (`apps/api/src/queues/queue.config.ts`) and standalone worker (`apps/api/src/worker.ts`) for WhatsApp media/messages (per-conversation distributed lock), AI Notebook async interpretation (`INTERPRETING` status + WS `'notebook.note_processed'`), contact SMTP email, and `dead_letter_jobs` persistence, updating `docker-compose.yml` & `apps/api/package.json`.
   - Implemented real Cloudflare R2 `@aws-sdk/client-s3` `S3StorageDriver` (`apps/api/src/modules/storage/storage.service.ts`) with SHA-256 verification, MIME/size validation, presigned URLs, GridFS dual-read compatibility, and non-destructive `scripts/migrate_gridfs_to_r2.mjs`.

## Next Immediate Actions
1. **Commit Phase 3** cleanly on `feat/modernisation-postgres`.
2. **Execute Phase 4 (PostgreSQL 17 Schema, ETL & Phased Cutover)**:
   - Provision local PostgreSQL 17 cluster, add `drizzle-orm`, `postgres`, `drizzle-kit`, and update `env.ts` / `.env.example` / `render-blueprint.yaml` with `DATABASE_URL` & phased cutover flags (`DB_BACKEND`).
   - Design complete relational schema in `apps/api/src/db/schema/` across all 23 collections + `migration_id_mappings` with UUID PKs, FKs, `NUMERIC(14,2)`, `TIMESTAMPTZ`, check constraints, composite indexes, and PostgreSQL RLS (`company_id`).
   - Implement `scripts/migration/` idempotent checkpointed ETL (extract, normalize, ObjectId->UUID map, batched load, reconciliation + double-entry ledger balance check).
   - Implement PostgreSQL repositories, `AsyncLocalStorage` transaction support, exact decimal arithmetic, double-entry invariant verification (`Total Debits = Total Credits`), shadow reads, and module-by-module cutover preserving MongoDB untouched for rollback.
3. **Execute Phase 5–6**: Express vs Fastify v5 evaluation & cleanup, full 20-workflow E2E/tenancy/financial verification, p50/p95/p99/CPU/memory/Redis benchmarks, and finalize all `docs/modernisation/` docs.

# InsightLoop Modernisation Execution State

**Last Updated:** 2026-12-23  
**Branch:** `feat/modernisation-postgres` (branched from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  
**Current Phase:** Phase 2 Verified & Tested -> Starting Phase 3  

## Phase Status Summary
- **Phase 0 (Discovery & Baselines):** TESTED (`67` API suites / `406` tests passed, `89.3%` branch coverage, `5` Phase 0 docs committed at `5c5baff`)
- **Phase 1 (Infra, Auth, Query Opts & Transactions):** TESTED (`68` API suites / `413` tests passed, `88.9%` total branch coverage / `check_branch_coverage.mjs` PASS, committed at `4d86870`)
- **Phase 2 (Frontend TanStack Query & UI Modernisation):** TESTED (`29` Web suites / `136` tests passed, `typecheck`, `eslint`, `vite build`, `check_wiring.mjs`, `check_silent_errors.mjs`, `check_citations.mjs` PASS)
- **Phase 3 (Redis, BullMQ Workers & Cloudflare R2):** IN_PROGRESS
- **Phase 4 (PostgreSQL 17 Schema, ETL & Phased Cutover):** NOT_STARTED
- **Phase 5 (Backend & API Cleanup / Fastify Evaluation):** NOT_STARTED
- **Phase 6 (Complete Testing, Re-Benchmarking & Documentation):** NOT_STARTED

## Completed Tasks
1. **Phase 0 Baseline (`5c5baff`)**: Verified local toolchain (`Node v24.19.0`, `pnpm 11.25.0`, `mongod v8.2.5`, `redis-server v8.8.0`), started temporary local `rs0` replica set on `127.0.0.1:27017`, recorded Phase 0 latency/coverage/E2E/tenancy/chaos baselines, and committed Phase 0 specs.
2. **Phase 1 Backend Infra, Auth, Query Opts & Transactions (`4d86870`)**: Configured MongoDB pool & parallel deduplicated `ensureIndexes()`, async `argon2id` + legacy PBKDF2 verify + gradual rehash + indexed exact lowercase email lookup, proactive client JWT expiry pre-checks, query/counter/N+1/dashboard optimizations + optional pagination headers, and `AsyncLocalStorage<ClientSession>` ACID multi-collection transaction propagation.
3. **Phase 2 Frontend State & UI Modernisation**:
   - Added `@tanstack/react-query` v5, `react-hook-form`, `@hookform/resolvers`, `@fontsource/inter`, `@insightloop/shared`, and `zod` in `apps/web`.
   - Centralized tenant/user-isolated `QueryClient` + `queryKeys` + `withQueryBoundary` in `apps/web/src/lib/queryClient.tsx` with automatic cache clearing & WS teardown on logout/company switch in `apps/web/src/lib/auth.ts`.
   - Consolidated `DashboardPage` from 6 parallel HTTP requests down to 1 `/dashboard/overview/` query with direct WS cache hydration (`useTenantWsEvent` / `apps/web/src/lib/wsHub.ts`) and documented standalone dashboard routes in `docs/migration/public-api-surface.md`.
   - Migrated `OrderDetailPage`, `WorkersPage`, `WhatsAppInboxPage`, `ApprovalsCenterPage`, `BillManager`, `InventoryItemsPage`, `SemiFinishedInventoryPage`, `WarehousesPage`, `AiNotebookPage`, `ProfilePage`, and `SettingsPage` to TanStack Query with targeted cache invalidation.
   - Kept `DashboardLayout` permanently mounted across nested routes by moving `<Suspense fallback={<PageSkeleton />}>` inside `DashboardLayout`, loaded local `@fontsource/inter` fonts in `main.tsx`, stabilized `GoogleSignInButton` callback refs, eliminated per-keystroke `structuredClone` calls in `ApprovalsCenterPage`, added `useDebouncedValue` / `useDeferredValue`, added `TablePagination`, added RHF+Zod validation to `LoginPage`/`SignupPage`, and fixed all invalid `-150` Tailwind utility classes.
   - Verified with 29 Web test files (136 tests, including `apps/web/test/phase2_modernisation.test.tsx`).

## Next Immediate Actions
1. **Commit Phase 2** on `feat/modernisation-postgres`.
2. **Execute Phase 3 (Redis, BullMQ, Cloudflare R2)**:
   - Harden `apps/api/src/db/redis.ts` with retry strategy, health readiness, and graceful fallback.
   - Add tenant-scoped Redis caching + single-flight stampede protection for dashboard overview & summaries + targeted cache invalidation on writes.
   - Replace leaky `rateLimiter.ts` Maps & `billLineMutexMap` with Redis-backed distributed rate limiting / locking + bounded fallbacks.
   - Introduce BullMQ (`bullmq` + a standalone worker entrypoint) for WhatsApp webhook message processing & media downloads, AI classification/extraction, AI Notebook background interpretation (+ WS notification), and contact email sending.
   - Implement production `@aws-sdk/client-s3` Cloudflare R2 `S3StorageDriver` with presigned URLs, MIME/size checks, SHA-256 verification, GridFS fallback compatibility, and non-destructive GridFS->R2 migration script.
3. **Execute Phase 4 (PostgreSQL 17 & Phased Cutover)** -> **Phase 5–6 (Cleanup, Benchmarks & Final Docs)**.

# InsightLoop Modernisation Execution State

**Last Updated:** 2026-12-22  
**Branch:** `feat/modernisation-postgres` (branched from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  
**Current Phase:** Phase 1 Verified & Tested -> Starting Phase 2  

## Phase Status Summary
- **Phase 0 (Discovery & Baselines):** TESTED (`67` API suites / `406` tests passed, `89.3%` branch coverage, `5` Phase 0 docs committed at `5c5baff`)
- **Phase 1 (Infra, Auth, Query Opts & Transactions):** TESTED (`68` API suites / `413` tests passed, `88.9%` total branch coverage / `check_branch_coverage.mjs` PASS, `@insightloop/shared` `2` files / `9` tests passed, `@insightloop/web` `28` files / `130` tests passed, `check_wiring.mjs` / `check_silent_errors.mjs` / `check_render_env_parity.mjs` / `check_citations.mjs` PASS)
- **Phase 2 (Frontend TanStack Query & UI Modernisation):** IN_PROGRESS
- **Phase 3 (Redis, BullMQ Workers & Cloudflare R2):** NOT_STARTED
- **Phase 4 (PostgreSQL 17 Schema, ETL & Phased Cutover):** NOT_STARTED
- **Phase 5 (Backend & API Cleanup / Fastify Evaluation):** NOT_STARTED
- **Phase 6 (Complete Testing, Re-Benchmarking & Documentation):** NOT_STARTED

## Completed Tasks
1. **Phase 0 Baseline**: Verified local toolchain (`Node v24.19.0`, `pnpm 11.25.0`, `mongod v8.2.5`, `redis-server v8.8.0`), started temporary local `rs0` replica set on `127.0.0.1:27017`, recorded Phase 0 latency/coverage/E2E/tenancy/chaos baselines, and committed `docs/modernisation/{MASTER_IMPLEMENTATION_PLAN,CURRENT_ARCHITECTURE,DATABASE_MAPPING,API_COMPATIBILITY_MATRIX,BASELINE_BENCHMARKS}.md` (`5c5baff`).
2. **Phase 1 Backend Infra, Auth, Query Opts & Transactions**:
   - Configured MongoDB connection pool (`MONGODB_MAX_POOL_SIZE=50`, `MONGODB_MIN_POOL_SIZE=5`, `MONGODB_SERVER_SELECTION_TIMEOUT_MS=5000`, `MONGODB_SOCKET_TIMEOUT_MS=30000`), pool/heartbeat error listeners, parallel deduplicated `ensureIndexes()`, and Node HTTP timeouts in [server.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/server.ts) and [mongo.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/mongo.ts).
   - Added async `argon2id` (`argon2@0.45.3`) password hashing/verification in [crypto.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/utils/crypto.ts) with backwards-compatible legacy PBKDF2 verify, transparent `REHASH_PASSWORDS_ON_LOGIN=true` upgrade, exact indexed lowercase email lookups in [auth.repository.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/modules/auth/auth.repository.ts), [normalize_user_emails.mjs](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/scripts/normalize_user_emails.mjs), and proactive client JWT expiry pre-checks in [api.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/web/src/lib/api.ts).
   - Eliminated `$regex` counter scans (`getNextInvoiceNumber`, `getNextSku`), `updateOne`+`findOne` pairs (`findOneAndUpdate`), inventory N+1 loops (`findBillsByIds`, batched warehouse items), and redundant dashboard aggregations; added backward-compatible `?page=&limit=` headers via [pagination.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/utils/pagination.ts).
   - Implemented `AsyncLocalStorage<ClientSession>` transaction propagation in [transaction.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/transaction.ts) & [mongo.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/mongo.ts) covering multi-collection writes in `auth`, `bills`, and `workers`, proven by integration tests in [phase1_modernisation.test.ts](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/test/phase1_modernisation.test.ts).
   - Created initial runbooks & benchmarks (`TARGET_ARCHITECTURE.md`, `MIGRATION_RUNBOOK.md`, `ROLLBACK_RUNBOOK.md`, `PERFORMANCE_RESULTS.md`).

## Next Immediate Actions
1. **Commit Phase 1** on `feat/modernisation-postgres`.
2. **Execute Phase 2 (Frontend Modernisation)**:
   - Install `@tanstack/react-query`, `react-hook-form`, `@hookform/resolvers`, `@fontsource/inter`.
   - Centralize tenant/user-isolated `QueryClient` + cache clearing on logout/switch + `withQueryBoundary` helper for standalone tests.
   - Fix root `<Suspense>` placement so `DashboardLayout` remains mounted across nested routes, stabilize `GoogleSignInButton`, add search debouncing, load local Inter font, and fix invalid Tailwind `-150` utilities.
   - Migrate priority views (`DashboardPage`, `OrderDetailPage`, `WorkersPage`, `WhatsAppInboxPage`, `ApprovalsCenterPage`, `BillManager`, inventory/profile/settings) to TanStack Query + targeted coalesced WebSocket invalidation + RHF/Zod form validation.
3. **Execute Phase 3 (Redis, BullMQ, Cloudflare R2)** -> **Phase 4 (PostgreSQL 17 & Phased Cutover)** -> **Phase 5–6 (Cleanup, Benchmarks & Final Docs)**.

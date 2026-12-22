# InsightLoop Modernisation Execution State

**Last Updated:** 2026-12-22  
**Branch:** `feat/modernisation-postgres` (branched from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  
**Current Phase:** Phase 0 Complete -> Phase 1 In Progress  

## Phase Status Summary
- **Phase 0 (Discovery & Baselines):** TESTED (67 API suites / 406 tests passed, 89.3% branch coverage, shared & web suites passed, 17-step E2E passed, tenancy & chaos passed, 5 Phase 0 docs committed)
- **Phase 1 (Infra, Auth, Query Opts & Transactions):** IN_PROGRESS
- **Phase 2 (Frontend TanStack Query & UI Modernisation):** NOT_STARTED
- **Phase 3 (Redis, BullMQ Workers & Cloudflare R2):** NOT_STARTED
- **Phase 4 (PostgreSQL 17 Schema, ETL & Phased Cutover):** NOT_STARTED
- **Phase 5 (Backend & API Cleanup / Fastify Evaluation):** NOT_STARTED
- **Phase 6 (Complete Testing, Re-Benchmarking & Documentation):** NOT_STARTED

## Completed Tasks
1. Verified local toolchain (`Node v24.19.0`, `pnpm 11.25.0`, `mongod v8.2.5`, `redis-server v8.8.0`).
2. Bootstrapped temporary local single-node Mongo replica set (`rs0` on `127.0.0.1:27017` in scratch dir) for non-destructive local verification.
3. Captured clean baseline local latency benchmarks (`measure_local_perf.mjs`), bundle sizes (`vite build`), shared/web unit tests, E2E order flow (17/17 steps), tenancy security sweep (12/12), chaos tests (5/5), and doc shape verification (9/9).
4. Created `docs/modernisation/` baseline specifications:
   - `docs/modernisation/MASTER_IMPLEMENTATION_PLAN.md`
   - `docs/modernisation/CURRENT_ARCHITECTURE.md`
   - `docs/modernisation/DATABASE_MAPPING.md`
   - `docs/modernisation/API_COMPATIBILITY_MATRIX.md`
   - `docs/modernisation/BASELINE_BENCHMARKS.md`

## Next Immediate Actions
1. Confirm live API coverage + branch coverage baseline completion (`task-321`) and validate `node scripts/check_citations.mjs`.
2. Commit Phase 0 documentation baseline cleanly on `feat/modernisation-postgres`.
3. Begin Phase 1:
   - Configure MongoDB connection pool/timeouts and deduplicate startup `ensureIndexes()`.
   - Install `argon2` and migrate password hashing/verification to non-blocking async Argon2id with backwards-compatible legacy PBKDF2 verification and `REHASH_PASSWORDS_ON_LOGIN` support.
   - Replace case-insensitive regex email queries with indexed exact lowercase lookups (`AuthRepository.findUserByEmail`).
   - Add frontend JWT expiry pre-check in `apps/web/src/lib/api.ts`.
   - Fix `db/transaction.ts` with `AsyncLocalStorage` session propagation into `db/mongo.ts`.
   - Optimize `getNextInvoiceNumber`, `getNextSku`, `findOneAndUpdate`, N+1 inventory queries, and dashboard summary aggregation.

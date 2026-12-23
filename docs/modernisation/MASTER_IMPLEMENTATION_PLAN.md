# InsightLoop Modernisation & Migration: Master Implementation Plan

**Status:** TESTED Locally (Phases 0–6 Implemented & Verified; Staging & Production Cutover Pending Human Approval)  
**Baseline Branch:** `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`  
**Modernisation Branch:** `feat/modernisation-postgres`  
**Target Stack:** React 19 + TanStack Query v5 | Node.js 22+ Express/Fastify Evaluation | Redis + BullMQ | Cloudflare R2 (`@aws-sdk/client-s3`) | PostgreSQL 17 + Drizzle ORM  

---

## 1. Current Architecture Summary

InsightLoop is a multi-tenant manufacturing ERP platform structured as a pnpm + Turborepo monorepo (`packages/shared`, `apps/api`, `apps/web`):
- **Frontend (`apps/web/`)**: React 19 SPA with React Router v7, Tailwind CSS v4 (`@tailwindcss/vite`), Axios (`apps/web/src/lib/api.ts`), native WebSocket client (`apps/web/src/lib/ws.ts`), Recharts, Lucide icons, and 21 routed UI views. Hosted via Vercel (`vercel.json`) / Nginx Docker (`apps/web/Dockerfile`).
- **Backend (`apps/api/`)**: TypeScript Express v4 HTTP API (105 registered route entries) + `ws` WebSocket gateway (`apps/api/src/ws/gateway.ts`), Zod request validation (`packages/shared/src/schemas/`), PDFKit invoice generation (`apps/api/src/modules/bills/pdf.service.ts`), Pino structured logging, and Prometheus `/metrics` endpoint. Hosted on Render (`render-blueprint.yaml`).
- **Database (`apps/api/src/db/mongo.ts`)**: MongoDB native driver (`mongodb` v6.x) accessing 23 domain/system collections plus GridFS binary bucket `app_media` (`app_media.files`, `app_media.chunks`).
- **Shared Core (`packages/shared/`)**: Authoritative banker's rounding & decimal arithmetic helpers (`packages/shared/src/math.ts`), E.164 phone normalization (`packages/shared/src/phone.ts`), domain constants (`packages/shared/src/constants.ts`), and Zod schemas.

See `docs/modernisation/CURRENT_ARCHITECTURE.md` for detailed component analysis.

---

## 2. Verified Bottlenecks in Existing Codebase

Every bottleneck below was verified directly in source files:

1. **Duplicate Index Initialization & Unconfigured Mongo Pool (`apps/api/src/server.ts`, `apps/api/src/db/mongo.ts`, `apps/api/src/config/startupInvariants.ts`)**:
   - `connectMongo()` calls `ensureIndexes(db)` (~38 sequential `createIndex` calls), then `assertStartupInvariants(db)` calls `ensureIndexes(db)` a second time on boot unless `skipIndexVerification` is set.
   - `new MongoClient(uri, { monitorCommands: true })` specifies no `maxPoolSize`, `minPoolSize`, `connectTimeoutMS`, `socketTimeoutMS`, or `serverSelectionTimeoutMS`.
2. **Synchronous Event-Loop-Blocking Password Hashing (`apps/api/src/utils/crypto.ts`, `apps/api/src/modules/auth/auth.service.ts`, `apps/api/src/modules/auth/auth.repository.ts`)**:
   - `hashPassword` and `verifyPassword` invoke `crypto.pbkdf2Sync(..., 600000, 32, 'sha256')` synchronously on the main Node event loop (measuring ~83–88ms median locally and ~1.59–1.68s on Render Free in `docs/migration/evidence/perf_live.txt`).
   - `REHASH_PASSWORDS_ON_LOGIN` exists in `apps/api/src/config/env.ts` and `.env.example`, yet is unused in `auth.service.ts`.
   - `AuthRepository.findUserByEmail()` performs a case-insensitive `$regex` query (`new RegExp('^' + sanitizedEmail + '$', 'i')`) rather than an exact lookup against an indexed lowercase `email` field.
3. **No-Op Transaction Session Propagation (`apps/api/src/db/transaction.ts`)**:
   - `withOptionalTransaction(fn)` starts a `ClientSession` and executes `session.withTransaction(() => fn())` without passing `session` to repositories or binding it via `AsyncLocalStorage`, so multi-collection mutations (`bills.service.ts`, `workers.service.ts`, `approvals/businessActionExecutor.service.ts`, `auth.service.ts`) do not actually enlist inside MongoDB transactions.
4. **Hot-Path Database Query & Counter Inefficiencies**:
   - `BillsRepository.getNextInvoiceNumber()` (`apps/api/src/modules/bills/bills.repository.ts`) and `InventoryRepository.getNextSku()` (`apps/api/src/modules/inventory/inventory.repository.ts`) execute a full sorted regex `.find(...).sort(...).limit(1)` query on every single invocation even when the `counters` document exists and `forceResync` is false.
   - `BillsRepository`, `WorkersRepository`, `InventoryRepository`, and `ProfileRepository` frequently perform `updateOne()` followed by a second `findOne()` roundtrip instead of `findOneAndUpdate(..., { returnDocument: 'after' })`.
   - `InventoryService.getLiveSemiFinished()` (`apps/api/src/modules/inventory/inventory.service.ts`) executes sequential N+1 `findBillById` queries per open assignment; `InventoryService.getWarehouseSummary()` executes sequential `findItems` per warehouse.
   - `DashboardService.getSummaryData()` (`apps/api/src/modules/dashboard/dashboard.service.ts`) runs overlapping bill & worker payment queries (including loading `bills` with `worker_assignment_ids` into memory twice), while `apps/web/src/features/dashboard/DashboardPage.tsx` calls 6 REST endpoints (`/summary/`, `/rev-exp/`, `/profit-trends/`, `/workers/`, `/top-workers/`, `/overview/`) in addition to receiving `/ws/dashboard/:companyId/` updates.
5. **Memory Leaks & Synchronous External I/O on Backend**:
   - `apps/api/src/middleware/rateLimiter.ts` stores rate-limit counters in three module-level `Map` instances (`ipStore`, `ipEmailStore`, `genericLimitStore`) with no expiry eviction/sweep, causing unbounded growth and zero coordination across multiple API instances.
   - `apps/api/src/modules/whatsapp/whatsapp.service.ts` awaits inbound media downloads inline during webhook handling and uses ephemeral in-memory `setImmediate` to schedule AI processing (lost on restart).
   - `apps/api/src/modules/storage/storage.service.ts` `S3StorageDriver` delegates directly to `GridFSStorageDriver` instead of writing/reading objects in S3/Cloudflare R2.
   - `apps/api/src/db/redis.ts` initializes an `ioredis` client that is only pinged in health checks and never used for caching, rate limiting, locks, WS pub/sub, or BullMQ queues.
6. **Frontend State, Rendering & Tailwind Bugs (`apps/web/src/`)**:
   - `apps/web/src/App.tsx` places `<Suspense fallback={<RouteFallback />}>` above lazy-loaded `DashboardLayout`, causing the shell/sidebar to unmount during layout/route chunk loads.
   - `apps/web/src/lib/api.ts` dispatches requests with expired access JWTs instead of checking token `exp` first, causing parallel 401 refresh races.
   - Manual `useEffect` + Axios fetching without caching/dedup across pages; `OrderDetailPage.tsx` sets full-page `loading=true` on mutations; `WorkersPage.tsx` unmounts tab panels discarding fetched data; `WhatsAppInboxPage.tsx` & `ApprovalsCenterPage.tsx` refetch full lists on every WS `"message"` event; `ApprovalsCenterPage.tsx` calls `structuredClone` on every keystroke; `GoogleSignInButton.tsx` re-initializes on parent re-render due to `[clientId, onSuccess]` dependency; 31 broken Tailwind `-150` border utility classes (invalid in default Tailwind palette); `Inter` font declared in CSS without loading font files.

---

## 3. Existing Functionality & CI Dependencies

All changes must preserve compatibility with existing enforcement scripts in `scripts/`:
- `scripts/check_wiring.mjs` (105 Express routes, SPA route matching, WebSocket paths, env var parity, route tests)
- `scripts/check_render_env_parity.mjs` (strict key equality between `.env.example` and `render-blueprint.yaml`)
- `scripts/check_silent_errors.mjs` (zero raw `console.*` in `apps/api/src`, explicit catch handling)
- `scripts/check_branch_coverage.mjs` (`>=90%` core financial services/repos, `>=85%` other services/repos/`ws/gateway.ts`, `>=95%` `.routes.ts`)
- `scripts/check_routed_page_tests.mjs` (every routed React page maintains loading/empty/error/success tests)
- `scripts/check_doc_shape.mjs` (9 core collections conform to `docs/migration/django-model-schema.json` during Mongo phases)
- `scripts/check_citations.mjs` & `scripts/check_no_python.mjs`

---

## 4. Database Collections & Relationships

23 MongoDB collections + GridFS `app_media.{files,chunks}` mapped cleanly into normalized PostgreSQL 17 tables (`company`, `users`, `warehouses`, `inventory_items`, `workers`, `bills`, `material_assignments`, `stock_movements`, `pay_records`, `financial_journal_entries`, `business_action_proposals`, `business_action_logs`, `business_action_executions`, `whatsapp_connections`, `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_webhook_events`, `whatsapp_processing_jobs`, `business_notes`, `contact_messages`, `media_assets`, `counters`, `id_mappings`).

See `docs/modernisation/DATABASE_MAPPING.md` for complete field-by-field mapping and foreign key relationships.

---

## 5. Financial Data Risks & Mitigation Controls

1. **Transaction Non-Atomicity Risk**: `withOptionalTransaction` currently executes statements outside the Mongo `ClientSession`; fixing session propagation via `AsyncLocalStorage` in Phase 1 protects bill creation/payment/conversion, worker wage completion, stock deduction/return, and double-entry journal writes.
2. **Double-Entry Imbalance Risk**: Every `financial_journal_entries` group MUST satisfy `SUM(debit) == SUM(credit)` using `packages/shared/src/math.ts` `roundPy()` (and `NUMERIC(14,2)` in PostgreSQL 17) rather than JavaScript binary floating-point addition.
3. **Invoice/SKU Sequencing Collisions**: Keep atomic `counters` updates safe under concurrency while removing redundant full-collection regex fallbacks on steady-state writes; back with transactional advisory/serializable or sequence-backed counters in PostgreSQL 17.
4. **Mixed Reference Types**: Legacy Mongo documents store `worker`/`user.company` as `ObjectId`, `worker_id`/`bill_id` as string hex or ObjectId, and dates inconsistently as `Date` or naive ISO strings; ETL in Phase 4 must normalize every reference via a persistent `id_mappings` table and verify 100% financial totals reconciliation.
5. **Cross-Tenant Data Leaks**: Never trust frontend-supplied `company_id` without JWT/membership verification; verify PostgreSQL RLS + `company_id` foreign keys with `scripts/test_tenancy_security.mjs` and automated integration suites.

---

## 6. Module-by-Module Migration Dependency Order (Phase 4)

Cutover strictly follows foreign-key dependencies from independent roots to financial/operational leaves:
1. **Batch 1 — Auth & Core Tenancy**: `company`, `users`, `contact_message`, `counters`
2. **Batch 2 — Reference Master Data**: `warehouses`, `inventory_items`, `workers`
3. **Batch 3 — Orders, Manufacturing & Stock**: `bills`, `material_assignments`, `stock_movements`
4. **Batch 4 — Payroll, Journal & Approvals**: `pay_records`, `financial_journal_entries`, `business_action_proposals`, `business_action_logs`, `business_action_executions`
5. **Batch 5 — Messaging, Notebook & Media**: `whatsapp_connections`, `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_webhook_events`, `whatsapp_processing_jobs`, `business_notes`, GridFS/R2 `media_assets`
6. **Batch 6 — Analytics & Reporting**: `dashboard` read models & CSV exports switched to PostgreSQL queries/views.

---

## 7. Files Likely to Change Across Phases

- **Phase 1 (Backend Infra, Auth, Queries, Tx)**: `apps/api/src/db/mongo.ts`, `apps/api/src/db/transaction.ts`, `apps/api/src/config/startupInvariants.ts`, `apps/api/src/config/env.ts`, `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/utils/crypto.ts`, `apps/api/src/modules/auth/*`, `apps/api/src/modules/bills/bills.repository.ts`, `apps/api/src/modules/bills/bills.service.ts`, `apps/api/src/modules/inventory/inventory.repository.ts`, `apps/api/src/modules/inventory/inventory.service.ts`, `apps/api/src/modules/workers/workers.repository.ts`, `apps/api/src/modules/workers/workers.service.ts`, `apps/api/src/modules/dashboard/dashboard.service.ts`, `apps/api/src/modules/dashboard/dashboard.repository.ts`, `apps/api/src/modules/profile/profile.repository.ts`, `apps/api/src/modules/health/health.service.ts`, `apps/web/src/lib/api.ts`, `render-blueprint.yaml`, `.env.example`, `pnpm-workspace.yaml`.
- **Phase 2 (Frontend Modernisation)**: `apps/web/package.json`, `apps/web/index.html`, `apps/web/src/index.css`, `apps/web/src/App.tsx`, `apps/web/src/main.tsx`, `apps/web/src/lib/*`, `apps/web/src/features/dashboard/*`, `apps/web/src/features/bills/*`, `apps/web/src/features/workers/*`, `apps/web/src/features/inventory/*`, `apps/web/src/features/whatsapp/*`, `apps/web/src/features/approvals/*`, `apps/web/src/features/notebook/*`, `apps/web/src/features/auth/GoogleSignInButton.tsx`, `apps/web/src/features/auth/LoginPage.tsx`, `apps/web/src/features/auth/SignupPage.tsx`, `apps/web/src/features/profile/ProfilePage.tsx`, `apps/web/src/features/settings/SettingsPage.tsx`.
- **Phase 3 (Redis, BullMQ, R2)**: `apps/api/src/db/redis.ts`, `apps/api/src/middleware/rateLimiter.ts`, `apps/api/src/modules/dashboard/dashboard.service.ts`, `apps/api/src/modules/workers/workers.service.ts`, `apps/api/src/modules/whatsapp/whatsapp.service.ts`, `apps/api/src/modules/notebook/notebook.service.ts`, `apps/api/src/modules/contact/contact.service.ts`, `apps/api/src/modules/storage/storage.service.ts`, `apps/api/src/ws/gateway.ts`, `apps/api/package.json`, `docker-compose.yml`.
- **Phase 4 (PostgreSQL + Drizzle + ETL)**: `apps/api/src/db/*` (Drizzle client, schema modules, Postgres repositories, shadow-read adapters), Drizzle Kit config under `apps/api/`, migration ETL under `scripts/`, `docker-compose.yml`, `.env.example`, `render-blueprint.yaml`.
- **Phase 5 & 6 (Cleanup, Fastify Eval, Full QA & Docs)**: Express vs Fastify ADR & optional router adapter, dead code removal, extended integration/tenancy/financial/E2E tests, benchmark comparison, full `docs/modernisation/*` suite.

---

## 8. Testing Strategy

- **Unit & Branch Coverage**: Maintain and exceed Vitest coverage gates in `scripts/check_branch_coverage.mjs` (`pnpm --filter @insightloop/api run test:coverage`).
- **Transaction & Financial Integrity**: Replica-set integration tests verifying multi-collection rollback on induced mid-transaction failure, `SUM(debits) == SUM(credits)` ledger reconciliation, and parallel shipment/batch concurrency.
- **Multi-Tenant Security**: `scripts/test_tenancy_security.mjs` + `apps/api/test/c4_programmatic_tenancy_sweep.test.ts` + PostgreSQL RLS cross-tenant query tests.
- **Workflow & E2E**: `scripts/e2e_order_flow.mjs` (17 steps), `apps/api/test/whatsapp_ai_notebook_e2e.test.ts`, plus Playwright/Vitest page tests for all 21 UI pages (`scripts/check_routed_page_tests.mjs`).
- **Parity & Schema Validation**: `scripts/check_doc_shape.mjs` (during Mongo compatibility window) + SQL reconciliation & shadow-read parity suite in Phase 4.

---

## 9. Rollback Strategy

1. **Git Rollback Point**: `main` remains untouched at `ab5d2347dc865efddf489199ce6b9e3860b78470`; all work proceeds in reviewable phase commits on `feat/modernisation-postgres`.
2. **Non-Destructive Additive Index & Schema Policy**: `scripts/apply_indexes_additive.mjs` never drops collections/indexes; Phase 4 creates PostgreSQL schemas separately without deleting or mutating production MongoDB documents or GridFS binaries.
3. **Module Cutover Feature Flags**: Per-module storage/DB router (`DB_DRIVER` / per-module repository routing flags) allows instant rollback of any single domain back to MongoDB prior to decommissioning MongoDB.
4. **Auth Password Hash Backwards Compatibility**: Legacy Django/Node `pbkdf2_sha256$...` hashes continue verifying seamlessly alongside new Argon2id hashes (`REHASH_PASSWORDS_ON_LOGIN` toggleable).

---

## 10. Tasks Requiring External Credentials, Infrastructure, or Human Approval

1. **Always-On Hosting Upgrade / Region Move (Mumbai `ap-south-1` / `bom`)**: Changing Render plan/region, provisioning managed PostgreSQL 17, or provisioning Upstash/managed Redis in production requires paid cloud configuration & human approval. Code & IaC blueprints will be prepared locally/staging-ready.
2. **Cloudflare R2 Credentials**: Real R2 upload/download integration tests against live Cloudflare require `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` (mocked/MinIO/S3-stub tested locally; R2 wiring ready for credentials).
3. **Production Database Backfill & Cutover**: Running `scripts/migration/` against live production Atlas & flipping production traffic requires explicit operator sign-off and maintenance-window scheduling.
4. **External Meta WhatsApp / OpenAI / Google OAuth / SMTP Production Actions**: Never triggered against real external customers/endpoints during automated testing.

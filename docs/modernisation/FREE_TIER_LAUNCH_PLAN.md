# InsightLoop: Free-Tier (₹0) Real-User Launch Plan & Codebase Audit

**Generated:** 2026-12-23  
**Git Branch:** `feat/modernisation-postgres` (head at audit: `113abc5`, branched from `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`)  
**Budget Constraint:** ₹0 strict free tier only (no paid add-ons, no trials, no billing-required resources)

---

## 1. Phase 0 Audit Findings

### 1.1 Existing Foundation Verified
- `@insightloop/shared` (`9/9` tests) and `@insightloop/web` (`29` files, `136/136` tests) pass immediately on inspection.
- PostgreSQL 17 Drizzle schema (`31` tables across `tenants.ts`, `operations.ts`, `financial.ts`, `comms.ts`), Drizzle migrations (`0000`–`0002` with `FORCE ROW LEVEL SECURITY` on 27 tenant/operational tables), dual-mode `createModuleRepoProxy` across `14` repositories, fixed-point paisa arithmetic (`decimal.ts`), and Mongo-to-PG ETL/reconciliation scripts already exist cleanly on `feat/modernisation-postgres`.

### 1.2 Remaining MongoDB Runtime Dependencies Identified
Even though `DB_BACKEND=postgres` was verified locally, MongoDB is still wired as the **default / mandatory boot dependency**:
1. **`apps/api/src/config/env.ts`:**
   - `DB_BACKEND` defaults to `'mongo'`.
   - `MONGODB_URI` and `MONGODB_DB_NAME` are required whenever `NODE_ENV=production`, while `DATABASE_URL` is optional.
   - `STORAGE_DRIVER` defaults to `'gridfs'`.
2. **`apps/api/src/server.ts` & `apps/api/src/worker.ts`:**
   - Boot sequence unconditionally executes `connectMongo()` and Mongo-only `assertStartupInvariants(db)`.
   - Starting the API in production with only PostgreSQL (`DATABASE_URL`) and no `MONGODB_URI` crashes immediately on startup.
3. **`apps/api/src/config/startupInvariants.ts`:**
   - Only verifies MongoDB ping, Mongo indexes, and `schema_migrations`. Does not perform PostgreSQL schema/migration/connection invariants when `DB_BACKEND=postgres`.
4. **`apps/api/src/modules/health/health.service.ts` & `health.repository.ts`:**
   - `checkMongo()` treats missing MongoDB as `'down'` instead of `'disabled'` when `DB_BACKEND=postgres` and `MONGODB_URI` is unconfigured, polluting `/health/detailed` and Prometheus metrics.
5. **`apps/api/src/modules/storage/storage.service.ts` & `storage.repository.ts`:**
   - `GridFSStorageDriver` relies exclusively on MongoDB GridFS, and `S3StorageDriver` falls back to GridFS when S3/R2 is unconfigured. A PostgreSQL-only deployment on Render Free Tier (which has ephemeral local disk) would fail file uploads/reads (`ProfileController` logos/stamps/signatures, bill/inventory assets) unless PostgreSQL storage (`storage_objects`) or external object storage is active.
6. **Direct Runtime `mongodb` Imports & Method Coverage:**
   - Services (`auth.service.ts`, `bills.service.ts`, `workers.service.ts`, `inventory.service.ts`, `ai.service.ts`, `dashboard.service.ts`), `ws/gateway.ts`, `db/pg/compat.ts`, `db/migration/idMap.ts`, and `db/transaction.ts` import `mongodb` (`ObjectId` helper/types). Any method missing on a `Pg*` repository would silently route to MongoDB via `createModuleRepoProxy` unless audited and guaranteed 100% implemented in PostgreSQL.

### 1.3 Hosting & Free-Tier Audit
- **Current Config:** `render-blueprint.yaml` specifies `plan: standard` (paid ~$25/mo), `DB_BACKEND: mongo`, `STORAGE_DRIVER: gridfs`, and assumes external MongoDB + Redis + S3/R2. Frontend `vercel.json` targets Vercel (Hobby free tier is ₹0 for non-commercial/personal/early evaluation; Cloudflare Pages is ₹0 unlimited bandwidth).
- **₹0 Reality:** Free hosting tiers impose cold sleep after inactivity (e.g., Render Free 15 min idle spin-down), strict PostgreSQL storage limits (~500 MB on Neon/Supabase), and limited/no free managed Redis unless using Upstash Free or graceful in-memory fallback (`QUEUE_ENABLED=false`, `REDIS_URL=""`).

### 1.4 Product UX, Settings & WhatsApp Audit Findings
1. **Settings Page (`apps/web/src/features/settings/SettingsPage.tsx`) & Backend (`profile.service.ts`):**
   - Displays misleading hardcoded developer stack info (`"Backend Stack": "Node Express (TypeScript) + MongoDB + WebSockets"` — inaccurate for PG, irrelevant to business users; `"Frontend Stack": "React 19 + TypeScript + Vite + Tailwind 4"` — developer telemetry).
   - Exposes toggles with **zero effect** on application behaviour: `realtime_dashboard_refresh`, `jwt_session_authentication` (cannot disable JWT), `ai_assistant_enabled` (not checked by `/ai`), `inventory_workspace_mode` (unused boolean), and `weekly_summary` email (no recurring weekly email digest cron exists).
   - Only `ai_order_intelligence_enabled` and `ai_notebook_enabled` are checked on the backend (`aiIntelligence.service.ts`, `notebook.service.ts`).
   - Prominent `"WhatsApp Business Cloud API -> Configure"` CTA leads directly to an unready external Meta setup flow.
2. **WhatsApp Integration Readiness:**
   - Meta Cloud API webhook verification, HMAC signatures, and inbox/settings UI exist in code (`WhatsAppInboxPage.tsx`, `WhatsAppSettingsPage.tsx`, `BillManager.tsx` WhatsApp share button, `OrderDetailPage.tsx` WhatsApp delivery modal, `BillBuilder.tsx` phone label), but real users without Meta WABA/App Review credentials experience provider failures or dead configuration dead-ends.
   - Must be clearly marked **"In Development" / "Coming Soon"** across navigation, settings, and bill-sharing surfaces, disabling outbound WhatsApp send/connect triggers while keeping unrelated ERP workflows (bills, PDFs, payments, inventory, workers) 100% operational.
3. **Real-User Readiness Gaps:**
   - `auth.service.ts` sets `subscription: 'Pro Plan (₹499/mo)'` and `LandingPage.tsx` advertises paid tiers (`₹499/mo`, `Enterprise`) despite the ₹0 free-tier launch objective.
   - Free-tier API cold-start wakeup (`30s–50s` sleep wake) needs clear frontend handling in API client/loading states so users don't think the app crashed on first load.

---

## 2. Feature -> PostgreSQL Table & Dependency Map

| Application Feature | Runtime DB Tables (PostgreSQL 17) | Redis Dependency | External Service Dependency |
| :--- | :--- | :--- | :--- |
| Auth, Login, Google OAuth, Signup | `users`, `companies`, `company_memberships` | Optional (falls back to bounded memory rate-limiter) | Optional Google Identity (`GOOGLE_CLIENT_ID`) |
| Profile, Company Identity, Bank & Assets | `users`, `companies`, `storage_objects` (new PG driver) | None | Optional S3/R2 (`STORAGE_DRIVER=s3`) |
| Kacha / Pakka Bills, Payments, Profit, Shipments | `bills`, `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments`, `company_sequences`, `inventory_items`, `stock_movements` | Optional dashboard cache invalidation | PDFKit runs in-process (zero external dep) |
| Inventory & Warehouses | `warehouses`, `inventory_items`, `stock_movements`, `company_sequences` | Optional dashboard cache invalidation | Optional uploaded images (`storage_objects`) |
| Workers, Assignments & Payroll | `workers`, `material_assignments`, `pay_records`, `inventory_items`, `stock_movements` | Optional distributed lock (falls back to in-process lock + PG TX) | None |
| Dashboard & Analytics / AI Chat | Aggregated SQL across `bills`, `pay_records`, `inventory_items`, `workers` | Optional 30s dashboard cache (graceful DB fallback) | Optional LLM key (`AI_PROVIDER=none` fallback works) |
| Financial Ledger & Approvals | `financial_journal_entries`, `financial_journal_lines`, `business_action_proposals`, `business_action_executions`, `business_action_logs` | None | None |
| AI Business Notebook | `business_notes`, `business_action_proposals` | Optional BullMQ (`QUEUE_ENABLED=false` runs synchronously) | Optional LLM (`AI_PROVIDER`) |
| WhatsApp Inbox / Integration *(In Development)* | `whatsapp_*` tables | Optional BullMQ | Meta Cloud API (marked In Development) |

---

## 3. Execution Plan (Phases 1–8)

1. **Phase 1 — PostgreSQL Primary Runtime:**
   - Verify 100% of proxy repository methods exist on every `Pg*` repository class (`0` silent Mongo fallbacks).
   - Add PG `storage_objects` Drizzle schema + SQL migration `0003` + `PgStorageDriver` (`STORAGE_DRIVER=postgres` default), eliminating runtime GridFS requirement.
   - Make `DB_BACKEND=postgres` default; connect to PG exclusively when `DB_BACKEND=postgres` (`MONGODB_URI` optional and disabled in runtime health/metrics unless `DB_BACKEND` is `mongo`/`dual_shadow`).
   - Add PostgreSQL startup invariants (`SELECT 1`, core tables & Drizzle migrations check) in `startupInvariants.ts`.
   - Remove unnecessary runtime `{ ObjectId } from 'mongodb'` dependencies from services/utils (replace ID generation/validation with pure Node `crypto` helpers cleanly in `idMap.ts`).
2. **Phase 2 — ₹0 Free-Tier Infrastructure Architecture:**
   - Evaluate free-tier hosting options (`Vercel Hobby` vs `Cloudflare Pages` for SPA, `Render Free` / `Koyeb Free` / `Fly` for API, `Neon Free` / `Supabase Free` PG17, `Upstash Redis Free` vs Redis-optional fallback, PostgreSQL BLOBs vs `Cloudflare R2`), and document trade-offs, sleep limits, DB caps, and fallback paths in `docs/FREE_TIER_ARCHITECTURE.md` and `render-blueprint.yaml`.
3. **Phase 3 — Environment & Secrets Management:**
   - Reorganize `.env.example`, `apps/web/.env.example`, `render-blueprint.yaml`, and `env.ts` cleanly with clear `postgres`-first defaults, local/test/staging/prod separation, `.gitignore` verification, secret exposure safeguards, and `docs/ENVIRONMENT_CONFIGURATION.md`.
4. **Phase 4 — Settings Page & Profile UX Audit:**
   - Clean up `SettingsPage.tsx` and `profile.service.ts` / `WorkspaceSettingsSchema`: remove hardcoded dev stack text and non-functional toggles (`realtime_dashboard_refresh`, `jwt_session_authentication`, `inventory_workspace_mode`, `weekly_summary`), keep/fix real working settings (Workspace Summary, real AI Notebook & Order Intelligence toggles + functional UI preferences or workspace defaults that truly work, plus direct link to Profile & Billing Assets, Notification status), add clear role notice, loading/error/empty states, and document in `docs/SETTINGS_PAGE_AUDIT.md`.
5. **Phase 5 — Mark WhatsApp Features In Development:**
   - Add unified `"In Development"` / `"Coming Soon"` badge + clear non-alarming explanation banner across Sidebar (`WhatsApp Inbox`), `WhatsAppInboxPage`, `WhatsAppSettingsPage`, `SettingsPage`, `BillManager`, `OrderDetailPage`, and `BillBuilder`.
   - Disable unsupported WhatsApp send/connect controls on frontend and guard/handle backend send endpoints cleanly (`503 FEATURE_IN_DEVELOPMENT` or explicit graceful message when WhatsApp is flagged as in development) without breaking Bill PDFs, Order details, or ETL/tests. Document in `docs/WHATSAPP_FEATURE_STATUS.md`.
6. **Phase 6 — Real-User Readiness Audit & Fixes:**
   - Audit every page and flow for placeholder copy (`₹499/mo`, `v2.4 Production Ready`), unhandled errors, slow free-tier cold-start feedback, mobile layout usability, form validation, confirmations, empty states, and tenant isolation; fix issues directly and document in `docs/REAL_USER_READINESS_REPORT.md`.
7. **Phase 7 & 8 — Full Verification & Handover Docs:**
   - Run full build, lint, unit, integration, contract, E2E, tenant isolation, PostgreSQL migration + reconciliation tests on PostgreSQL as primary runtime; produce all required handover docs honestly distinguishing verified vs unprovisioned external steps.

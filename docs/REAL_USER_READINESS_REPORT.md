# InsightLoop: Real-User Readiness Audit Report

**Date:** 2026-12-23  
**Environment Evaluated:** Local Production API Build (`DB_BACKEND=postgres`, PostgreSQL 17.12, zero MongoDB, zero Redis) + React 19 Production Bundle (`apps/web`)  
**Target Architecture:** Free Tier (₹0 budget)

---

## 1. Workflow Readiness Scorecard

| Area / Workflow | Status | Verified Checks & Findings Fixed |
| :--- | :--- | :--- |
| **Registration, Login & Google OAuth** | **Verified Ready (Local)** *(Google OAuth live key needed on deploy)* | Zod validation (`LoginSchema`, `SignupSchema`), async Argon2id password hashing, indexed lowercase email lookup, strict token expiry check + single-flight refresh mutex (`apps/web/src/lib/api.ts`), zero raw credentials in browser bundles. |
| **Session Expiry, Logout & Tenant Switching** | **Verified Ready** | `clearSession()` and `setSession()` fire `registerSessionChangeListener(clearTenantQueryCache)` so switching accounts/companies immediately wipes all cached TanStack Query data (`apps/web/src/lib/queryClient.tsx`). |
| **Role-Based Permissions (RBAC)** | **Fixed & Verified** | `requireRole(['owner', 'admin'])` now protects `PUT /api/v1/profile/settings/`, `/whatsapp/connect|disconnect`, approvals approve/edit/reject, and ledger journal reversal; `ProfileService.updateProfile` guards company identity edits; `SettingsPage` renders read-only for `member` role. |
| **Multi-Tenant Isolation** | **Verified Ready** | Enforced twice: application `TenantScope` queries + PostgreSQL `FORCE ROW LEVEL SECURITY` (`28` tables including `storage_objects`). Cross-tenant probes blocked cleanly (`403`/`404` HTTP + `42501`/`0 rows` SQL). |
| **Dashboard Analytics** | **Verified Ready** | Consolidated single-request `/dashboard/overview` with empty-state guidance, numeric formatting (`₹`, `en-IN`), WebSocket live invalidation, and clean error states. |
| **Inventory & Warehouses** | **Verified Ready** | Raw, WIP (`semi-finished-live`), Finished stock, and Warehouses; conditional atomic stock deductions (`CHECK (quantity >= 0)` SQL constraint + HTTP `400` on over-allocation); debounced search + pagination. |
| **Bills, Order-First Fulfilment & PDF** | **Verified Ready** | Kacha & Pakka GST invoices, kacha-to-pakka conversion, partial/full customer receipts, PDFKit download working 100% in-process (zero external renderer needed), transportation & misc costs, shipments, profit preview/confirmation, double-entry ledger accuracy. |
| **Workers, Production Batches & Payroll** | **Verified Ready** | Material assignments, batch recording, raw material extra issue, assignment cancellation stock refund, completion with unused raw return & automatic wage `PayRecord`, partial salary payouts & mark-paid. |
| **Settings & Company Profile Uploads** | **Fixed & Verified** | Removed dead/misleading toggles & hardcoded MongoDB stack info; added client-side 5 MB image check & in-flight submit disable on `ProfilePage`; durable PG `storage_objects` BYTEA persistence across API restarts. |
| **File & Image Storage** | **Verified Ready (Within 0.5 GB PG Cap)** | `PgStorageDriver` stores uploads cleanly in PostgreSQL and serves `/media/*`; 5 MB upload limit protects Neon Free 500 MB quota cleanly; zero ephemeral Render local-disk dependency. |
| **Free-Tier Cold-Start Resilience** | **Fixed & Verified Locally** | Increased Axios timeout (`api.ts`, `refreshAxios`) from unbounded to `65_000 ms` to absorb Render Free + Neon Free cold-start wakeups cleanly; Redis & worker queues degrade gracefully cleanly without crashing when `REDIS_URL=""`. |
| **AI Assistant & AI Business Notebook** | **Verified (Heuristic/Mock Ready; Live LLM Optional)** | Works out of the box with deterministic fallback (`AI_PROVIDER=none`) cleanly; `ai_assistant_enabled` & `ai_notebook_enabled` workspace settings now control both end-to-end; `ChatPage` error frames styled cleanly. |
| **WhatsApp Integration** | **Marked In Development (Disabled Safely)** | All live send/connect buttons disabled UI-side + guarded `503 WHATSAPP_IN_DEVELOPMENT` server-side so users never see confusing internal `localhost:2785` OpenWA errors. |

---

## 2. Explicit Status Classification

### Completed & Verified Locally
- PostgreSQL 17 primary & sole runtime database (`DB_BACKEND=postgres`, `MONGODB_URI` omitted).
- All 32 tables & Drizzle migrations (`0000`–`0003`) including `FORCE ROW LEVEL SECURITY` and `storage_objects`.
- All 14 PG repository parity implementations (`0` missing methods) & 22-collection Mongo->PG ETL + reconciliation.
- Full test suite (`72` API test files / `437` tests, `29` Web test files / `140` tests, `2` Shared test files / `9` tests), `66/66` contract suite, `17`-step live PG E2E flow, `5/5` chaos resilience, `12/12` multi-tenancy probes, zero high/critical security vulnerabilities, zero lint/build/wiring/silent-error violations.

### Implemented But Not Yet Externally Tested
- Deploying `apps/api` to live Render Free Tier & `apps/web` to Cloudflare Pages / Vercel Hobby.
- Running `drizzle:migrate` against an external Neon / Supabase Free PostgreSQL instance.
- Live Google OAuth round-trip against Google production redirect origins on the deployed HTTPS domain.

### Requires Credentials or Manual Setup
- Provisioning external free-tier Neon PostgreSQL database (`DATABASE_URL`), Google Cloud OAuth Client ID (`GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID`), Render Web Service (`JWT_SECRET`, `METRICS_TOKEN`, `CORS_ORIGIN`), and Cloudflare Pages / Vercel SPA env vars.
- Running `scripts/migration/migrate.ts` & `reconcile.ts` if an existing production MongoDB dataset needs importing prior to PG launch.

### Blocked by Free-Tier Limitations
- **Cold sleep wakeups (~30–55s)** after 15 minutes of inactivity on Render Free API + ~1–2s compute wake on Neon Free PG.
- **0.5 GB total PostgreSQL storage** on Neon/Supabase Free (shared across rows and `storage_objects` uploaded images).
- **No dedicated always-on background worker container** (`QUEUE_ENABLED=false`, single-process inline execution).
- **No multi-instance horizontal scaling** while Redis is omitted (single Render Free web instance is in sync).

### Not Ready for Real Users
- **WhatsApp Business Cloud API messaging & inbox replies** (Meta WABA onboarding, App Review, webhook domain verification pending — visibly flagged **"In Development"** and disabled).
- **Recurring Email Digests / Team Comments** (removed from Settings UI).
- **Paid Plan Billing / Subscription Upgrades** (app runs strictly as a ₹0 free launch; no payment gateway exists).

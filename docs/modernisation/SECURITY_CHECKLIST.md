# InsightLoop: Security & Multi-Tenant Isolation Checklist

**Status:** TESTED Locally (All Automated Security, Tenancy, Chaos & Dependency Vulnerability Gates Passed; Cloud Secrets & TLS Managed Externally in Render/Vercel/Cloudflare)

---

## 1. Authentication, Credentials & Session Controls

| Control | Implementation & File Reference | Verification Status |
| :--- | :--- | :--- |
| Async Memory-Hard Password Hashing | Argon2id (`crypto.ts`) replacing synchronous PBKDF2, with backwards-compatible legacy PBKDF2 verification + gradual rehash on login (`REHASH_PASSWORDS_ON_LOGIN` in `auth.service.ts`) | **TESTED** (`crypto` & auth unit/integration suites) |
| Email Normalization & Exact Index | Lowercase trimmed emails (`auth.service.ts`, `auth.repository.ts`, `tenants.pg.ts`), migration script `scripts/normalize_user_emails.mjs` | **TESTED** (signup/login case-insensitivity & unique violation checks) |
| JWT Verification & Expiry Guard | Access/refresh token separation (`jwt.ts`), proactive frontend `exp` check + mutex refresh queue (`apps/web/src/lib/api.ts`) | **TESTED** (`c5_auth_matrix.test.ts`, `auth_mutex.test.ts`) |
| Google OAuth Verification | Audience (`GOOGLE_CLIENT_ID`), `email_verified`, and HTTPS `tokeninfo` timeout (`10s` AbortController) verified (`auth.service.ts`) | **TESTED** (`google_login_security.test.ts`, PG OAuth test) |
| Protected Diagnostics & Metrics | `/metrics`, `/api/v1/health/metrics`, `/health/detailed`, `/api/v1/health/detailed` gated by `requireMetricsAuth` (`apps/api/src/middleware/metricsAuth.ts`) | **TESTED** (`root_and_metrics_auth.test.ts`) |

---

## 2. Multi-Tenant Data Isolation & Role-Based Access Control (RBAC)

| Control | Implementation & File Reference | Verification Status |
| :--- | :--- | :--- |
| Express Tenant Context Enforcement | `requireAuth` derives `req.companyId` and `req.user` strictly from signed JWT claims (`apps/api/src/middleware/auth.ts`); frontend query keys isolate per `(userId, companyId)` (`apps/web/src/lib/queryClient.tsx`) | **TESTED** (`c4_programmatic_tenancy_sweep.test.ts`, `tenancy_sweep.test.ts`) |
| PostgreSQL 17 Row-Level Security | `0001_enable_rls.sql` enables `FORCE ROW LEVEL SECURITY` on `27` tenant/nullable-tenant tables gated by `app.current_company_id` via `withTenantPgSession` (`apps/api/src/db/postgres.ts`); app role `insightloop_app` created with `NOBYPASSRLS` | **TESTED** (`phase4_postgres_migration.test.ts`: unscoped `SELECT` returns `0`, cross-tenant write raises SQL `42501`) |
| Least-Privilege Test Guardrail | `apps/api/src/config/env.ts` aborts test boot if local `MONGODB_URI` or `DATABASE_URL` lacks `_test` suffix (`CRITICAL SAFETY VIOLATION`) | **TESTED** (`phase4_postgres_modules.test.ts`) |
| RBAC Role Enforcement | `requireRole` middleware gates WhatsApp connect/disconnect and approval approve/reject (`approvals.routes.ts`, `whatsapp.routes.ts`) | **TESTED** (`whatsapp_ai_notebook_e2e.test.ts`, `phase4_postgres_modules.test.ts`) |
| WebSocket Channel Isolation | `/ws/dashboard/:companyId/` and `/ws/whatsapp/:companyId/` reject cross-company tokens with close code `4001` (`apps/api/src/ws/gateway.ts`) | **TESTED** (`websocket.test.ts`, `b8_ws_contract.test.ts`) |

---

## 3. Input Validation, Storage, Webhooks, Financial Safety & Dependencies

| Control | Implementation & File Reference | Verification Status |
| :--- | :--- | :--- |
| Webhook Signature & Idempotency | Raw body capture in `apps/api/src/app.ts` + `crypto.timingSafeEqual` HMAC-SHA256 verification (`whatsapp.service.ts`) + idempotent event table + unknown-number quarantine | **TESTED** (`whatsapp_foundation.test.ts`, PG M1–M7 tests) |
| Encrypted Integration Secrets | AES-256-GCM authenticated encryption (`tokenCrypto.ts`) for Meta access tokens (`whatsapp_connections`) | **TESTED** (`whatsapp_foundation.test.ts`) |
| Private Media Access Control | `/media/whatsapp-media/*` blocked publicly (`403`), authenticated company download only (`GET /api/v1/whatsapp/media/:messageId`), `Cache-Control: private, no-store` | **TESTED** (`whatsapp_ai_notebook_e2e.test.ts`, PG M1–M7 tests) |
| Distributed Rate Limiting | Atomic Redis Lua sliding window rate limiters (`rateLimiter.ts`) with bounded (`10,000`-entry) local fallback maps | **TESTED** (`auth_rate_limiting.test.ts`) |
| Shared Zod Validation & SQL Constraints | `@insightloop/shared` Zod schemas + `validate.ts` (`auth`, `profile`, `whatsapp`, `approvals`, `notebook`, `ledger`) + SQL `CHECK (quantity >= 0)` & `CHECK (total_debit = total_credit)` | **TESTED** (`phase4_postgres_migration.test.ts`, `test_chaos_resilience.mjs`) |
| Dependency Vulnerability Hygiene | `mongodb@^7.10.1`, `axios@^1.23.0`, `vite@^6.4.6`, `parse5@>=8.1.1`, `es-toolkit@>=1.54.0` overrides in `pnpm-workspace.yaml` | **TESTED** (`node scripts/check_dependencies_and_dead_code.mjs`: `0` high/critical CVEs) |
| Static & Secret Discipline | No `.env` committed; `.env.example` & `render-blueprint.yaml` maintain exact `74`-key parity (`scripts/check_render_env_parity.mjs`); `0` silent catch/console violations (`scripts/check_silent_errors.mjs`) | **TESTED** |

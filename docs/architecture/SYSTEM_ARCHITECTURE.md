# Shiv Shambhu Jute ERP (InsightLoop): System Architecture & Technology Stack

**Document ID:** `docs/architecture/SYSTEM_ARCHITECTURE.md`  
**Last Updated:** 2026-12-26  
**Status:** Production Architecture (Single-Company Private System)

---

## 1. System Overview

InsightLoop has been transformed from a multi-tenant public SaaS platform into a **private, single-company internal ERP, accounting, manufacturing, inventory, workforce, and WhatsApp operations system exclusively for Shiv Shambhu Jute**.

Key architectural changes from the legacy multi-tenant design:
- **Single-Company Workspace**: Automatically resolves the primary Shiv Shambhu Jute workspace (`companies.is_primary = true` / `system_settings.primary_company_id`). Public self-registration (`/auth/signup` -> HTTP 403 `PUBLIC_SIGNUP_DISABLED`), multi-organization onboarding, subscription plans, and tenant switchers are removed.
- **Owner-Controlled Authentication**: Secured first-run `/setup` bootstrap (`BOOTSTRAP_SETUP_TOKEN` optional guard, permanently locked post-initialization), email/username login, Argon2id + legacy PBKDF2-SHA256 verification, forced temporary-password rotation (`must_change_password`), failed-login lockout, rotating refresh tokens with reuse detection, `logout-all`, immediate deactivation enforcement, and optional TOTP 2FA.
- **Centralized Granular RBAC**: 23 modules x 6 actions (`view`, `create`, `edit`, `delete`, `approve`, `export`) evaluated against live database authorization state on every HTTP request and WebSocket event (`union` default, Owner-configurable `intersection`).
- **Append-Only Audit Trail & Approval Governance**: PostgreSQL-trigger- and privilege-protected `audit_logs` plus configurable `approval_rules` enforced identically across REST APIs, AI Notebook, and WhatsApp Admin Assistant.
- **Defense-in-Depth PostgreSQL 17 RLS Retained**: Underlying `company_id` foreign keys and PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`) remain intact across all domain tables to preserve historical integrity and defense in depth.

---

## 2. Monorepo Structure

```
insightloop/
├── apps/
│   ├── api/                 # Node.js Express REST & WebSocket API
│   │   ├── drizzle/         # Versioned SQL migrations & rollback scripts (0005_*)
│   │   └── src/
│   │       ├── config/      # Zod env validation & startup invariants
│   │       ├── db/          # PostgreSQL 17 (Drizzle + postgres.js), Redis, legacy Mongo adapter
│   │       ├── middleware/  # Live-DB requireAuth, requirePermission, requireRole, rateLimiter, errorHandler
│   │       ├── modules/     # Domain modules:
│   │       │                # auth, users, roles, rbac, audit, approvals, bills,
│   │       │                # inventory, workers, ledger, dashboard, ai, ai-intelligence,
│   │       │                # notebook, whatsapp, profile, storage, health, contact
│   │       ├── utils/       # JWT (sid + tv), Argon2id/PBKDF2, TOTP, Pino logger
│   │       └── ws/          # Authenticated RBAC-aware WebSocket gateway
│   └── web/                 # React 19 + Vite 6 + Tailwind CSS v4 SPA
│       └── src/
│           ├── components/  # ProtectedRoute (syncs /auth/me & must_change_password), PermissionGuard
│           └── features/    # Private login, setup, 2FA, staff directory, roles matrix, audit viewer, ERP modules
├── packages/
│   └── shared/              # Shared RBAC matrix (rbac.ts), Zod schemas (schemas/rbac.ts), fixed-point math engine
├── scripts/
│   ├── migration/           # single_company_transform.ts idempotent data converter
│   ├── test_tenancy_security.mjs # Single-company RBAC, privilege isolation & deactivation sweep
│   └── check_*.mjs          # Routed page test & Render env parity gates (72/72 vars)
└── docs/                    # Architecture, database, RBAC/security, deployment, owner guide & test reports
```

---

## 3. Technology Stack Matrix

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Monorepo / Build** | Turborepo + pnpm workspaces | Topological builds, typechecks, and linting |
| **Backend Runtime** | Node.js + Express + TypeScript | REST API (`/api/v1/*`) and WebSocket gateway |
| **Primary Database** | PostgreSQL 17 + Drizzle ORM + `postgres` driver | ACID double-entry ledger, RLS isolation, audit triggers, optimistic `version` concurrency |
| **Cache / Queues** | Redis (optional) + BullMQ | Dashboard caching & background WhatsApp/AI jobs with safe inline fallback |
| **Frontend** | React 19 + Vite 6 + React Query + Tailwind CSS v4 | Permission-aware private operations UI |
| **Validation / Math** | Zod + integer paisa decimal engine (`@insightloop/shared`) | Strict runtime schema validation & zero-float currency arithmetic |
| **Media Storage** | PostgreSQL `storage_objects` / S3-compatible R2 | Logos, stamps, signatures, generated PDFs, WhatsApp media |
| **Testing** | Vitest + Supertest + Testing Library | Unit, RBAC/escalation, PostgreSQL RLS/ETL, frontend, and security sweep tests |

---

## 4. Real-Time WebSocket & Redaction Channels

- `/ws/dashboard/:companyId/?token=...`: Requires `dashboard.view` (or Owner). Live authorization is re-checked via `RbacService.resolveEffectiveAuthContext` before emitting updates; users without financial permissions receive redacted revenue/profit fields via `sanitizeDashboardOverview`.
- `/ws/whatsapp/:companyId/?token=...`: Requires `whatsapp.view` or `approvals.view` (or Owner).
- `/ws/ai-assistant/?token=...`: Buffers early socket frames safely across async token resolution, validates live deactivation and `ai_notebook.view` / `reports.view` / `dashboard.view` permissions before every command, and runs commands under the user's `EffectiveAuthContext`.

---

## 5. Related Documentation

- Target transformation & dependency matrix: [`docs/architecture/single-company-transformation.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/architecture/single-company-transformation.md)
- RBAC & Authentication specification: [`docs/security/RBAC_AND_AUTH.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/security/RBAC_AND_AUTH.md)
- Database schema & migrations: [`docs/database/DATABASE_ARCHITECTURE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/DATABASE_ARCHITECTURE.md)

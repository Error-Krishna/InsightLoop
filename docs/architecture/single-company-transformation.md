# InsightLoop to Shiv Shambhu Jute: Single-Company Transformation Architecture Assessment

**Document ID:** `docs/architecture/single-company-transformation.md`  
**Phase:** Phase 0 — Repository Investigation & Target Architecture Assessment  
**Status:** Approved Baseline for Implementation  
**Date:** 2026-12-26

---

## 1. Executive Summary

InsightLoop is currently a multi-tenant SaaS ERP, inventory, billing, manufacturing, double-entry accounting, AI notebook, and WhatsApp Business Cloud platform built as a TypeScript monorepo (`apps/api`, `apps/web`, `packages/shared`).

This document completes **Phase 0** of transforming InsightLoop into **Shiv Shambhu Jute's Private Business Management System** — a private, single-company internal ERP where:
- Exactly one company (**Shiv Shambhu Jute**) operates in one unified workspace.
- Public self-registration, multi-organization onboarding, subscription tiers, and tenant switching are eliminated.
- User provisioning is strictly Owner/Admin-controlled with username/email login, session revocation, lockout, password-change-on-first-login, secure recovery, and optional 2FA.
- Access control is enforced by a centralized, database-backed, granular RBAC system (default roles + customizable permissions + custom roles) evaluated live on every request rather than trusting stale JWT claims.
- All sensitive operations, user/role changes, and auth events are recorded in an immutable, append-only audit trail, and sensitive business mutations pass through unified approval rules.
- All existing working business modules (Kacha/Pakka bills, GST, PDFs, inventory, warehouses, workers, production batches, double-entry ledger, AI Notebook, Approvals Center, Meta WhatsApp Cloud API, WebSockets, Storage) are preserved intact.

---

## 2. Existing System Architecture

### 2.1 Monorepo Topology
- **`packages/shared`**: Shared Zod validation schemas, domain constants (`BILL_TYPES`, `ORDER_STATUSES`, `USER_ROLES`, `WHATSAPP_ADMIN_ROLES`, `ACTION_CODES`), exact decimal banker-rounding math engine (`math.ts` using `decimal.js` parity), and phone normalization (`phone.ts`).
- **`apps/api`**: Express 4 REST API + `ws` WebSocket gateway + optional BullMQ background worker (`src/worker.ts`).
  - Supports `DB_BACKEND=postgres` (primary production runtime on PostgreSQL 17 with Drizzle ORM), `dual_shadow`, and `mongo` (used by legacy Vitest tests via `MongoMemoryReplSet`).
  - Uses `createModuleRepoProxy` (`src/db/pg/router.ts`) to dynamically dispatch repository calls between `*.repository.ts` (Mongo) and `src/db/pg/*.pg.ts` (PostgreSQL 17).
- **`apps/web`**: React 19 + Vite 6 SPA using React Router v7, TanStack Query v5, Axios with single-flight JWT refresh mutex (`src/lib/api.ts`), and reference-counted WebSocket hub (`src/lib/wsHub.ts`).

### 2.2 Existing Authentication Flow
1. **Login (`POST /api/v1/auth/login`)**: Accepts `{ email, password }`. Looks up `users` by lowercased email (under `withSystemBypassRls` in PG). Verifies password via `verifyPasswordAsync` (supports Argon2id and legacy Django `pbkdf2_sha256$`; optionally rehashes on login). Resolves `company_id` from `user.company` / `companies.legacyCompanyId`. Mints stateless HS256 `access` (1h) and `refresh` (7d) JWTs (`TokenPayload` includes `user_id`, `email`, `company_id`, `name`, `role`, `jti`).
2. **Public Signup (`POST /api/v1/auth/signup`)**: Accepts `{ name, email, password, company_name }`. Creates a brand-new `companies` row (`crypto.randomUUID()`), creates a `users` row with `subscription: 'Pro Plan (₹499/mo)'` and `role: 'owner'`, and inserts a `company_memberships` row.
3. **Google OAuth (`POST /api/v1/auth/google`)**: Verifies Google ID token via `GOOGLE_TOKENINFO_URL`. If email is unknown, **auto-creates a new `companies` row (`${name}'s Company`) and a new `users` row** — an open public SaaS onboarding vector.
4. **Refresh (`POST /api/v1/auth/refresh`)**: Verifies refresh JWT signature/expiry, confirms user still exists (`findUserById`), and mints a new access token without rotating or revoking refresh tokens.
5. **Middleware (`requireAuth`)**: Parses `Authorization: Bearer <token>`, verifies JWT signature/expiry locally without checking DB user active status, session revocation, or live role changes. Sets `req.user` and `req.companyId`.

### 2.3 Existing User & Role Model
- `users` table has `role` (`'owner'` default), `subscription` (`'free'` default), `company_id`, `legacy_company_id`, `username` (unused for login), `password_hash`, `last_login`. There is **no** `is_active`, `must_change_password`, `failed_login_attempts`, `locked_until`, `token_version`, `totp_secret`, or multi-role assignment.
- `company_memberships` links `(company_id, user_id, role, is_default)` but is only written on user creation and never read for authorization or role resolution.
- `requireRole(allowedRoles)` (`src/middleware/requireRole.ts`) checks `req.user.role ?? 'owner'` directly from the JWT payload! Only 4 route groups use `requireRole(['owner', 'admin'])`:
  - `PUT /api/v1/profile/settings` (plus inline check in `ProfileService.updateProfile` for company fields)
  - `PATCH /api/v1/business-actions/:id`, `POST /:id/approve`, `POST /:id/reject`
  - `POST /api/v1/ledger/groups/:groupId/reverse`
  - Selected WhatsApp admin config routes (`embedded-signup`, `connect`, `disconnect`, `profile`, `templates`, `automations`, `admin-users`)
- **Separate WhatsApp permission model**: `whatsapp_admin_users` stores phone-number-keyed admins with `role` (`owner|admin|accountant|sales|operations|staff`) and a 11-boolean `permissions` JSONB column (`can_view_sales`, `can_record_payments`, etc.) checked only by `WhatsAppAdminAssistantService`.

### 2.4 Existing Database Relationships (PostgreSQL 17 / Drizzle)
37 tables across 4 schema files:
- `tenants.ts`: `companies`, `users`, `company_memberships`, `company_sequences`
- `operations.ts`: `warehouses`, `inventory_items`, `bills`, `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments`, `workers`, `material_assignments`, `stock_movements`
- `financial.ts`: `pay_records`, `financial_journal_entries`, `financial_journal_lines`, `business_action_proposals`, `business_action_executions`, `business_action_logs`
- `comms.ts`: `business_notes`, `whatsapp_connections`, `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_webhook_events`, `whatsapp_processing_jobs`, `whatsapp_templates`, `whatsapp_automation_rules`, `whatsapp_admin_users`, `whatsapp_outbox_jobs`, `whatsapp_assistant_logs`, `contact_messages`, `dead_letter_jobs`, `media_assets`, `storage_objects`, `migration_id_mappings`

All operational, financial, and WhatsApp tables reference `companies.id` via `company_id` (`ON DELETE restrict`) and enforce PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`) via `app.current_company_id` and `app.bypass_rls`.

---

## 3. Tenant Dependency Inventory

A repository-wide search found ~4,940 occurrences across 161 files of tenant-related constructs (`company_id`, `companyId`, `company_memberships`, `current_company_id`, `withTenantPgSession`, `withSystemBypassRls`, `TenantScope`).

| Construct / Pattern | Locations | Classification | Disposition in Target System |
| :--- | :--- | :--- | :--- |
| `companies` table & `company_id` FK on all operational/financial/WhatsApp tables | `schema/*.ts`, `0000_initial_schema.sql` | **Essential business relationship** & **Security-related** | **Preserve**. Keeps referential integrity, historical company association, invoice numbering, and PostgreSQL RLS defense-in-depth without destructive table rewrites. |
| `company_sequences` (`invoice_<companyId>_<year>`) | `bills.pg.ts`, `bills.repository.ts`, `inventory.pg.ts` | **Essential business relationship** | **Preserve**. Guarantees monotonic, collision-free `INV-YYYY-NNNN` and `SKU-NNNN` generation. |
| `withTenantPgSession` / `withSystemBypassRls` / RLS policies | `postgres.ts`, `0001_enable_rls.sql`, `0004_whatsapp_production_suite.sql`, `*.pg.ts` | **Security-related** | **Preserve & Extend**. Single company still binds `app.current_company_id` to Shiv Shambhu Jute's company UUID for defense-in-depth. New RBAC/audit/auth tables receive RLS or strict system-guarded access. |
| `TenantScope` (`src/types/tenant.ts`) | All services & repositories | **Essential architectural contract** | **Preserve**. Keep `TenantScope` resolved automatically from the authenticated session / single active Shiv Shambhu Jute company context so zero working business logic breaks. |
| `POST /api/v1/auth/signup`, `SignupPage.tsx`, `SignupSchema` | `auth.routes.ts`, `auth.service.ts`, `App.tsx`, `LandingPage.tsx` | **Purely SaaS-related** | **Remove/Disable**. Public registration & company creation must be disabled (`403`/`404` or removed) and replaced by Owner-controlled `/setup` + `/users` provisioning. |
| `POST /api/v1/auth/google` auto-creating new company/user | `auth.service.ts` | **Purely SaaS-related** (unauthenticated onboarding) | **Restrict/Disable**. In a private internal system, never auto-create companies or unknown users via Google OAuth; disable public Google self-signup (or restrict strictly to pre-provisioned active internal accounts if enabled, disabled by default). |
| `users.subscription`, Landing pricing cards ("Free ₹0 / Pro ₹499/mo / Enterprise") | `tenants.ts`, `auth.service.ts`, `LandingPage.tsx`, `LoginPage.tsx` | **Purely SaaS-related** | **Remove from UI & new users**. Keep DB column nullable/harmless during additive migration so historical rows stay valid. |
| `company_memberships` | `tenants.ts`, `tenants.pg.ts` | **Authentication-related** (legacy multi-org link) | **Preserve table additively, replace authorization source** with `roles`, `permissions`, `role_permissions`, and `user_roles`. |
| `ws/gateway.ts` (`/ws/dashboard/:companyId/`, `/ws/whatsapp/:companyId/`, `/ws/ai-assistant/`) | `apps/api/src/ws/gateway.ts`, `apps/web/src/lib/wsHub.ts` | **Security-related** & **Background/Realtime** | **Preserve + Enforce Live RBAC & Deactivation**. Verify active user, session validity, and module permissions (`dashboard.view`, `whatsapp.view`, `ai_notebook.view`) on connect and before AI command execution; do not leak financial widgets to restricted users. |
| `CacheService` (`il:c:${companyId}:...`) & `StorageService` (`buildCompanyStoragePath`) | `cache.service.ts`, `storage.service.ts` | **Background jobs / External integrations** | **Preserve**. Storage keys and Redis namespaces remain company-scoped so existing `/media/...` URLs and logo/stamp/signature/WhatsApp media paths never break. |
| BullMQ workers (`whatsapp-media`, `whatsapp-message`, `whatsapp-outbox`, `ai-notebook`) | `queues/queue.config.ts` | **Background jobs / External integrations** | **Preserve**. Jobs continue passing Shiv Shambhu Jute's `companyId`. |
| `WhatsAppRepository.findActiveConnectionByPhoneNumberId` | `whatsapp.repository.ts`, `whatsapp.service.ts` | **External integrations** (Meta webhook routing) | **Preserve**. Incoming Meta webhooks still resolve the Shiv Shambhu Jute `company_id` via `phone_number_id` (or fall back to single active company only when matching configured number). |
| `test_tenancy_security.mjs`, `b10_signup.test.ts`, `signup.test.tsx`, `landing.test.tsx` | `scripts/`, `apps/api/test/`, `apps/web/test/` | **Test & verification infrastructure** | **Update/Replace** to validate single-company isolation, RBAC enforcement, disabled public signup, and Shiv Shambhu Jute private portal behavior. |

---

## 4. Existing Permissions & Authorization Gaps

1. **Unprotected Routes**: `billsRouter`, `inventoryRouter`, `workersRouter`, `dashboardRouter` (including CSV `/export/:type`), `aiRouter`, `businessNotesRouter`, and `ledgerRouter` (`GET /entries`, `GET /reconcile`), as well as `GET /business-actions` and `GET /whatsapp/*` only require `requireAuth` — any authenticated user (even a factory worker) can view profits, financial ledgers, export all data, or delete bills!
2. **Stale JWT Role Trust**: `requireRole` reads `req.user.role` from the JWT token, which remains valid up to `JWT_ACCESS_EXPIRES_IN` (1h) or `JWT_REFRESH_EXPIRES_IN` (7d) even after demotion or deactivation.
3. **No User Lifecycle Controls**: No `is_active` flag, no session/token store for revocation ("logout", "logout all devices", "immediate invalidation on deactivation"), no failed-login counter or account lockout, no password-change-on-first-login enforcement, and no password recovery flow.
4. **No Granular Permissions or Multi-Role Support**: Only coarse `owner | admin | staff` strings exist; no module/action matrix (`view`, `create`, `edit`, `delete`, `approve`, `export`), no custom roles, and no protection against privilege escalation or deleting/demoting the last active Owner.
5. **Fragmented Audit Trail**: Only `business_action_logs` (tied to `business_action_proposals`) and `whatsapp_assistant_logs` exist. Direct CRUD on bills, inventory, workers, ledger, users, roles, settings, and failed/successful login events have **no** centralized audit log.
6. **Approval Bypass Risk**: Direct REST calls (e.g., `POST /bills/:id/record-payment`, `PUT /bills/:id`, `POST /ledger/groups/:groupId/reverse`, `POST /bills/:id/convert`) execute directly without consulting approval threshold rules, whereas AI Notebook / WhatsApp routes go through `ApprovalsService`.
7. **Concurrency / Stale Overwrite Risk**: `bills`, `inventory_items`, `workers`, `warehouses`, and `companies` do not enforce optimistic concurrency version checks (`version` / `updated_at` / `If-Match`) on updates (`business_action_proposals` already has `version` CAS).
8. **Hard Deletes on Financial/Operational Records**: `BillsService.deleteBill`, `WorkersService.deleteWorker`, and `InventoryService.deleteItem` perform physical `DELETE` operations in some paths (though `deleteWorker` guards against assignments/payments), rather than archiving records with historical activity.
9. **Siloed `whatsapp_admin_users`**: WhatsApp admin access checks a separate table by phone number without linking to central RBAC roles/permissions (except `owner` fallback via `company.phone`).

---

## 5. Dependency & Impact Matrix

| Module / Layer | Change Type | Scope & Reason | Risk Level |
| :--- | :--- | :--- | :--- |
| **Database Schema & Drizzle Migrations** | Additive DDL + Data Migration | Add `system_settings`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions`, `login_history`, `password_reset_tokens`, `audit_logs`, `approval_rules`; extend `users` (`is_active`, `must_change_password`, `failed_login_attempts`, `locked_until`, `token_version`, `totp_secret`, `two_factor_enabled`, `deleted_at`) & `companies` (`timezone`, `currency`, `financial_year_start_month`, `invoice_prefix`, `setup_completed`) & operational tables (`version`, `archived_at`, `archived_by`). | **High** (data integrity & rollback critical) |
| **Auth Module (`modules/auth`)** | Major Enhancement | Remove public `/signup` and public Google auto-provisioning; add `/setup/status` & `/setup/bootstrap`; support email/username login; add refresh token rotation + `user_sessions` revocation (`logout`, `logout-all`); failed-attempt lockout; password recovery; 2FA (TOTP) verify/setup; `must_change_password` enforcement; login history. | **High** |
| **Users & Roles Module (`modules/users`, `modules/roles`)** | New Module | Staff CRUD, role assignment (multi-role), deactivation/reactivation, session revocation, login history view, role CRUD with permission matrix, last-Owner & privilege-escalation guards. | **Medium** |
| **RBAC Middleware & Service (`middleware/authorize.ts`, `modules/rbac`)** | New Core Layer | Live DB evaluation (cached briefly in-request / invalidated immediately on change) of `user.is_active`, `session`, and union of assigned roles' permissions. Enforced on every API router and WebSocket channel. | **High** |
| **Audit Module (`modules/audit`)** | New Core Layer | Append-only `audit_logs` table (DB trigger/permission guard preventing UPDATE/DELETE via app), service helper + request correlation IDs, secret redaction, Owner & Accountant read-only API + UI. | **Medium** |
| **Approvals & Business Actions (`modules/approvals`)** | Enhancement | Add configurable `approval_rules` (action type, threshold amount, required permission, approver roles). Enforce rules across direct API, AI Notebook, and WhatsApp Assistant so no path bypasses approvals. | **Medium** |
| **Operational Modules (`bills`, `inventory`, `workers`, `ledger`, `dashboard`, `profile`, `ai`, `notebook`)** | Targeted Hardening | Apply `requirePermission(...)` on all endpoints; record audit events on mutations; filter Dashboard/AI/Exports by permissions; enforce optimistic concurrency (`version`) & archival/soft-delete for records with history; use company timezone consistently. | **Medium** |
| **WhatsApp Module (`modules/whatsapp`)** | Targeted Integration | Link `whatsapp_admin_users` optionally to `user_id` / central RBAC role while preserving phone-number authentication and Meta webhook/inbox/coexistence behavior; enforce `whatsapp` RBAC permissions on web routes. | **Low–Medium** |
| **Frontend (`apps/web`)** | Major Transformation | Remove public `/signup` and SaaS pricing/trial landing; convert `/` to private Shiv Shambhu Jute portal/redirect; add `/setup`, `/forgot-password`, `/reset-password`, `/change-password`, `/users`, `/roles`, `/audit-logs`, `/settings/approvals`; permission-driven sidebar, route guards, and action buttons. | **Medium** |
| **Tests & Scripts (`apps/api/test`, `apps/web/test`, `scripts/`)** | Update + New Suites | Update `testHelper.ts` & SaaS-assuming tests (`auth.test.ts`, `b10_signup.test.ts`, `signup.test.tsx`, `landing.test.tsx`, `test_tenancy_security.mjs`); add comprehensive tests for bootstrap, login/lockout/rotation/revocation, RBAC matrix, escalation, audit immutability, approvals, concurrency, archival, and migration rollback. | **Medium** |

---

## 6. Migration Risks & Mitigations

1. **Multiple Company Rows or Orphaned Users in Existing Data**:
   - *Risk*: Historical SaaS/test databases may contain >1 row in `companies`. Blindly picking the first row could bind to the wrong company.
   - *Mitigation*: Explicit migration script (`scripts/migration/single_company_transform.ts`) inspects `companies`, matches `"Shiv Shambhu Jute"` (case-insensitive) or configured `PRIMARY_COMPANY_ID`, documents all other companies in a non-destructive disposition log (`single_company_migration_log`), never deletes historical business records, and keeps `company_id` foreign keys intact.
2. **Legacy Vitest Suite Uses `MongoMemoryReplSet`**:
   - *Risk*: Existing 75 API test files boot with `DB_BACKEND=mongo` when `DATABASE_URL` is unset, while `phase4_postgres_modules.test.ts` runs against `insightloop_test` in PostgreSQL 17.
   - *Mitigation*: Keep `createModuleRepoProxy` working cleanly for both Postgres (`*.pg.ts`) and Mongo (`*.repository.ts`) implementations for new RBAC/Auth/Audit repositories so both test suites remain 100% functional without mocks.
3. **Locking Out Existing Users During Rollout**:
   - *Risk*: Existing owner accounts might lack `user_roles` rows after schema migration.
   - *Mitigation*: Migration backfills default system roles (`owner`, `admin`, `accountant`, `worker`) with full permission sets and maps every existing `users.role` / `company_memberships.role` into `user_roles` idempotently. Legacy `pbkdf2_sha256$` password hashes remain valid and upgrade transparently to Argon2id on login.
4. **PostgreSQL Row-Level Security (RLS) Continuity**:
   - *Risk*: Removing `withTenantPgSession` could weaken DB-level isolation.
   - *Mitigation*: Preserve `withTenantPgSession(companyUuid, ...)` and all existing `FORCE ROW LEVEL SECURITY` policies, and enable RLS on all new company-scoped tables (`roles`, `user_roles`, `audit_logs`, `approval_rules`, `user_sessions`, `login_history`).

---

## 7. Target Architecture Design

### 7.1 Single-Company Context Resolution
- A single active company row (Shiv Shambhu Jute) is marked/tracked via `system_settings` (`primary_company_id`) and `companies.is_primary = true`.
- `SingleCompanyService.getPrimaryCompany()` resolves and caches the single company context (invalidated on profile update).
- Authenticated requests resolve `req.companyId` from the live user's `company_id` (always Shiv Shambhu Jute) verified against the DB user & session on every request.
- Public `/auth/signup` is removed/disabled (`403 Forbidden` / route removed); `POST /auth/google` no longer creates new companies or unknown users.

### 7.2 First-Run Setup & Owner Bootstrap
- `GET /api/v1/auth/setup/status` returns `{ initialized: boolean, company_name?: string }` (safe, reveals no user emails or secrets).
- System is considered initialized if `system_settings.setup_completed = true` OR any active `owner` user already exists in the DB.
- `POST /api/v1/auth/setup/bootstrap` is **only** permitted when uninitialized (guarded by an atomic DB transaction + advisory/serializable check + optional `BOOTSTRAP_SETUP_TOKEN` env guard when configured). It atomically:
  1. Creates or updates the primary **Shiv Shambhu Jute** `companies` record (name, timezone defaulting to `Asia/Kolkata`, currency defaulting to `INR`, GST/bank/address, `is_primary = true`).
  2. Seeds default RBAC roles (`Owner`, `Admin`, `Accountant`, `Worker`) and full granular permissions.
  3. Creates the initial active **Owner** user (Argon2id password hash, `must_change_password = false`) and assigns the `Owner` role.
  4. Marks `system_settings.setup_completed = true`, permanently locking the bootstrap endpoint (subsequent calls return `403 Forbidden`).

### 7.3 Centralized Authentication & Session Security
- **Identifiers**: Login accepts `identifier` (email or username) or `email` (backward-compatible payload) + `password` (+ optional `totp_code` when 2FA is enabled).
- **Brute-Force & Lockout**: Track `failed_login_attempts` and `locked_until` on `users` (e.g. 5 failed attempts -> 15-minute lockout, configurable via env), complementing IP+identifier rate limiting.
- **Sessions & Refresh Rotation**: `user_sessions` table stores active sessions (`id`, `user_id`, `refresh_token_hash`, `user_agent`, `ip_address`, `expires_at`, `revoked_at`, `last_used_at`).
  - Access JWT carries `sid` (session ID) and `tv` (user's `token_version`).
  - Every authenticated request checks live DB (via fast cached/indexed lookup invalidated on revocation/role change) that `user.is_active === true`, `user.token_version === payload.tv`, and `session.revoked_at === null`.
  - Refresh rotates the refresh token (revoking/replacing old hash; detecting token reuse revokes the session family).
  - `POST /api/v1/auth/logout` revokes the current session; `POST /api/v1/auth/logout-all` increments `user.token_version` and revokes all user sessions.
- **Password Policy & Recovery**: Minimum 8 characters with complexity validation; `must_change_password` blocks access to business endpoints until `/auth/change-password` completes; secure time-limited one-time recovery tokens (`password_reset_tokens`, SHA-256 hashed at rest, delivered via SMTP when configured or securely generated by Owner/Admin reset).
- **Optional 2FA**: Owner-configurable policy (`require_2fa_for_owners` / optional per-user TOTP RFC 6238 using Node `crypto` with encrypted secret + recovery codes).

### 7.4 Centralized Granular RBAC
- **23 Modules**: `dashboard`, `orders`, `customers`, `inventory`, `warehouses`, `production`, `workers`, `payroll`, `bills`, `invoices`, `payments`, `financial_ledger`, `reports`, `exports`, `whatsapp`, `ai_notebook`, `business_actions`, `approvals`, `users`, `roles`, `company_profile`, `settings`, `audit_logs`.
- **6 Actions**: `view`, `create`, `edit`, `delete`, `approve`, `export` (encoded as `<module>.<action>` e.g. `bills.create`, `financial_ledger.approve`, `audit_logs.view`).
- **Default Roles** (all customizable via UI/API, with system invariants):
  - **Owner** (`is_system = true`, `slug = 'owner'`): All permissions across all 23 modules. Cannot lose `users.*`, `roles.*`, `audit_logs.view`, `settings.*`. At least one active Owner must always exist; cannot self-demote or deactivate without another active Owner.
  - **Admin** (`slug = 'admin'`): Broad operational access across orders, customers, inventory, warehouses, production, workers, bills, invoices, approvals, WhatsApp, AI notebook, and staff management below Owner level. Cannot modify Owner-level security settings, cannot assign Owner role, cannot edit Owner accounts.
  - **Accountant** (`slug = 'accountant'`): Full view/create/edit/export on bills, invoices, payments, payroll, financial_ledger, reports, exports, customers, and view-only on `audit_logs` and `dashboard`/`orders`. No user/role administration.
  - **Worker** (`slug = 'worker'`): View/update on assigned `production`, `workers` (own/assigned context), `inventory` (restricted non-financial stock view), `orders` (dispatch/status). No access to pricing/profit dashboards, payroll totals, financial ledger, exports, user/role admin, or audit logs.
- **Multiple Roles & Combination**: Users may hold multiple roles (`user_roles`). Effective permissions = **union** of permissions across all active assigned roles (or intersection if Owner explicitly sets `permission_combination_mode = 'intersection'` in company security settings; union is documented default).
- **Anti-Escalation Invariants**:
  1. Actor cannot grant any permission they do not hold themselves (unless Owner).
  2. Non-Owner cannot assign/revoke the `Owner` role or edit an `Owner` user.
  3. Actor cannot modify their own roles or permissions to escalate privileges.
  4. Role deletion warns when users are assigned (`?force=true` or explicit reassignment required; blocks deletion by default if assigned users exist without explicit reassignment/confirmation).

### 7.5 Append-Only Audit Trail
- `audit_logs` table captures `id`, `company_id`, `actor_user_id`, `actor_email`, `actor_name`, `action`, `module`, `entity_type`, `entity_id`, `previous_values` (JSONB), `new_values` (JSONB), `request_id`, `ip_address`, `metadata` (JSONB), `created_at`.
- Secret scrubbing middleware strips `password`, `passwordHash`, `access`, `refresh`, `totpSecret`, `encryptedAccessToken`, `token` before persistence.
- PostgreSQL `BEFORE UPDATE OR DELETE` trigger on `audit_logs` raises an exception so audit history is strictly immutable at the database layer as well as having zero update/delete API endpoints.
- Access restricted strictly to `audit_logs.view` (granted by default only to `Owner` and `Accountant`).

### 7.6 Unified Approvals & Data Integrity
- `approval_rules` table configures rules per `action_code` / `operation_type` (`LARGE_INVOICE`, `PAYMENT_REVERSAL`, `PRICE_CHANGE`, `FINANCIAL_ADJUSTMENT`, `DELETE_ARCHIVE`, etc.) with `threshold_amount`, `enabled`, `required_permission`, and `approver_role_slugs`.
- Direct API controllers for sensitive mutations (e.g., invoices above threshold, payment reversals, price reductions beyond threshold, ledger reversals when configured) check `ApprovalPolicyService.evaluate(...)` — if approval is required and the caller is not bypassing via an approved `BusinessActionProposal`, create a `PENDING_APPROVAL` proposal and return `202 Accepted` (`{ status: 'PENDING_APPROVAL', proposal_id }`).
- **Optimistic Concurrency**: Add `version` integer column on `bills`, `inventory_items`, `warehouses`, `workers`, `companies`. Updates verify `expected_version` when supplied (or `If-Match`) and atomically increment `version`, returning `409 Conflict` (`STALE_WRITE_CONFLICT`) on mismatch.
- **Archival Instead of Hard Delete**: Bills with payments/shipments/assignments/journals, workers with assignments/pay records, and inventory items with stock movements are archived (`archived_at`, `archived_by`, `is_active = false`) instead of physically deleted.

---

## 8. Decisions & Assumptions

1. **Company Name & Defaults**: The single company is **Shiv Shambhu Jute** with default timezone `Asia/Kolkata` and currency `INR` (`₹`).
2. **Legacy Multi-Tenant Artifacts Retained Safely**: The `company_id` column and PostgreSQL RLS policies remain in place rather than dropping `company_id` from 30+ tables, eliminating unnecessary foreign-key rewrites and preserving defense-in-depth and historical data associations.
3. **Authentication Identifiers**: Both email and username are supported for login; usernames are unique (case-insensitive) across the single company.
4. **Google OAuth**: Disabled on public login/signup by default (`AUTH_ALLOW_GOOGLE_LOGIN=false`). If enabled by deployment config, it only authenticates pre-existing active staff accounts matching the verified email and **never** auto-creates accounts or companies.
5. **WhatsApp Admin Users**: Existing `whatsapp_admin_users` phone-based authorization continues to work for WhatsApp webhook messages, and optionally links to `users.id` (`user_id` column) so web staff permissions and WhatsApp assistant permissions stay aligned without breaking phone-only factory leads.
6. **Backward Compatibility for Automated Tests**: Existing non-tenancy business logic tests (`bills`, `inventory`, `workers`, `ledger`, `whatsapp`, `ai`) are preserved; `testHelper.ts` will provision the single Shiv Shambhu Jute company with an Owner user by default so existing operational regression tests pass seamlessly alongside new RBAC, auth, audit, and migration test suites.

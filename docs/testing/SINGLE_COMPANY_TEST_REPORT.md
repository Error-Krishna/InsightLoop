# Shiv Shambhu Jute ERP: Single-Company Verification & Testing Report

**Document ID:** `docs/testing/SINGLE_COMPANY_TEST_REPORT.md`  
**Date:** 2026-12-26  
**Verification Scope:** Post-final-edit automated build, lint, typecheck, unit, PostgreSQL 17 integration, frontend SPA, and RBAC security sweep.

---

## 1. Summary of Executed Verification Runs

| Verification Check | Scope & Target | Result | Notes / Conditions |
| :--- | :--- | :--- | :--- |
| `pnpm build` | `@insightloop/shared`, `@insightloop/api`, `@insightloop/web` | **PASS** (3/3 packages) | Clean TypeScript & Vite production bundles |
| `pnpm typecheck` | Monorepo strict `tsc --noEmit` | **PASS** | Zero TypeScript errors |
| `pnpm lint` | ESLint across all workspace packages | **PASS** | Zero ESLint errors |
| `pnpm --filter @insightloop/shared test` | Shared RBAC matrix, schemas, fixed-point paisa math (100k+ vectors) | **PASS** (2/2 files, 9/9 tests) | Includes RBAC union/intersection & 100,036 rounding vectors |
| `pnpm --filter @insightloop/web test` | React SPA pages, auth guards, `/setup`, `/users`, `/roles`, `/audit-logs` | **PASS** (35/35 files, 169/169 tests) | Covers all 9 routed pages + new RBAC/admin screens |
| Standalone API Suites (`apps/api/test/*.test.ts`) | 53 suites covering auth, RBAC, audit, approvals, CAS, PG 17 ERP parity, WhatsApp, AI Notebook, WebSockets, snapshots & negative fixtures | **PASS** (53/53 files, 270/270 tests) | Ran against PostgreSQL 17 (`insightloop_test`) + `MongoMemoryReplSet`; 23 external-`mongod` legacy tests excluded (see §2) |
| `node scripts/test_tenancy_security.mjs` | Live Express + PG 17 single-company RBAC, escalation & deactivation sweep | **PASS** (19/19 checks) | Verifies `403` `/auth/signup`, setup lock, redactions, anti-escalation, `405` audit immutability, instant revocation |
| `node scripts/check_routed_page_tests.mjs` | Routed UI state coverage gate | **PASS** | 9 routed components + `ErrorBoundary` verified |
| `node scripts/check_render_env_parity.mjs` | `.env.example` vs `render-blueprint.yaml` | **PASS** (72/72 keys) | Complete production config parity |
| Drizzle `0005` Apply -> Rollback -> Re-apply | Local PostgreSQL 17 `insightloop_test` | **PASS** | Verified reversible migration `0005` and rollback script |

---

## 2. Explicit Scope Note on Excluded External-`mongod` Suites

All **53** self-contained API test files (requiring only PostgreSQL 17 `insightloop_test` and/or in-memory `MongoMemoryReplSet`) passed **270/270**.

The following **23** legacy API test files require an external `mongod` daemon listening on `mongodb://localhost:27017` (not started in this environment, where an earlier unguarded `vitest run` timed out/failed with `ECONNREFUSED 127.0.0.1:27017`):
`b11_bill_pdf_whatsapp.test.ts`, `b1_doc_shape.test.ts`, `b2_top_workers.test.ts`, `b3_timezone.test.ts`, `b4_timestamp.test.ts`, `b5_bills_stock.test.ts`, `b6_counter_drift.test.ts`, `bills_deep_branches.test.ts`, `bills_exhaustive_branches.test.ts`, `branch_coverage_c8_depth.test.ts`, `branch_coverage_closure.test.ts`, `branch_coverage_phase59.test.ts`, `branch_coverage_targets.test.ts`, `branch_coverage_workers_depth.test.ts`, `c2_branch_coverage.test.ts`, `c2_edge_branches.test.ts`, `domains_coverage.test.ts`, `e1_storage.test.ts`, `e2_observability.test.ts`, `order_first_workflow.test.ts`, `required_branch_density.test.ts`, `schema_parity.test.ts`, `startup_invariants.test.ts`.

To execute those 23 legacy suites as well, start `docker compose --profile legacy-migration up -d mongodb` and run `pnpm --filter @insightloop/api test`.

---

## 3. Single-Company Security, RBAC, Audit & Migration Coverage (`single_company_rbac_audit.test.ts`)

1. **Authentication Lifecycle**:
   - First-run bootstrap with optional `BOOTSTRAP_SETUP_TOKEN` validation, permanent post-setup lock (`403 SETUP_ALREADY_COMPLETED`), disabled public `/auth/signup` (`403 PUBLIC_SIGNUP_DISABLED`).
   - Email & username login (`identifier`), forced password change (`403 PASSWORD_CHANGE_REQUIRED` until `/auth/change-password`), configurable lockout threshold (`423`), Owner-assisted token recovery (`/reset-password`), `logout-all`, TOTP 2FA setup/enable/login/disable, and immediate access revocation upon deactivation (`401`).
2. **RBAC, Privilege Escalation & Data Redaction**:
   - Tested `Owner`, `Admin`, `Accountant`, `Worker`, and custom roles across `view`, `create`, `edit`, `delete`, `approve`, and `export`.
   - Verified Worker pricing redaction (`cost_price: null, pricing_restricted: true`) and dashboard financial redaction (`total_revenue: null, financial_restricted: true`).
   - Verified multi-role `union` default vs Owner-enabled `intersection`, Admin blocked from assigning Owner or unheld permissions, self-modification blocked, last active Owner protected, role deletion `409` warning & reassignment, and immediate permission revocation without re-login.
3. **Audit, Approvals, Concurrency & Migration**:
   - Verified `405` on `/api/v1/audit-logs` mutations, PostgreSQL trigger/grant blocking direct SQL `UPDATE`/`DELETE` on `audit_logs`, configurable `LARGE_INVOICE` approval enforced on direct `POST /api/v1/bills/pakka` (`202 PENDING_APPROVAL`) and executed on Owner approval, optimistic `version` `409 STALE_WRITE_CONFLICT`, payment-history bill delete guard (`400`), and idempotent `runSingleCompanyMigration` execution preserving Shiv Shambhu Jute bills, balanced journals, invoice sequences, and WhatsApp connection.

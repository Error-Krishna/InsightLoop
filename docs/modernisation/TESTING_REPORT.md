# InsightLoop: Testing & Verification Report

**Status:** TESTED Locally Across Full Monorepo (API Unit/Integration, Web RTL, Shared, Contract, Order-First E2E, Multi-Tenancy, Chaos, PostgreSQL 17 RLS/ETL & Static Audits; Live Cloud Staging/Production Deployment Not Executed)

---

## 1. Automated Unit & Integration Suites

| Workspace / Gate | Command Executed | Scope Covered | Result Status |
| :--- | :--- | :--- | :--- |
| `@insightloop/shared` | `pnpm --filter @insightloop/shared test` | `2` files, `9` tests (`math.test.ts` 100,036 rounding vectors, `whatsapp.test.ts`) | **TESTED (PASS)** |
| `@insightloop/web` | `pnpm --filter @insightloop/web test` | `29` files, `136` tests (all 21 routed React pages `[loading, empty, error, success]`, TanStack Query isolation, WS hub, auth mutex, RHF+Zod forms) | **TESTED (PASS)** |
| `@insightloop/api` | `pnpm --filter @insightloop/api run test:coverage` | `71` files, `431` tests across MongoDB rs0 + PostgreSQL 17 + Redis (`93.12%` lines / `86.98%` funcs / `81.71%` branches, `5496/6725` covered in final post-edit verification) | **TESTED (PASS)** |
| Branch Coverage Gate | `node scripts/check_branch_coverage.mjs` | Enforces per-file thresholds (`>=90%` core financial services/repos, `>=85%` other services/repos/`ws/gateway.ts`, `>=95%` routes, `>=50%` infra/PG repos) | **TESTED (PASS)** |

---

## 2. Standalone Verification Suites (Dual-Backend Parity)

| Suite | Command | MongoDB 8.2.5 + Redis Result | PostgreSQL 17.12 (`DB_BACKEND=postgres`) + Redis Result |
| :--- | :--- | :--- | :--- |
| Golden HTTP Contract Suite | `node scripts/run_contract_suite.mjs --assert` | **PASS (`66/66` passed, `0` failed, `0` skipped)** | Not run directly (seeds Mongo directly; full API parity covered by `phase4_postgres_migration.test.ts`, `phase4_postgres_modules.test.ts`, & E2E) |
| 17-Step Order-First E2E + Concurrency | `node scripts/e2e_order_flow.mjs` | **PASS (17 steps + 11 failure/race invariants, conservation of mass)** | **PASS (17 steps + 11 failure/race invariants, parallel batch & shipment locking, auto wage PayRecord)** |
| Multi-Tenancy Security Sweep | `node scripts/test_tenancy_security.mjs` | **PASS (`12/12` cross-tenant probes blocked 403/404)** | **PASS** via PostgreSQL `FORCE ROW LEVEL SECURITY` (`phase4_postgres_migration.test.ts`: unscoped `0`, cross-tenant write `42501`) + PG M1–M7 cross-tenant media/proposal probes |
| Chaos & Fault Injection Suite | `node scripts/test_chaos_resilience.mjs` | **PASS (`5/5` passed: malformed JSON, NoSQL injection, invalid IDs, oversized payload, health)** | **PASS (`5/5` passed cleanly against live `DB_BACKEND=postgres` server)** |
| CLI ETL & Reconciliation Scripts | `migrate.ts --dry-run`, `reconcile.ts`, plus `runMongoToPgBackfill` / `reconcileMongoVsPostgres` tests | DRY-RUN & empty-pair CLI verified (`exit 0`); full 22-collection backfill + anomaly capture + resumable checkpoint + exact paisa reconciliation verified in `phase4_postgres_*.test.ts` | Verified (`billsTotalMatch`, `billsPaidMatch`, `workerPayMatch`, `pgJournalBalanced`, 14/14 table count parity) |

---

## 3. Critical Business Workflows Verification Matrix

1. **Signup & Company Creation:** Verified on MongoDB (`4d86870`) and PostgreSQL 17 (`phase4_postgres_*.test.ts`, `e2e_order_flow.mjs`).
2. **Login, Case-Normalized Lookup, Refresh & Password Rehash:** Verified (`auth_rate_limiting.test.ts`, `phase4_postgres_modules.test.ts`).
3. **Google OAuth Security:** Verified on MongoDB (`google_login_security.test.ts`) and PostgreSQL 17 (`phase4_postgres_modules.test.ts`).
4. **Customer/Bill Creation (`kacha`/`pakka`), Update, Conversion & PDF Generation:** Verified (`bills_profit.test.ts`, `pdf_visual.test.ts`, `phase4_postgres_*.test.ts`).
5. **Bill Payment, Settlement & Cost Recording (`transportation`/`misc`):** Verified (`bills_profit.test.ts`, `phase4_postgres_*.test.ts`).
6. **Inventory Warehouses, Raw Stock & Conditional Atomic Deductions (`CHECK >= 0`):** Verified (`concurrency.test.ts`, `inventory.test.ts`, `phase4_postgres_migration.test.ts`).
7. **Material Assignment, Batches, Raw Issues, Cancellation Refund & Kill-Resume Completion:** Verified (`workers_complete.test.ts`, `e2e_order_flow.mjs` on Mongo & PG17).
8. **Payroll, Partial Payments & Mark-Paid:** Verified (`workers.test.ts`, `phase4_postgres_modules.test.ts`).
9. **Financial Journal Creation, Double-Entry `SUM(debit)=SUM(credit)` Constraint, Reversal & Reconciliation:** Verified (`whatsapp_ai_notebook_e2e.test.ts`, `phase4_postgres_*.test.ts` including SQL `23514` check violation).
10. **Shipments, Profit Preview/Confirmation/Reopen & Order Closing:** Verified (`e2e_order_flow.mjs` on Mongo & PG17).
11. **WhatsApp Connection, Webhook HMAC Verification, Idempotency & Unknown-ID Quarantine:** Verified (`whatsapp_foundation.test.ts`, `phase4_postgres_modules.test.ts`).
12. **WhatsApp Media Fetch, Auth-Gated Serving & R2 Dual-Read:** Verified (`phase3` R2 tests, `whatsapp_ai_notebook_e2e.test.ts`, `phase4_postgres_modules.test.ts`).
13. **AI Classification, Extraction & Proposal Approval/Rejection (`CAS` version lock + audit trail):** Verified (`whatsapp_ai_notebook_e2e.test.ts`, `phase4_postgres_modules.test.ts`).
14. **AI Notebook Creation, Async/Outage Recovery & Retry:** Verified (`phase3` BullMQ tests, `whatsapp_ai_notebook_e2e.test.ts`, `phase4_postgres_modules.test.ts`).
15. **Multi-Tenant Switching, Frontend Cache Isolation & Cross-Tenant SQL RLS:** Verified (`phase2_modernisation.test.tsx`, `phase4_postgres_migration.test.ts`).

---

## 4. Static Quality, Security & Wiring Audits

- `pnpm build` (TypeScript compilation + Vite production bundle): **PASS**
- `pnpm lint` (ESLint across all 5 packages, `0` errors / `0` warnings): **PASS**
- `node scripts/check_dependencies_and_dead_code.mjs`: **PASS** (`0` high/critical CVEs across 1,005 packages, `0` unused deps, `0` orphan files)
- `node scripts/check_silent_errors.mjs`: **PASS** (`0` violations)
- `node scripts/check_render_env_parity.mjs`: **PASS** (`74/74` keys match across `.env.example` & `render-blueprint.yaml`)
- `node scripts/check_wiring.mjs`: **PASS** (`105` Express routes, `83` SPA calls, `21` routed pages, `0` violations)
- `node scripts/check_citations.mjs`: **PASS**

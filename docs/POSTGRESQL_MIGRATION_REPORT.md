# InsightLoop: PostgreSQL Primary Runtime & Migration Report

**Date:** 2026-12-23  
**Git Branch:** `feat/modernisation-postgres`  
**Status:** Completed & Verified Locally Against PostgreSQL 17.12 (`insightloop_test` & `insightloop`); External Cloud Database Cutover Pending Explicit Approval

---

## 1. Executive Summary

InsightLoop now runs **PostgreSQL 17 + Drizzle ORM** as its primary and sole runtime application database (`DB_BACKEND=postgres` by default in `apps/api/src/config/env.ts`). MongoDB is completely excluded from normal server and worker boot (`server.ts`, `worker.ts`), readiness/health checks (`mongodb: 'disabled'`), ACID transaction boundaries (`withOptionalTransaction`), and durable binary media uploads (`PgStorageDriver` + `storage_objects`). MongoDB code and CLI tools (`scripts/migration/migrate.ts`, `scripts/migration/reconcile.ts`, `etl.ts`, `Mongo*Repository`) remain cleanly isolated for historical migration backfills and rollback only.

---

## 2. Schema, Migrations & Storage Durability

- **Schema Modules (`apps/api/src/db/schema/`):** `32` normalized relational tables across:
  - `tenants.ts` (`companies`, `users`, `company_memberships`, `company_sequences`)
  - `operations.ts` (`warehouses`, `inventory_items`, `bills`, `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments`, `workers`, `material_assignments`, `stock_movements`)
  - `financial.ts` (`pay_records`, `financial_journal_entries`, `financial_journal_lines`, `business_action_proposals`, `business_action_executions`, `business_action_logs`)
  - `comms.ts` (`business_notes`, `whatsapp_connections`, `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_webhook_events`, `whatsapp_processing_jobs`, `contact_messages`, `dead_letter_jobs`, `media_assets`, `storage_objects`, `migration_id_mappings`)
- **Applied Drizzle Migrations (`apps/api/drizzle/`):**
  - `0000_initial_schema.sql` — 31 base relational tables, foreign keys, `NUMERIC(14, 2)`/`(14, 4)` money/quantity precision, `CHECK (quantity >= 0)` on stock, `CHECK (total_debit = total_credit)` on journal entries, UTC `TIMESTAMPTZ`.
  - `0001_enable_rls.sql` — Enables `FORCE ROW LEVEL SECURITY` on 27 strict/nullable tenant tables using transaction-local `app.current_company_id` & `app.bypass_rls`, with conditional `GRANT` when `insightloop_app` exists (compatible with Neon & Supabase managed roles).
  - `0002_add_cost_auto_calculated.sql` — Tracks auto-calculated cost flag on `inventory_items`.
  - `0003_add_storage_objects.sql` — Adds `storage_objects` (`bytea` durable binary store) with `FORCE ROW LEVEL SECURITY` (`nullable_tenant_isolation_policy`) so uploaded logos, stamps, signatures, and assets survive container restarts on free-tier hosting without MongoDB GridFS or billing-required R2 cards.

---

## 3. Repository & Runtime Parity Matrix

Static inspection verified `missingInPg = []` across all **14** dual-mode repository proxies (`createModuleRepoProxy` in `apps/api/src/db/pg/router.ts`):

| Module Domain | Proxy Export | PostgreSQL Implementation | Verified Method Parity |
| :--- | :--- | :--- | :---: |
| Auth & Company | `AuthRepository` | `PgAuthRepository` (`tenants.pg.ts`) | `7 / 7` |
| Profile & Settings | `ProfileRepository` | `PgProfileRepository` (`tenants.pg.ts`) | `4 / 4` |
| Contact Messages | `ContactRepository` | `PgContactRepository` (`tenants.pg.ts`) | `2 / 2` |
| Inventory & Warehouses | `InventoryRepository` | `PgInventoryRepository` (`inventory.pg.ts`) | `23 / 23` |
| Bills, Shipments, Profit | `BillsRepository` | `PgBillsRepository` (`bills.pg.ts`) | `16 / 16` |
| Workers & Payroll | `WorkersRepository` | `PgWorkersRepository` (`workers.pg.ts`) | `32 / 32` |
| Dashboard Analytics | `DashboardRepository` | `PgDashboardRepository` (`dashboardAndAi.pg.ts`) | `18 / 13` |
| AI Analytics | `AiRepository` | `PgAiRepository` (`dashboardAndAi.pg.ts`) | `11 / 9` |
| Ledger Journal | `LedgerRepository` | `PgLedgerRepository` (`ledgerAndApprovals.pg.ts`) | `6 / 6` |
| Action Approvals | `ApprovalsRepository` | `PgApprovalsRepository` (`ledgerAndApprovals.pg.ts`) | `11 / 11` |
| AI Entity Resolver | `EntityResolverRepository` | `PgEntityResolverRepository` (`notebookAndWhatsapp.pg.ts`) | `4 / 4` |
| AI Notebook | `NotebookRepository` | `PgNotebookRepository` (`notebookAndWhatsapp.pg.ts`) | `4 / 4` |
| WhatsApp Foundation | `WhatsAppRepository` | `PgWhatsAppRepository` (`notebookAndWhatsapp.pg.ts`) | `11 / 11` |
| WhatsApp Inbox | `WhatsAppInboxRepository` | `PgWhatsAppInboxRepository` (`notebookAndWhatsapp.pg.ts`) | `17 / 17` |

Dead-letter queue persistence in `apps/api/src/queues/queue.config.ts` was also updated to write directly to PostgreSQL `dead_letter_jobs` when `DB_BACKEND=postgres`.

---

## 4. Migration, Checkpointing & Reconciliation Capabilities

- **Migration Runner (`scripts/migration/migrate.ts` & `apps/api/src/db/migration/etl.ts`):**
  - Deterministic UUIDv5 mapping (`deterministicPgUuid`) stored in `migration_id_mappings` prevents duplicates across re-runs.
  - Supports `--batch-size=N`, `--resume`, `--checkpoint=...`, `--dry-run`, anomaly reporting, IST naive-date normalization (`normalizeLegacyDate`), and zero mutation/deletion of source MongoDB.
- **Reconciler (`scripts/migration/reconcile.ts`):**
  - Verifies row counts across migrated tables, financial parity in minor units (`billsTotalMatch`, `billsPaidMatch`, `workerPayMatch` via `decimal.ts` `BigInt` paisa math), and PostgreSQL journal balance (`pgJournalBalanced`).

---

## 5. Verification Evidence

1. **PG-Only Zero-Mongo Zero-Redis Production Boot (`NODE_ENV=production`, `MONGODB_URI=""`, `REDIS_URL=""`):**
   - `/api/v1/health/ready` returned `200 ready` (`{"mongodb":"disabled","postgresql":"up"}`).
   - `PgStorageDriver` saved PNG upload to `storage_objects` and served exact bytes back via `/media/*`.
   - `scripts/e2e_order_flow.mjs` executed **17/17 E2E steps + 11 edge/concurrency invariants** directly against live `127.0.0.1:4015`.
   - `scripts/test_chaos_resilience.mjs` passed **5/5** fault injection checks against live `127.0.0.1:4015`.
2. **PostgreSQL Vitest Suites (`task-2596`):**
   - `test/phase4_postgres_primary_runtime.test.ts` (`6/6`), `test/phase4_postgres_migration.test.ts` (`4/4` including 22-collection backfill, RLS enforcement, ACID rollback, SQL check violations), and `test/phase4_postgres_modules.test.ts` (`4/4`) all passed.

# InsightLoop: MongoDB to PostgreSQL 17 Database Mapping

**Status:** TESTED (31-Table Schema, RLS Policies, ETL & Parity Reconciliation Tested Locally; Staging/Production Cutover Pending Human Approval)  
**Source Database:** MongoDB (`23` operational/system collections + GridFS `app_media.files` / `app_media.chunks`)  
**Target Database:** PostgreSQL 17.12 + Drizzle ORM (`drizzle-orm@^0.45.4`) + Drizzle Kit (`drizzle-kit@^0.31.11`)

---

## 1. Schema Modules & Applied Drizzle Migrations

- **Schema Definition:** `apps/api/src/db/schema/`
  - `apps/api/src/db/schema/tenants.ts` (`4` tables: `companies`, `users`, `company_memberships`, `company_sequences`)
  - `apps/api/src/db/schema/operations.ts` (`10` tables: `warehouses`, `inventory_items`, `bills`, `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments`, `workers`, `material_assignments`, `stock_movements`)
  - `apps/api/src/db/schema/financial.ts` (`6` tables: `pay_records`, `financial_journal_entries`, `financial_journal_lines`, `business_action_proposals`, `business_action_executions`, `business_action_logs`)
  - `apps/api/src/db/schema/comms.ts` (`11` tables: `business_notes`, `whatsapp_connections`, `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_webhook_events`, `whatsapp_processing_jobs`, `contact_messages`, `dead_letter_jobs`, `media_assets`, `migration_id_mappings`)
- **Generated & Applied SQL Migrations (`apps/api/drizzle/`):**
  - `0000_initial_schema.sql`: Initial `31`-table relational DDL, UUID primary keys, foreign keys, `NUMERIC` precision, check constraints, and indexes.
  - `0001_enable_rls.sql`: Enables & forces `ROW LEVEL SECURITY` (`FORCE ROW LEVEL SECURITY`) on `24` strict tenant tables and `3` nullable-tenant tables (`whatsapp_webhook_events`, `dead_letter_jobs`, `media_assets`), granting least-privilege `SELECT, INSERT, UPDATE, DELETE` (without `TRUNCATE`) to role `insightloop_app`.
  - `0002_add_cost_auto_calculated.sql`: Adds `cost_auto_calculated` tracking column on `inventory_items`.

---

## 2. MongoDB Collections -> PostgreSQL 17 Table Mapping

| # | MongoDB Collection | Writer Module(s) | PG Repository Class | Target PostgreSQL Table(s) |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `company` | `auth`, `profile` | `PgAuthRepository`, `PgProfileRepository` | `companies` |
| 2 | `user` | `auth`, `profile` | `PgAuthRepository`, `PgProfileRepository` | `users`, `company_memberships` |
| 3 | `warehouses` | `inventory` | `PgInventoryRepository` | `warehouses` |
| 4 | `inventory_items` | `inventory`, `bills`, `workers` | `PgInventoryRepository`, `PgBillsRepository` | `inventory_items` |
| 5 | `workers` | `workers`, `dashboard`, `ai` | `PgWorkersRepository`, `PgDashboardRepository` | `workers` |
| 6 | `bills` | `bills`, `workers`, `whatsapp` | `PgBillsRepository`, `PgEntityResolverRepository` | `bills`, `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments` |
| 7 | `material_assignments` | `workers`, `bills`, `inventory` | `PgWorkersRepository`, `PgInventoryRepository` | `material_assignments` (`raw_issues`, `batches` JSONB) |
| 8 | `stock_movements` | `inventory`, `workers` | `PgInventoryRepository`, `PgBillsRepository` | `stock_movements` |
| 9 | `pay_records` | `workers`, `bills`, `ledger`, `approvals` | `PgWorkersRepository`, `PgBillsRepository`, `PgLedgerRepository` | `pay_records` |
| 10 | `financial_journal_entries` | `ledger` | `PgLedgerRepository` | `financial_journal_entries`, `financial_journal_lines` |
| 11 | `business_action_proposals` | `approvals`, `ai-intelligence`, `notebook` | `PgApprovalsRepository` | `business_action_proposals` |
| 12 | `business_action_logs` | `approvals` | `PgApprovalsRepository` | `business_action_logs` |
| 13 | `business_action_executions` | `approvals` | `PgApprovalsRepository` | `business_action_executions` |
| 14 | `business_notes` | `notebook` | `PgNotebookRepository` | `business_notes` |
| 15 | `whatsapp_connections` | `whatsapp` | `PgWhatsAppRepository` | `whatsapp_connections` |
| 16 | `whatsapp_contacts` | `whatsapp/inbox` | `PgWhatsAppInboxRepository` | `whatsapp_contacts` |
| 17 | `whatsapp_conversations` | `whatsapp/inbox` | `PgWhatsAppInboxRepository` | `whatsapp_conversations` |
| 18 | `whatsapp_messages` | `whatsapp/inbox`, `whatsapp` | `PgWhatsAppRepository`, `PgWhatsAppInboxRepository` | `whatsapp_messages` |
| 19 | `whatsapp_webhook_events` | `whatsapp` | `PgWhatsAppRepository` | `whatsapp_webhook_events` |
| 20 | `whatsapp_processing_jobs` | `whatsapp` | `PgWhatsAppRepository` | `whatsapp_processing_jobs` |
| 21 | `contact_message` | `contact` | `PgContactRepository` | `contact_messages` |
| 22 | `counters` | `bills`, `inventory` | `PgBillsRepository`, `PgInventoryRepository` | `company_sequences` |
| 23 | `dead_letter_jobs` | `queues` | `PgWhatsAppRepository` / worker | `dead_letter_jobs` |
| 24 | `app_media.files` / `chunks` | `storage` (GridFS) | `StorageService` (R2 + GridFS) | `media_assets` (+ Cloudflare R2 bucket) |
| — | `migration_id_mappings` | `etl.ts`, `idMap.ts` | ETL / ID Resolver | `migration_id_mappings` (`collection_name`, `mongo_id`, `legacy_string_id`, `pg_uuid`) |

---

## 3. Data Normalisation & Precision Guarantees

1. **Deterministic UUID Mapping (`apps/api/src/db/migration/idMap.ts`):**
   - `deterministicPgUuid(collection, legacyId)` computes RFC-4122 UUIDv5 deterministically so repeated/resumed ETL runs are 100% idempotent.
   - `toIdLike(pgUuid, legacyMongoId)` (`apps/api/src/db/pg/compat.ts`) preserves `_id` / `id` contract parity across legacy 24-hex ObjectIds and new PostgreSQL UUIDs without breaking frontend routes or external clients.
   - `isValidEntityId` accepts both 24-hex MongoDB ObjectIds and PostgreSQL UUIDs across services (`bills.service.ts`, `workers.service.ts`, `inventory.service.ts`, `dashboard.service.ts`).
2. **Timezone & Date Normalisation (`normalizeLegacyDate` in `etl.ts`):**
   - Naive ISO strings without offsets (`YYYY-MM-DDTHH:mm:ss`) are normalized using IST (`+05:30`) before converting to UTC `TIMESTAMPTZ` columns.
3. **Exact Fixed-Point Financial Arithmetic (`apps/api/src/utils/decimal.ts`):**
   - Authoritative monetary math uses `BigInt` minor units (`toPaisa`, `fromPaisa`, `addMoney`, `subtractMoney`, `sumMoneyStrings`, `assertBalancedJournalLines`) mapped to `NUMERIC(14, 2)` / `NUMERIC(14, 4)` in PostgreSQL.
   - `financial_journal_entries` enforces `CHECK (total_debit = total_credit)` and `financial_journal_lines` enforces `CHECK (debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0))`.
   - `inventory_items` enforces `CHECK (quantity >= 0)` directly at the SQL engine level.
4. **Transaction & RLS Context Propagation (`apps/api/src/db/postgres.ts` & `transaction.ts`):**
   - `withPgTransaction` propagates `AsyncLocalStorage<PgTx>` so nested repository operations participate atomically in one SQL transaction (full rollback verified via forced mid-transaction abort test).
   - `withTenantPgSession(companyUuid, fn)` sets `set_config('app.current_company_id', companyUuid, true)` transaction-locally (`is_local = true`), enforcing `tenant_isolation_policy` (`42501` raised on cross-tenant write attempts; `0` rows returned unscoped).

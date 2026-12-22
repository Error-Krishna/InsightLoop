# InsightLoop: MongoDB to PostgreSQL 17 Database Mapping

**Status:** DISCOVERY COMPLETE — Schema & ETL Design Specification (Phase 0)  
**Source Database:** MongoDB (23 domain/operational collections + GridFS `app_media.files` / `app_media.chunks`)  
**Target Database:** PostgreSQL 17 + Drizzle ORM + Drizzle Kit  

---

## 1. Source MongoDB Inventory

All collections below were identified by inspecting every repository and database initializer in `apps/api/src/`:

| # | MongoDB Collection | Writer Module(s) | Leading Multi-Tenant Field & Type | Target PostgreSQL Table |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `company` | `auth`, `profile` | `_id` (`ObjectId`), `company_id` (`string` UUID/str) | `companies` |
| 2 | `user` | `auth` | `company` (`ObjectId` FK to `company._id`) | `users` (+ company role fields) |
| 3 | `warehouses` | `inventory` | `company_id` (`string`) | `warehouses` |
| 4 | `inventory_items` | `inventory`, `bills`, `workers` | `company_id` (`string`) | `inventory_items` |
| 5 | `workers` | `workers` | `company_id` (`string`) | `workers` |
| 6 | `bills` | `bills`, `workers`, `whatsapp/inbox` | `company_id` (`string`) | `bills` + child `bill_line_items`, `bill_payments`, `bill_costs`, `bill_shipments` |
| 7 | `material_assignments` | `workers`, `bills`, `inventory` | `company_id` (`string`), `worker` (`ObjectId`) | `material_assignments` (+ `assignment_raw_issues`, `assignment_batches` JSONB/child) |
| 8 | `stock_movements` | `inventory`, `workers`, `bills` | `company_id` (`string`) | `stock_movements` |
| 9 | `pay_records` | `workers`, `bills`, `ledger`, `approvals` | `company_id` (`string`), `worker` (`ObjectId`) | `pay_records` |
| 10 | `financial_journal_entries` | `ledger` | `company_id` (`string`) | `financial_journal_groups` & `financial_journal_lines` (or single normalized `financial_journal_entries`) |
| 11 | `business_action_proposals` | `approvals`, `ai-intelligence`, `notebook` | `company_id` (`string`) | `business_action_proposals` |
| 12 | `business_action_logs` | `approvals` | `company_id` (`string`) | `business_action_logs` |
| 13 | `business_action_executions` | `approvals` | `company_id` (`string`) | `business_action_executions` |
| 14 | `business_notes` | `notebook` | `company_id` (`string`) | `business_notes` |
| 15 | `whatsapp_connections` | `whatsapp` | `company_id` (`string`) | `whatsapp_connections` |
| 16 | `whatsapp_contacts` | `whatsapp/inbox` | `company_id` (`string`) | `whatsapp_contacts` |
| 17 | `whatsapp_conversations` | `whatsapp/inbox` | `company_id` (`string`) | `whatsapp_conversations` |
| 18 | `whatsapp_messages` | `whatsapp/inbox`, `whatsapp` | `company_id` (`string`) | `whatsapp_messages` |
| 19 | `whatsapp_webhook_events` | `whatsapp` | `company_id` (`string`) | `whatsapp_webhook_events` |
| 20 | `whatsapp_processing_jobs` | `whatsapp` | `company_id` (`string`) | `whatsapp_processing_jobs` |
| 21 | `contact_message` | `contact` | Global (public marketing form) | `contact_messages` |
| 22 | `counters` | `bills`, `inventory` | `_id` pattern `<seq>_<company_id>` | `company_sequences` (row-locked counter per company/key) |
| 23 | `schema_migrations` | `mongo.ts`, `startupInvariants.ts` | Internal metadata | Managed by Drizzle Kit (`__drizzle_migrations`) + compatibility metadata table if needed |
| 24 | `app_media.files` / `app_media.chunks` | `storage` (GridFS) | Filename prefix `company_<id>/...` or `whatsapp/...` | `media_assets` (PostgreSQL metadata) + Cloudflare R2 object storage |

---

## 2. Structural & Type Normalisation Rules (MongoDB -> PostgreSQL 17)

1. **Identifier Mapping (`id_mappings` table)**:
   - Every Mongo `_id` (`ObjectId` 24-hex) and legacy UUID/string identifier (`company.company_id`) is mapped deterministically to a PostgreSQL `UUID` primary key, persisted in `migration_id_mappings (collection_name, mongo_id, legacy_string_id, pg_uuid)`.
   - Notice an important historical quirk in `apps/api`: `user.company` references `company._id` (`ObjectId`), whereas all other business collections store `company_id` matching `company.company_id` (a UUID v4 string!). In PostgreSQL, **all** tenant tables reference `companies(id)` (`UUID`), while preserving `companies.legacy_company_id` (`TEXT UNIQUE`) for 100% API/JWT backward compatibility!
2. **Legacy Mixed Field Normalisation**:
   - `material_assignments` and `pay_records` have documents where worker FK appears as `worker` (`ObjectId`), `worker_id` (`string`), or both (due to Django MongoEngine compatibility). PostgreSQL normalizes both into `worker_id UUID NOT NULL REFERENCES workers(id)` (while API serializers preserve returned field formats).
   - `bills.date`, `pay_records.date`, `workers.joining_date`, `stock_movements.date`: Stored in Mongo either as BSON `Date` or naive ISO string (`YYYY-MM-DDTHH:mm:ss` via `apps/api/src/utils/timezone.ts` IST helpers). Normalized during ETL to `TIMESTAMPTZ` using IST (`Asia/Kolkata`, `+05:30`) assumption when offset is omitted.
3. **Monetary & Quantity Precision**:
   - Monetary columns (`amount`, `rate`, `total_amount`, `total_paid`, `cost_price`, `selling_price`, `wage_amount`, `price_per_unit`, `debit`, `credit`, `net_profit`): Mapped to `NUMERIC(14, 2)` (exact fixed-point decimal, zero floating-point drift).
   - Inventory/batch quantities (`quantity`, `target_quantity`, `produced_quantity`, `raw_consumed`): Mapped to `NUMERIC(14, 3)` to support fractional units (`kg`, `m`, `pcs`) observed in `BillBuilder` and `branch_coverage_c8_depth.test.ts`.
4. **Embedded Arrays vs Child Tables vs JSONB**:
   - `bills`: Core scalar/buyer fields + normalized `bill_line_items` (replaces embedded `products[]`), `bill_payments` (replaces `payments[]`), `bill_shipments` + items (`shipments[]`), and `bill_costs` (or structured JSONB where order/cost items are appended atomically without FK fan-out). Keeping normalized child tables for `bill_line_items` and `bill_payments` strengthens ledger integrity, while keeping `raw_payload` / WhatsApp external webhook metadata (`whatsapp_webhook_events.raw_payload`, `ai_classification`, `extracted_entities`) as `JSONB`.

---

## 3. Target PostgreSQL Core Constraints & Multi-Tenant Guarantees

- **Strict Foreign Keys & Integrity**:
  - `users.company_id -> companies.id` (`ON DELETE RESTRICT`)
  - `warehouses.company_id -> companies.id`
  - `inventory_items.company_id -> companies.id`, optional `warehouse_id -> warehouses.id`
  - `workers.company_id -> companies.id`
  - `bills.company_id -> companies.id`; `UNIQUE (company_id, invoice_number)`
  - `inventory_items`: `UNIQUE (company_id, sku)`
  - `users`: `UNIQUE (email)` (stored lowercase trimmed)
  - `material_assignments.bill_id -> bills.id`, `worker_id -> workers.id`, `raw_material_id -> inventory_items.id`, `finished_item_id -> inventory_items.id`
  - `pay_records.worker_id -> workers.id`, optional `bill_id -> bills.id`, optional `assignment_id -> material_assignments.id`
  - `financial_journal_entries.company_id -> companies.id`, CHECK `(debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0))`, plus transactional group balance verification `SUM(debit) = SUM(credit)`.
- **Check Constraints**:
  - Positive/non-negative stock quantity guards where domain forbids negative stock (`CHECK (quantity >= 0)` on `inventory_items`), matching current atomic `$gte` conditional deductions in `InventoryRepository` and `BillsRepository`.
- **PostgreSQL Row-Level Security (RLS)**:
  - Tenant-owned tables include RLS policies gating `USING (company_id = current_setting('app.current_company_id', true)::uuid)` when executed inside scoped tenant sessions, providing defense-in-depth alongside repository `WHERE company_id = ...` predicates.

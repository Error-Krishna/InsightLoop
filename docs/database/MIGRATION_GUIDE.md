# Shiv Shambhu Jute ERP: Database Migration & Single-Company Data Transformation Guide

**Document ID:** `docs/database/MIGRATION_GUIDE.md`  
**Last Updated:** 2026-12-26  
**Target Schema:** PostgreSQL 17 Migration `0005_single_company_rbac_audit.sql`

---

## 1. Overview & Safety Principles

Transforming an existing InsightLoop PostgreSQL database to the single-company Shiv Shambhu Jute architecture happens in two distinct, additive, reversible phases:
1. **Additive Schema Migration (`0005_single_company_rbac_audit.sql`)**: Adds `system_settings`, `roles`, `user_roles`, `user_sessions`, `login_history`, `password_reset_tokens`, tamper-resistant `audit_logs`, `approval_rules`, user security columns, and entity `version`/`archived_*` columns without dropping or overwriting existing business records.
2. **Idempotent Data Migration (`scripts/migration/single_company_transform.ts`)**: Identifies the Shiv Shambhu Jute company record, seeds the 4 customizable default roles (`owner`, `admin`, `accountant`, `worker`) and default `approval_rules`, maps existing Shiv Shambhu Jute users into `user_roles`, retains non-primary legacy company records read-only/unselected (`is_primary = false`) rather than deleting or merging them silently, deactivates users belonging strictly to unrelated legacy SaaS companies, and verifies financial/inventory/sequence/WhatsApp integrity.

---

## 2. Pre-Migration Checklist (Mandatory Before Production Run)

1. **Verified Database Backup**: Create an on-demand snapshot / `pg_dump --format=custom` backup per [`docs/database/BACKUP_AND_RECOVERY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/BACKUP_AND_RECOVERY.md).
2. **Inventory Inspection**: Inspect existing companies, user counts, financial balances, and WhatsApp connections:
   ```bash
   npx tsx scripts/migration/single_company_transform.ts --dry-run
   ```
   Review `totalCompaniesFound`, `primaryCompanyName`, and `otherCompaniesDisposition`. If multiple company names match or ambiguity exists, pass `--company-id <uuid>` explicitly.
3. **Staging Verification**: Test migration and rollback against a production-like staging database copy first (using `DATABASE_URL_UNPOOLED` and `DATABASE_URL`).

---

## 3. Production Execution Steps

### Step 1: Apply Drizzle Schema Migration `0005`

> **Important:** Both `DATABASE_URL_UNPOOLED` and `DATABASE_URL` must point to the intended target database because `apps/api/drizzle.config.ts` prefers `DATABASE_URL_UNPOOLED`. Use an admin/owner PostgreSQL role so the `audit_logs` trigger and `insightloop_app` privilege grants apply cleanly.

```bash
DATABASE_URL="$PROD_DATABASE_URL" DATABASE_URL_UNPOOLED="$PROD_DATABASE_URL_UNPOOLED" \
  pnpm --filter @insightloop/api drizzle:migrate
```

### Step 2: Run the Single-Company Data Transformation Script

Dry run first:
```bash
DATABASE_URL="$PROD_DATABASE_URL" \
  npx tsx scripts/migration/single_company_transform.ts --dry-run --company-name "Shiv Shambhu Jute"
```

Execute transformation:
```bash
DATABASE_URL="$PROD_DATABASE_URL" \
  npx tsx scripts/migration/single_company_transform.ts --company-name "Shiv Shambhu Jute"
```

### Step 3: Post-Migration Reconciliation Checks

Verify every metric returned in the migration JSON report:
- `primaryCompanyName` == `"Shiv Shambhu Jute"`
- `rolesSeeded` == `["owner", "admin", "accountant", "worker"]`
- `verification.unbalancedJournals` == `0`
- `verification.billsCount`, `inventoryCount`, `workersCount`, `sequencesCount`, `whatsappConnectionsCount` match pre-migration baseline counts for Shiv Shambhu Jute
- Verify Owner authentication via `/api/v1/auth/login` and `/api/v1/auth/setup/status` (`initialized: true`)
- Verify WhatsApp connection status via `GET /api/v1/whatsapp/connection`

---

## 4. Rollback Procedure

If validation fails or application rollback is required before accepting new governance records:

1. **Revert Application Deployment** to the prior verified release.
2. **Execute Additive Rollback Script** (drops only new `0005` governance tables/columns; preserves 100% of `bills`, `inventory_items`, `workers`, `financial_journal_entries`, `company_sequences`, and `whatsapp_*` tables):
   ```bash
   psql "$PROD_DATABASE_URL_UNPOOLED" -f apps/api/drizzle/rollback_0005_single_company_rbac_audit.sql
   ```
3. **Remove Drizzle Tracking Entry for `0005`**:
   Inspect `drizzle.__drizzle_migrations` and delete only the `0005` row (`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 3;`).
4. **Full Database Restore (if needed)**: Restore pre-migration backup snapshot per [`docs/database/BACKUP_AND_RECOVERY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/BACKUP_AND_RECOVERY.md).

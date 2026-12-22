# InsightLoop: Migration Runbook

**Status:** ACTIVE (Phase 1 Completed Locally; Phase 4 Postgres Cutover Prepared in Plan)  
**Golden Safety Rule:** NEVER drop MongoDB collections/databases or GridFS buckets during migration. Keep MongoDB intact as the rollback source until PostgreSQL 17 passes staging + production acceptance.

---

## 1. Phase 1 Safe Operational Migrations (Transitional MongoDB)

### 1.1 Duplicate Email Audit & Case Normalization
Before relying on exact lowercase indexed lookups in production:
1. Dry-run audit (read-only):
   ```bash
   MONGODB_URI="<prod-uri>" MONGODB_DB_NAME="<prod-db>" node scripts/normalize_user_emails.mjs
   ```
2. Verify `conflictingDuplicatesCount === 0` in the JSON report. Resolve any human duplicate case-variant accounts before applying.
3. Apply non-destructive normalization for remaining uppercase emails:
   ```bash
   MONGODB_URI="<prod-uri>" MONGODB_DB_NAME="<prod-db>" node scripts/normalize_user_emails.mjs --apply
   ```

### 1.2 Additive Database Index Rollout
Execute additive-only index creation prior to deployment so cold boot skips long blocking index builds (`ensureIndexes` is also idempotent & deduplicated):
```bash
MONGODB_URI="<prod-uri>" MONGODB_DB_NAME="<prod-db>" node scripts/apply_indexes_additive.mjs
```

### 1.3 Gradual Argon2id Password Rehash Rollout
- `REHASH_PASSWORDS_ON_LOGIN=true` upgrades legacy `pbkdf2_sha256$...` password hashes to Argon2id transparently on each user's next successful login.
- Existing PBKDF2 accounts remain 100% valid throughout the transition window without requiring password resets.

---

## 2. Phase 3 Storage Migration (GridFS -> Cloudflare R2) *(NOT_STARTED — Pending Phase 3 Implementation)*

1. Configure Cloudflare R2 bucket, scoped credentials, and verify upload/download in staging.
2. Enable R2 dual-read fallback (read R2 first, fall back cleanly to GridFS for pre-migration keys).
3. Run checksum-verified backfill copy from `app_media.files` -> R2 without deleting GridFS chunks.

---

## 3. Phase 4 MongoDB -> PostgreSQL 17 Cutover Stages *(NOT_STARTED — Pending Phase 4 Implementation)*

- **Stage A:** Apply Drizzle Kit PostgreSQL 17 schema + foreign keys + check constraints + RLS policies.
- **Stage B:** Run initial batched idempotent ETL (`scripts/`) populating `id_mappings` and all tables in FK dependency order.
- **Stage C:** Execute reconciliation verification (record counts per company, foreign keys, `SUM(grand_total)`, `SUM(payments)`, inventory quantities, `SUM(debit) == SUM(credit)`).
- **Stage D/E:** Enable PostgreSQL repositories + shadow-read comparison checks.
- **Stage F–J:** Module-by-module routing cutover (`Auth/Profile` -> `Inventory/Workers` -> `Bills/Ledger/Approvals` -> `WhatsApp/Notebook` -> `Dashboard`) followed by final consistency audit.

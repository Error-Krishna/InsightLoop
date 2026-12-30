# Shiv Shambhu Jute ERP: Backup & Disaster Recovery Specification

**Document ID:** `docs/database/BACKUP_AND_RECOVERY.md`  
**Last Updated:** 2026-12-26

---

## 1. Current Infrastructure Reality & Scope

> [!IMPORTANT]
> Automated external backups are **not** self-hosted inside the application container (`render-blueprint.yaml` and `docker-compose.yml` run stateless API/worker containers backed by PostgreSQL `DATABASE_URL` and optional S3/R2 object storage). Do **not** assume backups are operational in a new environment until either managed database PITR or an external scheduled `pg_dump` + object-storage sync job is provisioned and verified.

Where business data lives:
1. **Primary Transactional, Accounting, Auth, Audit & Binary Storage**: PostgreSQL 17 (`DATABASE_URL`). When `STORAGE_DRIVER=postgres` (the default in `render-blueprint.yaml` and `docker-compose.yml`), uploaded company logos, stamps, signatures, invoices, and WhatsApp media are also stored inside PostgreSQL (`storage_objects` / `media_assets`), meaning a single consistent PostgreSQL snapshot captures both database rows and files.
2. **External Object Storage (when `STORAGE_DRIVER=s3`)**: S3/Cloudflare R2 bucket configured via `S3_BUCKET_NAME`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.

---

## 2. Backup Strategy & Schedule Targets

| Data Tier | Recommended Production Mechanism | Target Frequency | Minimum Retention | Encryption |
| :--- | :--- | :--- | :--- | :--- |
| **PostgreSQL 17 (Managed Neon / Cloud PG)** | Managed continuous WAL + Point-in-Time Recovery (PITR) + scheduled logical `pg_dump` | Continuous WAL (PITR) + Daily logical `pg_dump` | 7–30 days PITR + 90 days encrypted daily archives | TLS in transit + AES-256 / cloud KMS at rest (plus client-side age/GPG encryption for off-site dumps) |
| **Media Assets (`STORAGE_DRIVER=s3`)** | S3/R2 Bucket Versioning + cross-bucket or daily `rclone sync` | Real-time versioning + Daily sync | 90 days non-current object versions | Server-side SSE-S3/R2 encryption + TLS |
| **Media Assets (`STORAGE_DRIVER=postgres`)** | Included automatically inside PostgreSQL backups | Matches PostgreSQL schedule | Matches PostgreSQL schedule | Matches PostgreSQL encryption |
| **Configuration & Secrets** | Render secret export / encrypted password vault | On every secret change | Until key rotation + 1 prior version | Encrypted secret manager (never commit `.env` files to Git) |

### Recovery Objectives (Targets Once Managed PITR / Scheduled Dumps Are Enabled)
- **RPO (Recovery Point Objective)**: $< 5$ minutes with managed PostgreSQL WAL/PITR; up to $24$ hours if relying solely on daily `pg_dump`.
- **RTO (Recovery Time Objective)**: $< 30$ minutes for branching/restoring a managed Neon/PG database and updating `DATABASE_URL`; $< 60$ minutes for full logical `pg_dump` restore into a fresh PostgreSQL 17 instance.

---

## 3. Manual Encrypted Backup Commands

### Logical PostgreSQL Backup (Custom Compressed Format)
```bash
# 1. Create compressed PostgreSQL archive (use admin/owner unpooled URL)
pg_dump "$PROD_DATABASE_URL_UNPOOLED" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="ssj_erp_$(date +%Y%m%d_%H%M%S).dump"

# 2. Encrypt before storing off-site
openssl enc -aes-256-cbc -pbkdf2 -iter 600000 \
  -in ssj_erp_YYYYMMDD_HHMMSS.dump \
  -out ssj_erp_YYYYMMDD_HHMMSS.dump.enc
```

---

## 4. Restore & Verification Procedure

1. **Provision Clean Target Database (PostgreSQL 17)** and decrypt archive:
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
     -in ssj_erp_YYYYMMDD_HHMMSS.dump.enc \
     -out restore_target.dump
   ```
2. **Restore into Target Database**:
   ```bash
   pg_restore \
     --dbname="$RESTORE_DATABASE_URL_UNPOOLED" \
     --clean \
     --if-exists \
     --no-owner \
     --no-privileges \
     restore_target.dump
   ```
   *(If restoring via Neon branch/PITR, select the recovery timestamp prior to incident and switch `DATABASE_URL` / `DATABASE_URL_UNPOOLED` to the restored branch.)*
3. **Verify Integrity After Restore**:
   - Check startup invariants & schema migrations (`drizzle:migrate` status / boot API health).
   - Verify record counts (`companies`, `users`, `roles`, `bills`, `inventory_items`, `workers`, `audit_logs`, `whatsapp_connections`).
   - Run ledger balance check (`GET /api/v1/ledger/reconcile` -> `"ok": true`).
   - Verify Owner login, staff permission checks, and WhatsApp connection status.

---

## 5. Periodic Recovery Drill Policy

Perform a monthly restore drill into a disposable `_test` or staging database to verify archive readability, decryption keys, `audit_logs` trigger/grant integrity, and ledger reconciliation before deleting old backups.

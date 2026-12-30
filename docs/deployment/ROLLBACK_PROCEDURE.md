# Shiv Shambhu Jute ERP: Production Rollback Procedure

**Document ID:** `docs/deployment/ROLLBACK_PROCEDURE.md`  
**Last Updated:** 2026-12-26

---

## 1. Rollback Triggers

Initiate rollback immediately if post-release checks detect:
1. Persistent `5xx` errors, failed `/api/v1/health/ready` probes, or startup invariant failures.
2. Authentication, RBAC, ledger reconciliation, or WhatsApp webhook regressions.
3. Database migration anomalies or data integrity discrepancies.

---

## 2. Frontend Rollback (Vercel / Static CDN)

1. Open the Vercel Dashboard -> `insightloop` -> **Deployments**.
2. Select the last verified deployment prior to release and click **Instant Rollback**.
3. Confirm `<frontend-url>/login` loads cleanly without `/setup` or `/signup` errors.

---

## 3. Backend Rollback (Render / Git)

1. In Render Dashboard -> **`insightloop-api`** -> **Events / Deploys**, select the previous known-good deploy and choose **Rollback to this deploy**.
2. If reverting permanently in Git:
   ```bash
   git revert <release-commit> --no-edit
   pnpm build && pnpm typecheck && pnpm lint
   git push origin main
   ```

---

## 4. Database Rollback (PostgreSQL 17)

- **Schema Governance Rollback (`0005_single_company_rbac_audit.sql`)**:
  Drops only the single-company governance additions (`system_settings`, `roles`, `user_roles`, `user_sessions`, `login_history`, `password_reset_tokens`, `audit_logs`, `approval_rules`, user security columns, and `version`/`archived_*` columns) without touching `bills`, `inventory_items`, `workers`, `financial_journal_entries`, or `whatsapp_*` business records:
  ```bash
  psql "$PROD_DATABASE_URL_UNPOOLED" -f apps/api/drizzle/rollback_0005_single_company_rbac_audit.sql
  ```
  Then remove the `0005` row from `drizzle.__drizzle_migrations` before restarting the previous API version.
- **Full Point-in-Time Restore (PITR / `pg_restore`)**:
  If data corruption occurred, restore from the pre-deployment PostgreSQL snapshot/PITR branch per [`docs/database/BACKUP_AND_RECOVERY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/BACKUP_AND_RECOVERY.md).

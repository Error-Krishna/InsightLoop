-- Rollback script for 0005_single_company_rbac_audit.sql
-- Safe to run if rolling back single-company governance schema additions.
-- Note: Does not alter or drop any core business records (bills, inventory, workers, ledger, whatsapp).

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON "audit_logs";
DROP FUNCTION IF EXISTS prevent_audit_logs_mutation();

DROP TABLE IF EXISTS "approval_rules";
DROP TABLE IF EXISTS "audit_logs";
DROP TABLE IF EXISTS "user_sessions";
DROP TABLE IF EXISTS "login_history";
DROP TABLE IF EXISTS "password_reset_tokens";
DROP TABLE IF EXISTS "user_roles";
DROP TABLE IF EXISTS "roles";
DROP TABLE IF EXISTS "system_settings";

ALTER TABLE "whatsapp_admin_users" DROP CONSTRAINT IF EXISTS "whatsapp_admin_users_user_id_users_id_fk";
ALTER TABLE "whatsapp_admin_users" DROP COLUMN IF EXISTS "user_id";

ALTER TABLE "workers" DROP COLUMN IF EXISTS "archived_by";
ALTER TABLE "workers" DROP COLUMN IF EXISTS "archived_at";
ALTER TABLE "workers" DROP COLUMN IF EXISTS "version";

ALTER TABLE "warehouses" DROP COLUMN IF EXISTS "archived_by";
ALTER TABLE "warehouses" DROP COLUMN IF EXISTS "archived_at";
ALTER TABLE "warehouses" DROP COLUMN IF EXISTS "version";

ALTER TABLE "inventory_items" DROP COLUMN IF EXISTS "archived_by";
ALTER TABLE "inventory_items" DROP COLUMN IF EXISTS "archived_at";
ALTER TABLE "inventory_items" DROP COLUMN IF EXISTS "version";

ALTER TABLE "bills" DROP COLUMN IF EXISTS "archived_by";
ALTER TABLE "bills" DROP COLUMN IF EXISTS "archived_at";
ALTER TABLE "bills" DROP COLUMN IF EXISTS "version";

DROP INDEX IF EXISTS "users_is_active_idx";
DROP INDEX IF EXISTS "users_username_lower_uidx";
ALTER TABLE "users" DROP COLUMN IF EXISTS "updated_at";
ALTER TABLE "users" DROP COLUMN IF EXISTS "deactivated_by";
ALTER TABLE "users" DROP COLUMN IF EXISTS "deactivated_at";
ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_recovery_codes";
ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_secret_encrypted";
ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_enabled";
ALTER TABLE "users" DROP COLUMN IF EXISTS "token_version";
ALTER TABLE "users" DROP COLUMN IF EXISTS "locked_until";
ALTER TABLE "users" DROP COLUMN IF EXISTS "failed_login_attempts";
ALTER TABLE "users" DROP COLUMN IF EXISTS "must_change_password";
ALTER TABLE "users" DROP COLUMN IF EXISTS "is_active";

ALTER TABLE "companies" DROP COLUMN IF EXISTS "version";
ALTER TABLE "companies" DROP COLUMN IF EXISTS "financial_year_start_month";
ALTER TABLE "companies" DROP COLUMN IF EXISTS "invoice_prefix";
ALTER TABLE "companies" DROP COLUMN IF EXISTS "currency";
ALTER TABLE "companies" DROP COLUMN IF EXISTS "timezone";
ALTER TABLE "companies" DROP COLUMN IF EXISTS "is_primary";

# Shiv Shambhu Jute ERP: Database Architecture & Data Integrity

**Document ID:** `docs/database/DATABASE_ARCHITECTURE.md`  
**Last Updated:** 2026-12-26  
**Database Engine:** PostgreSQL 17 (`apps/api/src/db/schema/`)

---

## 1. Relational Schema & Isolation Guarantees

All production business data resides in **PostgreSQL 17** managed via Drizzle ORM (`apps/api/src/db/schema/`). Legacy MongoDB compatibility remains isolated to ETL/migration scripts and legacy test helpers.

### Core Integrity Guarantees
1. **Single-Company Preservation with Retained RLS**: All 37+ tables retain `company_id` foreign keys to `companies(id)` and PostgreSQL `FORCE ROW LEVEL SECURITY` scoped via `withTenantPgSession(companyUuid, ...)`. System governance queries (`system_settings`, login resolution) execute inside explicit `withSystemBypassRls(...)` helpers.
2. **Primary Company Resolution**: `companies.is_primary` and `system_settings.primary_company_id` uniquely identify the Shiv Shambhu Jute workspace (`Shiv Shambhu Jute`, timezone `Asia/Kolkata`, currency `INR`, FY start month `4`).
3. **Immutable Append-Only Audit Log**: `audit_logs` has a database-level `BEFORE UPDATE OR DELETE` trigger (`trg_audit_logs_immutable` calling `prevent_audit_logs_mutation()`) AND restricted privileges (`REVOKE ALL ON audit_logs FROM insightloop_app; GRANT SELECT, INSERT ON audit_logs TO insightloop_app`), preventing mutation or deletion even if application code is compromised.
4. **Double-Entry Financial Integrity**: Financial journals (`financial_journal_entries` + `financial_journal_lines`) store exact `numeric(14, 2)` money columns verified with fixed-point paisa arithmetic and SQL check constraints.
5. **Optimistic Concurrency Control & Archival**: `companies`, `bills`, `inventory_items`, `warehouses`, and `workers` include integer `version` columns checked during updates (`409 STALE_WRITE_CONFLICT`), plus `archived_at` / `archived_by` metadata for non-destructive archival. Bills with recorded payments or confirmed profit cannot be deleted (`400` validation guard).

---

## 2. Governance, Auth & Core ERP Schema Diagram

```mermaid
erDiagram
    SYSTEM_SETTINGS ||--o| COMPANIES : primary_company_id
    COMPANIES ||--o{ USERS : owns
    COMPANIES ||--o{ ROLES : defines
    USERS ||--o{ USER_ROLES : assigned
    ROLES ||--o{ USER_ROLES : grants
    USERS ||--o{ USER_SESSIONS : authenticates
    USERS ||--o{ LOGIN_HISTORY : logs
    USERS ||--o{ PASSWORD_RESET_TOKENS : recovers
    COMPANIES ||--o{ AUDIT_LOGS : records
    COMPANIES ||--o{ APPROVAL_RULES : enforces
    COMPANIES ||--o{ BILLS : issues
    COMPANIES ||--o{ INVENTORY_ITEMS : stocks
    COMPANIES ||--o{ WORKERS : employs
    COMPANIES ||--o{ WHATSAPP_CONNECTIONS : connects
    USERS ||--o{ WHATSAPP_ADMIN_USERS : links_user_id

    SYSTEM_SETTINGS {
        uuid id PK
        text singleton_key UK "default"
        uuid primary_company_id FK
        boolean setup_completed
        text permission_combination_mode "union | intersection"
        boolean require_2fa_for_owners
        boolean require_2fa_for_all
        integer max_failed_login_attempts
        integer lockout_duration_minutes
        integer session_idle_timeout_minutes
    }

    ROLES {
        uuid id PK
        uuid company_id FK
        text slug UK "owner | admin | accountant | worker | custom"
        text name
        jsonb permissions "PermissionKey[]"
        boolean is_system
        boolean is_active
    }

    USER_SESSIONS {
        uuid id PK
        uuid company_id FK
        uuid user_id FK
        text refresh_token_hash
        timestamp expires_at
        timestamp revoked_at
        text revoked_reason
    }

    AUDIT_LOGS {
        uuid id PK
        uuid company_id FK "ON DELETE RESTRICT"
        uuid actor_user_id
        text actor_email
        text action
        text module
        text entity_type
        text entity_id
        jsonb previous_values
        jsonb new_values
        text request_id
        timestamp created_at
    }

    APPROVAL_RULES {
        uuid id PK
        uuid company_id FK
        text action_type UK "LARGE_INVOICE | PAYMENT_REVERSAL | ..."
        boolean enabled
        numeric threshold_amount
        text required_permission
        jsonb approver_role_slugs
    }
```

---

## 3. Updated Columns in Existing Tables (`0005_single_company_rbac_audit.sql`)

| Table | Added Columns / Constraints | Purpose |
| :--- | :--- | :--- |
| `companies` | `is_primary`, `timezone`, `currency`, `invoice_prefix`, `financial_year_start_month`, `version` | Single-company workspace resolution & Indian FY/INR/IST defaults |
| `users` | `is_active`, `must_change_password`, `failed_login_attempts`, `locked_until`, `token_version`, `two_factor_enabled`, `two_factor_secret_encrypted`, `two_factor_recovery_codes`, `deactivated_at`, `deactivated_by`, `updated_at`, `users_username_lower_uidx` | Staff provisioning, immediate session revocation, lockout, TOTP 2FA & case-insensitive username uniqueness |
| `bills`, `inventory_items`, `warehouses`, `workers` | `version`, `archived_at`, `archived_by` | Optimistic concurrency conflict detection (`409`) & safe archival |
| `whatsapp_admin_users` | `user_id` FK -> `users(id)` (`ON DELETE SET NULL`) | Links WhatsApp admin phone authorizations to internal staff account status |

---

## 4. Schema Files Reference

- Tenant & Identity tables: [`apps/api/src/db/schema/tenants.ts`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/schema/tenants.ts)
- Governance, RBAC, Sessions, Audit & Approvals: [`apps/api/src/db/schema/governance.ts`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/schema/governance.ts)
- Operations (Bills, Inventory, Workers, Accounting): [`apps/api/src/db/schema/operations.ts`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/schema/operations.ts)
- WhatsApp & AI Notebook: [`apps/api/src/db/schema/comms.ts`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/db/schema/comms.ts)
- SQL Migration & Rollback: [`0005_single_company_rbac_audit.sql`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/drizzle/0005_single_company_rbac_audit.sql) & [`rollback_0005_single_company_rbac_audit.sql`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/drizzle/rollback_0005_single_company_rbac_audit.sql)

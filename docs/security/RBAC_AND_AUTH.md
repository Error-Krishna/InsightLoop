# Shiv Shambhu Jute ERP: Authentication & Role-Based Access Control (RBAC)

**Document ID:** `docs/security/RBAC_AND_AUTH.md`  
**Last Updated:** 2026-12-26

---

## 1. Private Single-Company Authentication Architecture

Public customer registration and self-service organization creation are permanently removed:
- `POST /api/v1/auth/signup` always returns `403 PUBLIC_SIGNUP_DISABLED`.
- `POST /api/v1/auth/google` defaults to disabled (`AUTH_ALLOW_GOOGLE_LOGIN=false` -> `403 GOOGLE_AUTH_DISABLED`). Even when enabled, it only signs in pre-provisioned, active Shiv Shambhu Jute staff accounts (`403 USER_NOT_PROVISIONED` otherwise).
- Users log in at `/login` using either **email** or **username** (`identifier` or `email`).

### 1.1 First-Run Setup Bootstrap
- `GET /api/v1/auth/setup/status` reports `{ initialized, company_name, setup_token_required, google_login_enabled }`.
- When `initialized === false` (`!system_settings.setup_completed` and active owner count is 0), `POST /api/v1/auth/setup/bootstrap` initializes **Shiv Shambhu Jute**, sets timezone (`Asia/Kolkata`), currency (`INR`), FY start month (`4`), seeds default roles & approval rules, creates the first **Owner** account, and permanently sets `system_settings.setup_completed = true`.
- If `BOOTSTRAP_SETUP_TOKEN` is configured in the environment, requests must supply a matching `setup_token` (or `x-setup-token` header). Concurrent bootstrap calls are serialized via PostgreSQL advisory lock (`pg_advisory_xact_lock`) / unique Mongo lock claim; all subsequent bootstrap requests return `403 SETUP_ALREADY_COMPLETED`.

### 1.2 Passwords, Sessions, Lockout, 2FA & Recovery
- **Hashing**: Argon2id (`19 MiB`, `t=2`, `p=1`) for all new/rotated passwords with automatic legacy `pbkdf2_sha256` verification and optional login rehashing (`REHASH_PASSWORDS_ON_LOGIN=true`). Password policy requires minimum 8 chars, lowercase, uppercase, and digit (`StrongPasswordSchema`).
- **Temporary Passwords**: Staff created with `must_change_password=true` receive `403 PASSWORD_CHANGE_REQUIRED` across all business APIs until `POST /api/v1/auth/change-password` completes.
- **Sessions & Token Rotation**: Every login/bootstrap mints a `user_sessions` record identified by `sid` inside JWTs alongside `tv` (`users.token_version`). `POST /api/v1/auth/refresh` rotates refresh tokens atomically; reusing a previously rotated refresh token revokes the entire session (`401`). `logout` revokes the current session; `logout-all` revokes all user sessions and increments `token_version`.
- **Account Lockout & Audit**: Repeated failed password attempts increment `failed_login_attempts`. Reaching `max_failed_login_attempts` (default `5`, configurable `3..20`) sets `locked_until` (`lockout_duration_minutes`, default `15`) and returns `423 Locked`. Every login success/failure/lockout writes to both `login_history` and `audit_logs`.
- **Immediate Deactivation Enforcement**: Deactivating a user increments `token_version`, revokes all `user_sessions`, and blocks existing JWTs immediately on the very next HTTP request or WebSocket frame (`401`).
- **Recovery & 2FA**: `/api/v1/users/:id/reset-password` (or `/api/v1/auth/forgot-password` + `/api/v1/auth/reset-password`) issues single-use SHA-256-hashed 1-hour reset tokens that clear lockouts on completion. Optional TOTP 2FA (`/auth/2fa/setup|enable|disable`) encrypts TOTP secrets at rest and issues single-use recovery codes.

---

## 2. Granular RBAC Model (`packages/shared/src/rbac.ts`)

### 2.1 Modules (23) & Actions (6)
- **Actions**: `view`, `create`, `edit`, `delete`, `approve`, `export`
- **Modules**: `dashboard`, `orders`, `customers`, `inventory`, `warehouses`, `production`, `workers`, `payroll`, `bills`, `invoices`, `payments`, `financial_ledger`, `reports`, `exports`, `whatsapp`, `ai_notebook`, `business_actions`, `approvals`, `users`, `roles`, `company_profile`, `settings`, `audit_logs`.

### 2.2 Customizable Default Roles
1. **Owner (`owner`)**: Full 138-permission system access including security settings, approval rule configuration, user/role administration, financials, and audit logs.
2. **Admin (`admin`)**: Broad operational & staff management below Owner level (`dashboard`, `orders`, `customers`, `inventory`, `warehouses`, `production`, `workers`, `payroll`, `bills`, `invoices`, `payments`, `whatsapp`, `ai_notebook`, `business_actions`, `approvals`, `users`, `roles.view`, `company_profile`, `settings.view`). Cannot touch Owner accounts, change Owner security settings, or view/modify restricted Owner permissions.
3. **Accountant (`accountant`)**: Full billing, GST invoices, payments, payroll, double-entry financial ledger, tax reports, exports, and read-only `audit_logs.view`. No `users`/`roles`/`settings` administration by default.
4. **Worker (`worker`)**: Production floor operations (`dashboard.view` redacted, `orders.view|edit`, `inventory.view` pricing-redacted, `warehouses.view`, `production.view|create|edit`, `workers.view`). Explicitly denied pricing (`cost_price: null, selling_price: null`), profit previews, payroll payouts, ledger, exports, and audit logs.
5. **Custom Roles**: Owners (and delegated role editors within their own permission set) can create, customize, deactivate, and delete custom roles.

### 2.3 Multiple-Role Combination & Security Rules
- **Default Strategy (`union`)**: Users assigned multiple active roles receive the additive union of all permissions granted by their active roles.
- **Strict Strategy (`intersection`)**: The Owner may explicitly switch `permission_combination_mode` to `intersection` under `/roles` Security Settings (`PUT /api/v1/roles/security-settings`), granting only permissions present in **every** active role assigned to the user.
- **Non-Negotiable Anti-Escalation Rules** (enforced on backend `requireAuth` + `requirePermission` + `RbacService`, regardless of frontend UI state):
  1. Permissions are loaded live from PostgreSQL/Mongo on **every** API call and WebSocket message (never trusted from stale client state or JWT claims).
  2. Non-Owners cannot grant permissions they do not possess, assign `owner`, or modify/deactivate an Owner.
  3. Users cannot modify their own roles or deactivate themselves (`403`).
  4. At least one active Owner must remain at all times (last active Owner cannot be deactivated or demoted).
  5. Built-in `owner`/system roles cannot be deleted; deleting any role with assigned users returns `409 ROLE_HAS_ASSIGNED_USERS` unless `reassign_role_id` or `force=true` is explicitly provided.
  6. **WhatsApp Admin Integration**: `whatsapp_admin_users` preserves phone-based Meta identity while linking `user_id` and automatically revoking WhatsApp assistant access if the corresponding central staff user (`email`) is deactivated (`is_active = false`).

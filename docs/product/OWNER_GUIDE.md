# Shiv Shambhu Jute ERP: Owner Administration & Operations Guide

**Document ID:** `docs/product/OWNER_GUIDE.md`  
**Last Updated:** 2026-12-26

---

## 1. First-Time System Setup (`/setup`)

1. Open `/setup` in the browser (the login page links here automatically when setup has not yet been completed).
2. Enter:
   - **Owner Details**: Full name, email, login username, optional phone, and a strong password (8+ characters with uppercase, lowercase, and a number).
   - **Setup Bootstrap Token**: Required if `BOOTSTRAP_SETUP_TOKEN` is set in the backend environment.
   - **Company Profile**: Confirm `Shiv Shambhu Jute`, timezone (`Asia/Kolkata`), currency (`INR`), Financial Year start month (`4` = April), address, and GST number.
3. Click **Complete System Setup**. Once completed, the `/setup` wizard is permanently disabled against unauthorized re-initialization. Remove `BOOTSTRAP_SETUP_TOKEN` from production env if desired after bootstrap.

---

## 2. Managing Staff Accounts (`/users`)

Navigate to **Staff Users** in the sidebar (requires `users.view`).

### 2.1 Adding a New Staff Member
1. Click **Add Staff Member**.
2. Enter **Full Name**, **Email**, and a unique **Username** (staff can sign in with either email or username).
3. Select one or more **Roles** (e.g., `Admin`, `Accountant`, `Worker`, or a custom role).
4. Set an initial temporary password (or choose invitation/reset generation) and keep **Require password change on first login** checked (recommended).
5. Upon first login, the staff member is automatically routed to `/change-password` and cannot access any operational module until they set their personal password.

### 2.2 Editing, Deactivating & Session Control
- **Edit User**: Update name, email, username, phone, or assigned roles. Permission changes take effect on the very next API request without waiting for logout.
- **Deactivate / Reactivate**: Deactivating a user immediately invalidates all active JWTs and refresh sessions across every device (`401`) and disables their linked WhatsApp Admin Assistant access while preserving 100% of their historical invoices, production batches, and audit records.
- **Revoke Sessions**: Click **Revoke All Sessions** on any staff member to force immediate sign-out on all browsers/devices.
- **Reset Password**: Issue a one-time recovery token (`1 hour` TTL) that also clears any failed-login lockout when completed at `/reset-password`.
- **Login History**: Click a user to inspect active sessions and recent `login_history` events (timestamps, IP addresses, lockouts, failure reasons).

---

## 3. Roles, Permissions & Security Policies (`/roles`)

Navigate to **Roles & Permissions** (requires `roles.view`).

### 3.1 Customizing Default Roles or Creating Custom Roles
- Built-in roles (**Owner**, **Admin**, **Accountant**, **Worker**) can be inspected and customized (non-Owner default roles can have permissions tuned for Shiv Shambhu Jute workflows).
- Click **Create Role** to define a custom role (e.g., *Dispatch Supervisor*, *Floor Manager*) with granular checkboxes across all **23 modules × 6 actions** (`View`, `Create`, `Edit`, `Delete / Archive`, `Approve`, `Export`).
- **Role Deletion Safeguard**: Built-in system roles cannot be deleted. Deleting a custom role that still has assigned users is blocked (`409`) with a warning listing the affected count; choose a replacement role to reassign affected users or explicitly confirm forced removal.

### 3.2 Multi-Role Combination & Security Settings (Owner Only)
- **Union (Default)**: Staff with multiple roles receive every permission granted by any of their active roles.
- **Intersection**: Only permissions common to *every* active role assigned to a user are granted. Change this explicitly under **Security Policy Settings** on `/roles`.
- **Lockout Policy**: Configure failed login attempt threshold (`max_failed_login_attempts`, default `5`) and lockout window (`lockout_duration_minutes`, default `15`).
- **2FA Policy**: Optionally toggle **Require 2FA for Owners** / **All Staff**; individuals enroll authenticator apps in **Profile & Settings -> Two-Factor Authentication** (`/profile`).

---

## 4. Configuring Business Approvals (`/approvals`)

Navigate to **Approvals Center** (`approvals.view`).
- Owners can configure policies for `LARGE_INVOICE`, `PAYMENT_REVERSAL`, `PRICE_CHANGE`, and `FINANCIAL_ADJUSTMENT` (enable/disable, rupee threshold amount, required permission, and authorized approver roles).
- When a staff member outside the configured approver roles submits a qualifying action (whether via direct UI/API, AI Notebook, or WhatsApp Assistant), it is queued as `PENDING_APPROVAL` (`HTTP 202`) until reviewed, edited, approved, or rejected in **Approvals Center**.

---

## 5. Reviewing Audit Logs (`/audit-logs`)

Navigate to **Audit Logs** (accessible only to **Owner** and **Accountant** roles with `audit_logs.view`).
- Filter events by module (`users`, `roles`, `bills`, `invoices`, `inventory`, `workers`, `financial_ledger`, `approvals`, `settings`), action (`CREATE`, `UPDATE`, `DEACTIVATE`, `ROLE_ASSIGN`, `LOGIN_FAILED`, `ACCOUNT_LOCKED`, `APPROVAL_QUEUED`, etc.), or search text.
- Expand any row to inspect **Previous Values vs. New Values**, actor email, request correlation ID, IP address, and timestamp.
- Audit logs are strictly **append-only**: database triggers and restricted database grants block modification or deletion even by Owners or Accountants.

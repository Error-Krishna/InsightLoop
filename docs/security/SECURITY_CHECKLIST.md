# Shiv Shambhu Jute ERP: Production Security Checklist

**Document ID:** `docs/security/SECURITY_CHECKLIST.md`  
**Last Updated:** 2026-12-26

---

## 1. Pre-Deployment Security Verification Matrix

| Category | Requirement | Enforcement Mechanism | Verification |
| :--- | :--- | :--- | :--- |
| **Private Access** | Public registration disabled | `POST /api/v1/auth/signup` -> `403 PUBLIC_SIGNUP_DISABLED`; `/signup` frontend redirects to `/login` | `single_company_rbac_audit.test.ts`, `auth.test.ts`, `test_tenancy_security.mjs` |
| **Bootstrap Lock** | First-run setup locked post-init | `BOOTSTRAP_SETUP_TOKEN` optional guard; advisory lock; subsequent `/setup/bootstrap` -> `403 SETUP_ALREADY_COMPLETED` | `single_company_rbac_audit.test.ts`, `b10_signup.test.ts` |
| **Google OAuth** | Off by default; pre-provisioned only | `AUTH_ALLOW_GOOGLE_LOGIN=false` (`403`); when enabled, rejects unknown emails (`403 USER_NOT_PROVISIONED`) and deactivated users | `google_login_security.test.ts`, `auth_deep.test.ts` |
| **Password Policy & Hashing** | Argon2id + strong complexity | `StrongPasswordSchema` (8+ chars, upper, lower, digit); Argon2id default + legacy PBKDF2 compatibility | `packages/shared`, `auth.test.ts` |
| **Brute-Force & Lockout** | IP throttling + account lockout | `loginBruteForceLimiter` + per-account `failed_login_attempts` / `locked_until` (`423 Locked`) | `single_company_rbac_audit.test.ts`, `auth_rate_limiting.test.ts` |
| **Token Rotation & Revocation** | Rotating refresh + immediate deactivation | Session ID (`sid`) + `token_version` (`tv`); refresh reuse revokes session; deactivation invalidates JWT immediately | `b10_signup.test.ts`, `single_company_rbac_audit.test.ts` |
| **2FA Support** | Optional TOTP + recovery codes | RFC 6238 TOTP (`/auth/2fa/setup|enable|disable`) with encrypted secrets & recovery codes | `single_company_rbac_audit.test.ts` |
| **Authorization (RBAC)** | Live DB permission enforcement | `requireAuth` + `requirePermission` + `RbacService.resolveEffectiveAuthContext` on REST & WebSockets | `single_company_rbac_audit.test.ts`, `test_tenancy_security.mjs` |
| **Anti-Escalation** | No self-escalation / Owner guard | Non-Owners cannot grant unheld permissions or assign Owner; last Owner protected; self-role edit blocked (`403`) | `single_company_rbac_audit.test.ts`, `test_tenancy_security.mjs` |
| **Audit Integrity** | Append-only immutable `audit_logs` | API rejects writes (`405`); PG `trg_audit_logs_immutable` + `REVOKE UPDATE, DELETE` from `insightloop_app`; secrets redacted | `single_company_rbac_audit.test.ts` |
| **Approval Enforcement** | Uniform approval rules | `ApprovalRulesService` enforced across direct REST invoices/reversals, AI Notebook & WhatsApp Admin Assistant | `single_company_rbac_audit.test.ts` |
| **Optimistic Concurrency** | Stale overwrite protection | `version` CAS checks (`409 STALE_WRITE_CONFLICT`) on bills, inventory, warehouses & workers; payment delete block | `single_company_rbac_audit.test.ts` |
| **PostgreSQL Isolation** | Defense-in-depth RLS | `FORCE ROW LEVEL SECURITY` scoped per `withTenantPgSession(companyUuid)` across domain & governance tables | `phase4_postgres_migration.test.ts`, `phase4_postgres_modules.test.ts` |
| **Observability Gate** | Metrics & detailed health gated | Bearer / `x-metrics-token` required for `/metrics` and `/health/detailed` | `root_and_metrics_auth.test.ts` |
| **Env & Secrets** | Production secrets & env parity | `assertRuntimeStartupInvariants`; 72-key parity verified across `.env.example` & `render-blueprint.yaml` | `check_render_env_parity.mjs` |

---

## 2. Production Secret Generation

```bash
# JWT Signing Key (256-bit+)
openssl rand -hex 32

# Metrics Token
openssl rand -hex 32

# First-Run Bootstrap Setup Token (unset/remove after initial Owner creation)
openssl rand -hex 24

# Meta WhatsApp Token Encryption Key (32+ chars)
openssl rand -hex 32
```

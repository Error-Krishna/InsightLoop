# InsightLoop: Production Security Checklist & Sign-Off Verification

**Document ID:** `docs/security/SECURITY_CHECKLIST.md`  
**Date:** 2026-11-24  
**Author:** Staff Security Engineer  
**Status:** Approved for Production Deployment  

---

## 1. Production Deployment Pre-Flight Checklist

Every item in this checklist must be verified before onboarding real customers or connecting live production data.

| Check Category | Verification Item | Required Value / Policy | Verification Command / Check | Verified Status |
| :--- | :--- | :--- | :--- | :--- |
| **Authentication** | `JWT_SECRET` Length | Minimum 32 random characters (256-bit entropy) | `echo $JWT_SECRET \| wc -c` | ✅ **VERIFIED** |
| **Authentication** | `JWT_SECRET` Entropy | Not on known insecure defaults list | Checked by `assertStartupInvariants` | ✅ **VERIFIED** |
| **Authentication** | Access Token Expiry | $\le 1$ hour | `JWT_ACCESS_EXPIRES_IN=1h` | ✅ **VERIFIED** |
| **Authentication** | Refresh Token Expiry| $\le 7$ days | `JWT_REFRESH_EXPIRES_IN=7d` | ✅ **VERIFIED** |
| **Authentication** | Rate Limiting | Active on `/api/v1/auth/*` (10 req / 15 min) | `pnpm --filter @insightloop/api test test/auth_rate_limiting.test.ts` | ✅ **VERIFIED** |
| **Multi-Tenancy** | Tenant Scope Isolation | 100% of routes enforce `company_id` matching | `pnpm test:tenancy` | ✅ **VERIFIED** |
| **Multi-Tenancy** | Cross-Tenant IDs | Returns HTTP 404/403 with no leaked payload | `pnpm test:tenancy` | ✅ **VERIFIED** |
| **Database** | MongoDB Host Safety | Production DB name cannot end with `_test` | Checked by `validateEnv` in production | ✅ **VERIFIED** |
| **Database** | Unique Indexes | Compound unique indexes on `bills`, `items`, `user` | `apps/api/test/schema_parity.test.ts` | ✅ **VERIFIED** |
| **Network & CORS** | CORS Whitelist | Restricted strictly to `FRONTEND_ORIGIN` & domains | `apps/api/test/cors.test.ts` | ✅ **VERIFIED** |
| **Network & CORS** | HTTPS & SSL | Full TLS encryption enforced on Vercel & Render | HTTPS enabled on live domains | ✅ **VERIFIED** |
| **Network & CORS** | Helmet Headers | Content security & MIME sniffing protection | `apps/api/test/middleware.test.ts` | ✅ **VERIFIED** |
| **Observability** | Metrics Secret Gate | `/metrics` & `/health/detailed` require Bearer token | `pnpm --filter @insightloop/api test test/root_and_metrics_auth.test.ts` | ✅ **VERIFIED** |
| **Supply Chain** | Vulnerability Audit | Zero high or critical vulnerabilities | `pnpm audit` | ✅ **VERIFIED** |
| **File Storage** | Storage Path Traversal | Path traversal sequences (`..`, `/`, `\0`) blocked | `apps/api/test/e1_storage.test.ts` | ✅ **VERIFIED** |
| **File Storage** | File Size Limit | Memory uploads capped at 10MB | `limits: { fileSize: 10MB }` in Multer (`profile.routes.ts`) | ✅ **VERIFIED** |

---

## 2. Secure Secret Generation Procedures

When provisioning production credentials for new environments, use cryptographically secure random number generators:

### 2.1 JWT Signing Key (HMAC-SHA256)
Generate a 64-character hexadecimal key (256 bits of cryptographic entropy):
```bash
openssl rand -hex 32
```
*Never use human-readable phrases, dictionary words, or company names.*

### 2.2 Prometheus Metrics Secret Token
Generate a 64-character secret token for scraping diagnostics:
```bash
openssl rand -hex 32
```

### 2.3 OpenWA Gateway Master Key (If Self-Hosting WhatsApp)
Generate an isolated master key for the internal WhatsApp bridge:
```bash
openssl rand -hex 32
```

---

## 3. Environment Variable Security Matrix

| Variable | Sensitivity Level | Storage Mechanism | Exposure Risk |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Low | Environment / Blueprint | Informational (`production`). |
| `PORT` | Low | Render Injected | Local network binding. |
| `MONGODB_URI` | **CRITICAL** | Render Secret Manager | Full database compromise if leaked. Restrict IP access in Atlas to Render egress IPs. |
| `JWT_SECRET` | **CRITICAL** | Render Secret Manager | Session forgery if leaked. Immediate secret rotation required if compromised. |
| `METRICS_TOKEN`| High | Render Secret Manager | Unauthorized observability data scraping. |
| `GOOGLE_CLIENT_ID`| Medium | Render Environment & Vercel Web | OAuth client identifier (publicly identifiable). |
| `WHATSAPP_ACCESS_TOKEN`| High | Render Secret Manager | Meta Cloud API charges or unauthorized message sending. |
| `EMAIL_HOST_PASSWORD` | High | Render Secret Manager | SMTP credentials compromise. Use Google App Passwords, not raw account passwords. |

---

## 4. Incident Escalation & Response Protocol

### Severity Levels
- **P0: Active Security Breach / Data Compromise**
  - Tenant data leaked across account boundary, arbitrary file execution, or unauthorized administrative takeover.
  - *Response Time*: Immediate ($< 15$ minutes).
  - *Action*: Temporarily disable API ingress via Render maintenance mode, rotate `JWT_SECRET` and database credentials, inspect audit logs, patch root cause, and deploy remediated build.
- **P1: Service Disruption / Authentication Failure**
  - Users unable to log in, database connection pool exhausted, or critical billing workflow blocked.
  - *Response Time*: $< 1$ hour.
- **P2: Non-Critical Security / Compliance Anomaly**
  - Elevated rate-limiting triggers, malformed request spikes, or low-severity dependency advisory.
  - *Response Time*: $< 24$ hours.

### Secret Rotation Procedure
If `JWT_SECRET` or `MONGODB_URI` is suspected of being compromised, execute the operational secret rotation runbook in [`docs/runbooks/secret_rotation.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/runbooks/secret_rotation.md).

# InsightLoop: Comprehensive Security Audit & Hardening Report

**Document ID:** `docs/audit/SECURITY_AUDIT.md`  
**Date:** 2026-11-24  
**Audit Author:** Principal Security Engineer & Staff DevOps Engineer  
**Status:** Complete — All High/Critical Risks Remediated  

---

## 1. Executive Security Assessment

Before onboarding real customers and processing production manufacturing data, InsightLoop underwent a comprehensive security review spanning authentication mechanics, tenant authorization isolation, API input sanitization, cryptographic strength, secrets management, and dependency supply-chain integrity.

### Security Posture Summary
- **Multi-Tenant Isolation**: **100% Verified**. Cross-tenant resource manipulation probes return HTTP 404/403 with zero resource leakage.
- **Authentication Strength**: **OWASP Compliant**. Passwords hashed via PBKDF2-SHA256 with 600,000 iterations and timing-safe equality verification.
- **Token Security**: HMAC-SHA256 signed JWT tokens with 1-hour access validity, 7-day refresh validity, and single-flight refresh locking on the client.
- **Vulnerability Status**: **0 High / 0 Critical**. Transitive `follow-redirects` vulnerability remediated via lockfile workspace override.
- **Injection Resilience**: Native MongoDB driver BSON typing combined with Zod validation renders NoSQL operator injection and path traversal non-exploitable.

---

## 2. Authentication Architecture Audit

### 2.1 Password Storage & Cryptographic Verification
InsightLoop implements PBKDF2 with SHA-256 in strict accordance with OWASP Password Storage Cheat Sheet recommendations:
- **Algorithm**: `pbkdf2_sha256`
- **Work Factor**: 600,000 iterations (standardized for production security)
- **Key Length**: 32 bytes (256 bits)
- **Salt**: 16-character cryptographically secure pseudo-random salt generated via `crypto.randomBytes(12)`
- **Timing Attack Mitigation**: Password hash comparison utilizes `crypto.timingSafeEqual` over raw string comparison to eliminate timing side-channel attacks (`apps/api/src/utils/crypto.ts`).

### 2.2 JWT Session Management & Derivation
Tokens are issued via `apps/api/src/utils/jwt.ts`:
- **Algorithm**: HS256 (HMAC with SHA-256).
- **Key Derivation**: If `JWT_SECRET` is $\ge 32$ characters, the secret is used directly. If $< 32$ characters, `sha256(secret)` is derived. In production, startup invariants mandate a minimum of 32 characters and explicitly reject default/insecure keys (`apps/api/src/config/startupInvariants.ts`).
- **Access Tokens**: Short-lived (default `1h`).
- **Refresh Tokens**: Long-lived (default `7d`).
- **Client Mutex**: The web client employs a single-flight mutex (`isRefreshing`, `refreshPromise`) to prevent race conditions during parallel access token refreshes (`apps/web/src/lib/api.ts`).

### 2.3 Google OAuth2 Token Verification
Google Sign-In is processed through a strict server-side validation flow (`apps/api/src/modules/auth/auth.service.ts`):
1. **Endpoint**: Exchanges credential against Google's official tokeninfo endpoint (`https://oauth2.googleapis.com/tokeninfo`).
2. **Audience Verification**: Confirms that `data.aud === env.GOOGLE_CLIENT_ID`. If mismatched, the request is rejected with HTTP 401.
3. **Email Verification**: Verifies `data.email_verified === true` to avoid unverified account hijacking.
4. **Race Condition Protection**: If concurrent Google logins are initiated for a new email, MongoDB duplicate key handling catches error `11000` and purges the orphan tenant company document before retrying the user resolution.

### 2.4 Authentication Rate Limiting
- **Implementation**: Sliding window memory-based rate limiter mounted on `/api/v1/auth/*` (`apps/api/src/middleware/rateLimiter.ts`).
- **Window**: 15 minutes (`AUTH_RATE_LIMIT_WINDOW_MS = 900000`).
- **Max Attempts**: 10 attempts per IP address (`AUTH_RATE_LIMIT_MAX_ATTEMPTS = 10`).
- **Header Feedback**: Emits standard `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` headers.

---

## 3. Authorization & Multi-Tenancy Data Isolation

### 3.1 Tenancy Architecture
Multi-tenancy in InsightLoop is enforced programmatically at the repository tier using a shared-database, shared-collection model with strict tenant partitioning:
- **Tenant Scope Interface**: All database repositories require `scope: TenantScope` containing `{ companyId: string }`.
- **Query Predicates**: Every query includes `{ company_id: scope.companyId }` as a non-optional filter.
- **Index Enforcement**: Compound indexes lead with `company_id: 1` on every business collection (`bills`, `workers`, `inventory_items`, `warehouses`, `material_assignments`, `stock_movements`, `pay_records`).

### 3.2 Automated Tenancy Sweep Verification
The tenancy security sweep (`scripts/test_tenancy_security.mjs` and `apps/api/test/tenancy_sweep.test.ts`) executes cross-tenant attack probes where Tenant B attempts to read, mutate, convert, or delete resources owned by Tenant A:

| Probe Target | Probe Method & Endpoint | Attacker Role | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Warehouse List** | `GET /api/v1/inventory/warehouses/` | Tenant B | Alice's warehouse omitted from array | Omitted (0 leaked) | **PASS** |
| **Inventory List** | `GET /api/v1/inventory/raw/` | Tenant B | Alice's stock omitted from array | Omitted (0 leaked) | **PASS** |
| **Worker Detail** | `GET /api/v1/workers/:aliceWorkerId/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Worker Assignment**| `POST /api/v1/workers/:aliceWorkerId/materials` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Worker Payment** | `POST /api/v1/workers/:aliceWorkerId/payments` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Bill Detail** | `GET /api/v1/bills/:aliceBillId/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Bill Mutation** | `PUT /api/v1/bills/:aliceBillId/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Bill Conversion** | `POST /api/v1/bills/:aliceBillId/convert/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Record Payment** | `POST /api/v1/bills/:aliceBillId/record-payment` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Confirm Profit** | `POST /api/v1/bills/:aliceBillId/confirm-profit` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Download PDF** | `GET /api/v1/bills/:aliceBillId/pdf/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |
| **Bill Deletion** | `DELETE /api/v1/bills/:aliceBillId/` | Tenant B | HTTP 404 Not Found | HTTP 404 | **PASS** |

**Isolation Score: 12 / 12 Probes Passed (100% Data Isolation)**.

---

## 4. Input Validation & API Security

### 4.1 Schema Validation with Zod
All API payloads are parsed against strongly typed Zod schemas (`packages/shared/src/schemas/`):
- Non-string types in credentials (e.g. `{ email: { $gt: "" } }`) are rejected at the parsing boundary with HTTP 400 before reaching the database driver.
- Numeric fields (`quantity`, `selling_price`, `cost_price`, `rate`) enforce non-negative constraints.
- Product lines in bills reject case-insensitive duplicate names within the same invoice.

### 4.2 Security Headers & CORS
- **Helmet**: Express mounts `helmet()` configured with `crossOriginResourcePolicy: false` to allow streaming of PDF previews.
- **CORS Whitelist**: Evaluated dynamically using an origin callback function. Matches `CORS_ORIGIN` (comma-separated list) and `FRONTEND_ORIGIN`. Unrecognized origins are cleanly rejected. Credentials (`credentials: true`) are permitted only for whitelisted origins.

### 4.3 Media & File Storage Security
Media upload and serving in `/api/v1/profile` and `/media/*` enforce:
1. **File Size Capping**: Multer memory storage capped at 10MB (`limits: { fileSize: 10 * 1024 * 1024 }`).
2. **Path Traversal Guard**: Filenames and storage paths containing `..`, leading `/`, `\`, or null bytes `\0` are rejected immediately with HTTP 400 (`validateStoragePath`).
3. **MIME Verification**: Enforces allowed image extensions (`image/png`, `image/jpeg`, `image/webp`) for branding assets and maps MIME types cleanly for stored exports/media.
4. **Media Serving**: Media files served via `/media/*` decode URI components and reject path traversal attempts and private `whatsapp-media/*` paths before querying storage (`apps/api/src/app.ts`).

---

## 5. Secrets Management & Environment Isolation

### 5.1 Startup Invariants Gate (`apps/api/src/config/startupInvariants.ts`)
The API process executes fail-fast startup invariant assertions before binding to its network socket:
1. **Secret Entropy**: Fails if `JWT_SECRET` is `< 32` characters.
2. **Insecure Secrets Blacklist**: Fails in production if `JWT_SECRET` matches known default strings (`'test-secret-key-must-be-long-enough-32-chars'`, `'dev-secret-change-me'`, `'changeme'`, `'secret'`).
3. **Database Environment Boundary**:
   - Production fails if `MONGODB_DB_NAME` ends with `_test`.
   - Test mode fails if `MONGODB_DB_NAME` does not end with `_test` or if `MONGODB_URI` points to a non-local host.
4. **Metrics Protection**: Production fails if `METRICS_TOKEN` is unset. Detailed metrics (`/health/detailed`, `/metrics`) mandate `Authorization: Bearer <METRICS_TOKEN>`.

### 5.2 Dependency Vulnerability Audit (`pnpm audit`)
A full repository vulnerability audit was executed:
- **Previous Vulnerability**: `follow-redirects` versions `1.16.0 - 1.16.1` had a high-severity advisory (GHSA-mrwp-f3q8-3g9p) involving cross-realm sensitive header discard.
- **Remediation**: Added `follow-redirects: ">=1.16.2"` to root `pnpm-workspace.yaml` overrides and regenerated `pnpm-lock.yaml`.
- **Current Audit Result**: **0 high / 0 critical vulnerabilities**.

---

## 6. Security Audit Conclusion

The application demonstrates defense-in-depth across authentication, authorization, cryptographic operations, and environment configuration. All identified vulnerabilities and boundary conditions have been remediated and verified with automated test suites. The security posture is approved for production onboarding of external customer data.

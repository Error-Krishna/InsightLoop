# Shiv Shambhu Jute ERP: Production Deployment Guide

**Document ID:** `docs/deployment/PRODUCTION_DEPLOYMENT.md`  
**Last Updated:** 2026-12-26

---

## 1. Target Topology

- **Backend API & WebSocket Server (`apps/api`)**: Deployed on Render (`render-blueprint.yaml`) or Docker (`apps/api/Dockerfile`, `docker-compose.yml`).
- **Frontend Private SPA (`apps/web`)**: Deployed as a static SPA on Vercel (`vercel.json`) or Cloudflare Pages (`VITE_API_BASE_URL`, `VITE_WS_BASE_URL`).
- **Database (`PostgreSQL 17`)**: Managed PostgreSQL 17 / Neon (`DATABASE_URL` + `DATABASE_URL_UNPOOLED`) with continuous PITR / scheduled backups enabled before go-live.
- **Optional Redis (`REDIS_URL`)**: For distributed cache & BullMQ workers; safely disabled by default (`QUEUE_ENABLED=false`).

---

## 2. Deployment Procedure

### Step 1: Verify Configuration & Pre-Flight Gates
```bash
pnpm build && pnpm typecheck && pnpm lint
node scripts/check_render_env_parity.mjs
node scripts/check_routed_page_tests.mjs
```

### Step 2: Backup & Database Migration (PostgreSQL 17)
1. Confirm managed PostgreSQL 17 PITR/snapshot backup is taken (see [`docs/database/BACKUP_AND_RECOVERY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/BACKUP_AND_RECOVERY.md)).
2. Apply Drizzle migrations using an admin/owner `DATABASE_URL_UNPOOLED`:
   ```bash
   DATABASE_URL="$PROD_DATABASE_URL" DATABASE_URL_UNPOOLED="$PROD_DATABASE_URL_UNPOOLED" \
     pnpm --filter @insightloop/api drizzle:migrate
   ```
3. **If upgrading an existing multi-company database**: run the dry-run & live data transformation script (`scripts/migration/single_company_transform.ts`) per [`docs/database/MIGRATION_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/MIGRATION_GUIDE.md) and confirm `unbalancedJournals: 0`.
4. **If fresh installation**: set `BOOTSTRAP_SETUP_TOKEN` in Render env before booting, then complete `/setup` immediately after deploy to create the Shiv Shambhu Jute Owner account.

### Step 3: Build & Deploy Services
- **Backend (Render)**:
  - Build: `pnpm install --frozen-lockfile && pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/api build`
  - Start: `node apps/api/dist/server.js`
  - Health Check: `/health` and `/api/v1/health/ready`
- **Frontend (Vercel / Static CDN)**:
  - Build: `pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/web build`
  - Output: `apps/web/dist`

### Step 4: Post-Deployment Verification
1. Verify health & readiness:
   ```bash
   curl -s https://<api-host>/health
   curl -s https://<api-host>/api/v1/health/ready
   ```
2. Verify `/api/v1/auth/setup/status` returns `initialized: true`, `company_name: "Shiv Shambhu Jute"`, `google_login_enabled: false`.
3. Verify `POST /api/v1/auth/signup` returns HTTP `403` (`PUBLIC_SIGNUP_DISABLED`).
4. Run smoke checks:
   ```bash
   SMOKE_TEST_IDENTIFIER="owner@..." SMOKE_TEST_PASSWORD="..." \
     node scripts/smoke_test.mjs https://<api-host>
   ```
5. Check Owner login, dashboard, bills/PDF generation, ledger reconciliation (`GET /api/v1/ledger/reconcile`), and WhatsApp connection status (`GET /api/v1/whatsapp/connection`).

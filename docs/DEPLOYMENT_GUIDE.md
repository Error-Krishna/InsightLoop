# InsightLoop: Zero-Cost (₹0) Free-Tier Deployment Guide

**Target Stack:** Cloudflare Pages Free (or Vercel Hobby) + Render Free Web Service + Neon Free PostgreSQL 17  
**Estimated Infrastructure Cost:** **₹0 / month** (No credit card required)  
**Important:** Do **not** deploy to production or migrate production data until reviewed and approved by the workspace owner.

---

## 1. Provision Free-Tier Infrastructure (Zero Billing / Zero Card)

1. **PostgreSQL 17 Database — Neon Free Tier:**
   - Create a project on Neon (`PostgreSQL 17`), select the region closest to users (e.g., AWS Singapore `ap-southeast-1` or Mumbai if available on plan).
   - Copy the **pooled** connection string (`...-pooler...neon.tech/insightloop?sslmode=require`) as `DATABASE_URL` (pooled endpoint) and the **direct** connection string (non-pooler) for running migrations.
2. **Backend API — Render Free Web Service:**
   - Import the GitHub repository (`render-blueprint.yaml` is pre-configured with `plan: free`, `DB_BACKEND=postgres`, `STORAGE_DRIVER=postgres`, `PG_POOL_MAX=10`, `WHATSAPP_ENABLED=false`).
   - Do **not** add paid plans, paid disks, or paid background workers.
3. **Frontend SPA — Cloudflare Pages Free (Recommended for commercial/production) or Vercel Hobby:**
   - Build command: `pnpm install --frozen-lockfile && pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/web build`
   - Output directory: `apps/web/dist`
   - Ensure SPA fallback rewrite (`/ -> /index.html`, already declared in `vercel.json`; Cloudflare Pages handles missing files to `/index.html` automatically when no `_redirects` excludes it — or create `200 /index.html`).
4. **Google OAuth Web Client ID (Optional / Free):**
   - In Google Cloud Console (free OAuth consent screen, zero billing needed), add your frontend domain (`https://<your-frontend-domain>`) to Authorized JavaScript Origins and set `GOOGLE_CLIENT_ID` (API) + `VITE_GOOGLE_CLIENT_ID` (Frontend).

---

## 2. Database Migration & First-Time Setup

Run Drizzle migrations once against your new Neon PostgreSQL database **before** accepting user traffic:

```bash
# Use the direct (non-pooled) Neon connection string for DDL migrations
DATABASE_URL="postgresql://USER:PASS@ep-direct.neon.tech/insightloop?sslmode=require" \
  pnpm --filter @insightloop/api drizzle:migrate
```

Verify tables (`companies`, `users`, `bills`, `inventory_items`, `storage_objects`, etc.) exist.

*(If migrating existing data from MongoDB instead of starting fresh, run `scripts/migration/migrate.ts` & `reconcile.ts` first — see `docs/modernisation/MIGRATION_RUNBOOK.md`.)*

---

## 3. Configure Secrets & Environment Variables

### Backend (Render Environment Variables)
Generate two independent 64-char hex secrets locally:
```bash
openssl rand -hex 32   # -> JWT_SECRET
openssl rand -hex 32   # -> METRICS_TOKEN
```
Set on Render (matching `apps/api/.env.example`):
- `NODE_ENV=production`
- `DATABASE_URL=<Neon pooled URL>`
- `DB_BACKEND=postgres`
- `STORAGE_DRIVER=postgres`
- `STORAGE_MAX_FILE_MB=5`
- `PG_POOL_MAX=10`
- `REDIS_URL=` *(empty for zero-Redis ₹0 launch)*
- `QUEUE_ENABLED=false`
- `RUN_EMBEDDED_WORKERS=false`
- `WHATSAPP_ENABLED=false`
- `JWT_SECRET=<generated 64-char hex>`
- `METRICS_TOKEN=<generated 64-char hex>`
- `CORS_ORIGIN=https://<your-frontend-domain>`
- `FRONTEND_ORIGIN=https://<your-frontend-domain>`
- `GOOGLE_CLIENT_ID=<your-google-oauth-client-id>`

### Frontend (Cloudflare Pages / Vercel Environment Variables — Public Only)
Match `apps/web/.env.example`:
- `VITE_API_BASE_URL=https://<your-render-api>.onrender.com/api/v1`
- `VITE_WS_BASE_URL=wss://<your-render-api>.onrender.com`
- `VITE_GOOGLE_CLIENT_ID=<your-google-oauth-client-id>`

---

## 4. Post-Deploy Smoke Checklist

1. `GET https://<api>/api/v1/health/ready` returns `200` with `{"status":"ready","checks":{"mongodb":"disabled","postgresql":"up"}}`.
2. Open frontend, register a new user + company (`/signup`), create a bill, download invoice PDF, upload a `<5 MB` company logo in Profile, and confirm the logo reloads after page refresh.
3. Confirm WhatsApp controls display **In Development** badges and stay disabled safely without error toasts.
4. Schedule periodic manual `pg_dump` backups before code/schema releases (`pg_dump "$DATABASE_URL" > backup_$(date +%F).sql`).

# InsightLoop: Environment & Secrets Management Specification

**Last Updated:** 2026-12-23  
**Validation Entrypoint:** `apps/api/src/config/env.ts` (`validateEnv`) & `apps/api/src/config/startupInvariants.ts`  
**Parity Audit Script:** `node scripts/check_render_env_parity.mjs`

---

## 1. Strict Separation Guarantees

1. **Frontend vs Backend Split:**
   - **Frontend (`apps/web/.env.example`):** Only `VITE_*` variables (`VITE_API_BASE_URL`, `VITE_WS_BASE_URL`, `VITE_GOOGLE_CLIENT_ID`). Every `VITE_*` variable is compiled statically into public browser JS.
   - **Never place** `DATABASE_URL`, `JWT_SECRET`, `METRICS_TOKEN`, `REDIS_URL`, `EMAIL_HOST_PASSWORD`, `AI_API_KEY`, `AWS_SECRET_ACCESS_KEY`, or `META_APP_SECRET` inside `apps/web` env files.
   - **Backend (`apps/api/.env.example`):** Holds database credentials, signing secrets, rate-limit settings, storage driver, and optional integrations validated strictly at Node process startup (`assertPostgresStartupInvariants`).
2. **Git & Secret Leakage Protection:**
   - `.gitignore` explicitly blocks `.env`, `.env.local`, `.env.*.local`, `*.env`, `.env.development*`, `.env.staging*`, `.env.production*`, `.env.test.local`, `client_secret_*.json`, and migration checkpoint files under `scripts/migration/`.
   - Every `.env.example` file contains **placeholder tokens only** (`REPLACE_WITH_*`, `YOUR_*`).
   - Structured Pino logger (`apps/api/src/utils/logger.ts`) and error handler (`errorHandler.ts`) do not dump raw env objects or secrets to API responses or logs.

---

## 2. Environment Profiles (Local / Test / Staging / Production)

| Variable | Local Development | Automated Testing (`NODE_ENV=test` / `VITEST`) | Staging (Free Tier) | Production (Free Tier) | Visibility |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NODE_ENV` | `development` | `test` | `production` | `production` | Backend |
| `PORT` / `HOST` | `4000` / `127.0.0.1` | Ephemeral / `127.0.0.1` | `10000` / `0.0.0.0` | `10000` / `0.0.0.0` | Backend |
| `DB_BACKEND` | `postgres` (default) | `mongo` (legacy unit) or `postgres` (PG suite) | `postgres` | `postgres` | Backend |
| `DATABASE_URL` | `postgresql://postgres:...@127.0.0.1:5432/insightloop` | `..._test` (must be local & end in `_test`) | Neon Staging Pooler URL | Neon Prod Pooler URL (**never `_test`**) | **PRIVATE SECRET** |
| `PG_POOL_MAX` | `10` | `10` | `10` | `10` | Backend |
| `STORAGE_DRIVER` | `postgres` | `postgres` or `gridfs` | `postgres` | `postgres` | Backend |
| `STORAGE_MAX_FILE_MB` | `5` | `5` | `5` | `5` | Backend |
| `JWT_SECRET` | Random 32+ char dev secret | Test default allowed only in non-prod | Unique random 32+ char secret | Unique random 32+ char secret | **PRIVATE SECRET** |
| `METRICS_TOKEN` | Random 32+ char dev token | Test token | Unique random 32+ char secret | Unique random 32+ char secret | **PRIVATE SECRET** |
| `CORS_ORIGIN` | `http://localhost:5173` | `http://localhost:5173` | Exact staging SPA origin | Exact production SPA origin | Public Config |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | `http://localhost:5173` | Staging SPA origin | Production SPA origin | Public Config |
| `GOOGLE_CLIENT_ID` | Dev OAuth Web Client ID | `mock-google-client-id` | Google OAuth Web Client ID | Google OAuth Web Client ID | Public ID |
| `REDIS_URL` | Optional (`""` or local Redis) | Optional (`redis://127.0.0.1:6379`) | Optional (`""` on ₹0 or Upstash TLS) | Optional (`""` on ₹0 or Upstash TLS) | **PRIVATE SECRET** |
| `QUEUE_ENABLED` | `false` | `false` (`true` in Phase 3 tests) | `false` | `false` | Backend |
| `RUN_EMBEDDED_WORKERS` | `false` | `false` | `false` | `false` | Backend |
| `AI_PROVIDER` / `AI_API_KEY` | `none` / `""` | `none` / mock executor | `none` or Gemini free key | `none` or Gemini key | `AI_API_KEY` **SECRET** |
| `WHATSAPP_ENABLED` | `false` | `false` (explicitly tested) | `false` (In Development) | `false` (In Development) | Backend |
| `VITE_API_BASE_URL` | `/api/v1` (Vite proxy) | `/api/v1` | `https://<staging-api>/api/v1` | `https://<prod-api>/api/v1` | **PUBLIC (Browser)** |
| `VITE_WS_BASE_URL` | `ws://127.0.0.1:4000` | `""` | `wss://<staging-api>` | `wss://<prod-api>` | **PUBLIC (Browser)** |
| `VITE_GOOGLE_CLIENT_ID` | Matches `GOOGLE_CLIENT_ID` | `""` | Matches backend `GOOGLE_CLIENT_ID` | Matches backend `GOOGLE_CLIENT_ID` | **PUBLIC (Browser)** |

---

## 3. Startup Validation Rules (`validateEnv` + `assertRuntimeStartupInvariants`)

When `apps/api/dist/server.js` boots with `NODE_ENV=production`:
1. Fails fast (`exit 1`) with clear human-readable diagnostics if **any** of these are missing:
   - `DATABASE_URL` (when `DB_BACKEND=postgres` or `dual_shadow`)
   - `JWT_SECRET` (must also be `>= 32` chars and not in `KNOWN_INSECURE_SECRETS`)
   - `CORS_ORIGIN`
   - `GOOGLE_CLIENT_ID`
   - `METRICS_TOKEN`
2. Refuses boot if a production database name ends in `_test` (prevents accidental test-DB attachment).
3. Verifies PostgreSQL connectivity (`SELECT 1`) and required migrated schema tables (`companies`, `users`, `bills`, `inventory_items`, `storage_objects`), directing operators to run `pnpm --filter @insightloop/api drizzle:migrate` if missing.
4. In automated tests (`NODE_ENV=test` / `VITEST`), refuses any non-local PG or Mongo host or database name not ending in `_test`.

---

## 4. Generating Safe Secrets

```bash
# Generate unique 64-char hex values for JWT_SECRET and METRICS_TOKEN
openssl rand -hex 32
openssl rand -hex 32
```

Store generated secrets **only** in:
- Local untracked `.env` inside `apps/api/` (never committed)
- Render Dashboard -> Environment -> Secret Variables (`sync: false` in `render-blueprint.yaml`)
- Cloudflare Pages / Vercel Project Settings -> Environment Variables (strictly `VITE_*` public vars only)

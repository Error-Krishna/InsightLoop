# Shiv Shambhu Jute ERP: Environment Configuration & Variables Matrix

**Document ID:** `docs/deployment/ENVIRONMENT_CONFIGURATION.md`  
**Last Updated:** 2026-12-26

---

## 1. Environment Variable Parity

All **72 backend environment keys** declared in [`render-blueprint.yaml`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/render-blueprint.yaml) match [`.env.example`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/.env.example) 1:1 (verified automatically by `node scripts/check_render_env_parity.mjs`) and are validated at boot by [`apps/api/src/config/env.ts`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/apps/api/src/config/env.ts).

---

## 2. Core & Single-Company Security Variables

| Variable | Required in Prod | Default / Recommended Value | Purpose |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | **Yes** | `production` | Runtime environment (`production` enforces strict secret/CORS checks) |
| `PORT` / `HOST` | **Yes** / No | `10000` / `0.0.0.0` | API listen port and bind interface |
| `APP_TIME_ZONE` | No | `Asia/Kolkata` | Canonical business timezone for reporting, invoicing, and audit timestamps |
| `DATABASE_URL` | **Yes** | Managed PostgreSQL 17 URI | Primary database connection (`insightloop_app` or runtime DB role; cannot end in `_test`) |
| `DATABASE_URL_UNPOOLED` | Migrations | Direct PG URI | Used by `drizzle-kit` schema migrations (`0005` trigger & grants) |
| `DB_BACKEND` | **Yes** | `postgres` | Runtime storage engine (`postgres` primary) |
| `PG_POOL_MAX` | No | `10` | PostgreSQL connection pool size |
| `JWT_SECRET` | **Yes** | 64-hex random string | Cryptographic HMAC signing key (insecure defaults crash startup in `production`) |
| `JWT_ACCESS_EXPIRES_IN` | No | `1h` | Access JWT expiry |
| `JWT_REFRESH_EXPIRES_IN` | No | `7d` | Refresh JWT expiry (rotated on every refresh via `user_sessions`) |
| `CORS_ORIGIN` | **Yes** | Exact web SPA origin | Comma-separated allowed origins |
| `FRONTEND_ORIGIN` | Recommended | Public web SPA URL | Appended to CORS and root redirect |
| `METRICS_TOKEN` | **Yes** | 64-hex random string | Required secret header (`x-metrics-token` / Bearer) for `/metrics` & `/health/detailed` |
| `BOOTSTRAP_SETUP_TOKEN` | Strongly Recommended | Random setup token | Protects `/api/v1/auth/setup/bootstrap` before first Owner creation (unset after init) |
| `AUTH_ALLOW_GOOGLE_LOGIN` | No | `false` | Keeps Google Sign-In disabled by default; when `true`, only pre-provisioned active internal accounts may sign in |
| `GOOGLE_CLIENT_ID` | If Google enabled | `""` | Google OAuth client ID (required in prod when `AUTH_ALLOW_GOOGLE_LOGIN=true`) |
| `AUTH_MAX_FAILED_ATTEMPTS` | No | `5` | Default failed login threshold before account lockout (`3..20`) |
| `AUTH_LOCKOUT_MINUTES` | No | `15` | Account lockout duration in minutes (`1..1440`) |
| `AUTH_RATE_LIMIT_WINDOW_MS` | No | `900000` | Auth route rate-limit window (15 min) |
| `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | No | `10` | Per-IP auth endpoint cap per window |
| `REHASH_PASSWORDS_ON_LOGIN` | No | `true` | Transparently upgrades legacy `pbkdf2_sha256` hashes to Argon2id on login |
| `ARGON2_MEMORY_COST` / `TIME` / `PARALLELISM` | No | `19456` / `2` / `1` | OWASP Argon2id password hashing parameters |

---

## 3. Storage, Cache, WhatsApp & AI Variables

| Group | Key Variables | Default / Notes |
| :--- | :--- | :--- |
| **Media Storage** | `STORAGE_DRIVER`, `STORAGE_MAX_FILE_MB`, `S3_BUCKET_NAME`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `STORAGE_DRIVER=postgres` stores assets in PostgreSQL (`5` MB default cap); set `STORAGE_DRIVER=s3` for Cloudflare R2 / AWS S3 |
| **Redis & Queues** | `REDIS_URL`, `DASHBOARD_CACHE_TTL_SEC`, `QUEUE_ENABLED`, `RUN_EMBEDDED_WORKERS`, `QUEUE_JOB_ATTEMPTS` | `QUEUE_ENABLED=false` falls back safely to inline execution when Redis is omitted |
| **WhatsApp Meta Cloud** | `WHATSAPP_ENABLED`, `WHATSAPP_PROVIDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_API_VERSION`, `WHATSAPP_BILL_TEMPLATE_NAME`, `WHATSAPP_BILL_TEMPLATE_LANGUAGE`, `WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR`, `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION`, `META_WEBHOOK_VERIFY_TOKEN`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_TOKEN_ENCRYPTION_KEY`, `WHATSAPP_MEDIA_MAX_MB`, `WHATSAPP_RETENTION_DAYS` | Supports embedded/manual WhatsApp connection, coexistence, encrypted tokens, webhook HMAC verification, and 180d retention |
| **AI & Notifications** | `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USE_TLS`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`, `ADMIN_EMAIL` | Powers AI Notebook / WhatsApp extraction and SMTP notifications |

---

## 4. Frontend Build Variables (`apps/web/.env.example`)

- `VITE_API_BASE_URL`: Backend REST base URL (e.g. `https://<api-host>/api/v1`)
- `VITE_WS_BASE_URL`: Backend WebSocket base URL (e.g. `wss://<api-host>`)
- `VITE_GOOGLE_CLIENT_ID`: Optional when `AUTH_ALLOW_GOOGLE_LOGIN=true` (omitted/unused when Google auth is disabled)

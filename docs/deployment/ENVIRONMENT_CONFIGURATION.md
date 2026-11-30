# InsightLoop: Environment Configuration & Variables Matrix

**Document ID:** `docs/deployment/ENVIRONMENT_CONFIGURATION.md`  
**Date:** 2026-11-24  
**Author:** DevOps Engineer & Cloud Architect  
**Status:** Complete  

---

## 1. Environment Variable Specifications

InsightLoop strictly validates environment variables using Zod (`apps/api/src/config/env.ts`). All 45 keys in `render-blueprint.yaml` match `.env.example` exactly (enforced by `scripts/check_render_env_parity.mjs`).

| Key | Required in Prod | Default Value | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | **YES** | `development` | Deployment mode: `production`, `development`, or `test`. |
| `PORT` | **YES** | `10000` | Port bound by Express server (injected by Render). |
| `HOST` | No | `0.0.0.0` | IP binding address. |
| `TRUST_PROXY` | No | `1` | Enables reverse-proxy IP detection behind Render / Cloudflare. |
| `APP_TIME_ZONE` | No | `UTC` | Server time zone reference. |
| `MONGODB_URI` | **YES** | None in prod | MongoDB connection string (Atlas URI). Cannot end in `_test`. |
| `MONGODB_DB_NAME` | **YES** | None in prod | Production database name (e.g. `InsightLoop`). |
| `JWT_SECRET` | **YES** | None in prod | Min 32-character HMAC secret. Insecure defaults rejected in prod. |
| `JWT_ACCESS_EXPIRES_IN` | No | `1h` | Access token lifespan (e.g. `1h`, `15m`). |
| `JWT_REFRESH_EXPIRES_IN`| No | `7d` | Refresh token lifespan (e.g. `7d`, `30d`). |
| `REDIS_URL` | No | `""` | Optional Redis URL for distributed caching/pubsub. |
| `CORS_ORIGIN` | **YES** | None in prod | Comma-separated allowed origins (e.g. `https://insightloop.vercel.app`). |
| `FRONTEND_ORIGIN` | No | `""` | Public frontend URL. Automatically added to CORS and `/` redirect. |
| `GOOGLE_CLIENT_ID`| **YES** | None in prod | Google OAuth 2.0 Client ID for Google Sign-In button and verification. |
| `GOOGLE_TOKENINFO_URL`| No | `https://oauth2.googleapis.com/tokeninfo` | Google token verification endpoint. |
| `METRICS_TOKEN` | **YES** | None in prod | Secret Bearer token required to access `/health/detailed` and `/metrics`. |
| `AUTH_RATE_LIMIT_WINDOW_MS` | No | `900000` | Rate limiter window in ms (15 minutes). |
| `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | No | `10` | Maximum login attempts per IP within rate window. |
| `STORAGE_DRIVER` | No | `gridfs` | File storage provider: `gridfs` (default), `s3`, or `local`. |
| `UPLOAD_DIR` | No | `./uploads` | Local directory used if `STORAGE_DRIVER=local`. |
| `MAX_FILE_SIZE_MB` | No | `10` | Upload file size limit in megabytes. |
| `S3_BUCKET_NAME` | Optional | `""` | AWS S3 bucket name if using S3 storage. |
| `AWS_REGION` | Optional | `ap-south-1` | AWS Region for S3 storage. |
| `AWS_ACCESS_KEY_ID` | Optional | `""` | AWS Access Key ID. |
| `AWS_SECRET_ACCESS_KEY` | Optional | `""` | AWS Secret Access Key. |
| `WHATSAPP_ENABLED` | No | Auto-derived | `true` if Meta or OpenWA credentials configured. |
| `WHATSAPP_PROVIDER`| No | `meta` | WhatsApp driver: `meta` (official Cloud API) or `openwa`. |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | `""` | Meta Cloud API Phone Number ID. |
| `WHATSAPP_ACCESS_TOKEN` | Optional | `""` | Meta Cloud API System User Access Token. |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Optional | `""` | Meta WhatsApp Business Account ID. |
| `WHATSAPP_API_VERSION` | No | `v21.0` | Meta Graph API version. |
| `WHATSAPP_BILL_TEMPLATE_NAME` | No | `bill_share` | Registered template name in WhatsApp Business Manager. |
| `WHATSAPP_BILL_TEMPLATE_LANGUAGE` | No | `en_US` | WhatsApp template language code. |
| `OPENWA_API_KEY` | Optional | `""` | Master API key for OpenWA bridge. |
| `OPENWA_BASE_URL` | No | `http://localhost:2785` | Internal HTTP address of OpenWA gateway. |
| `EMAIL_HOST` | No | `smtp.gmail.com` | SMTP host for contact notification emails. |
| `EMAIL_PORT` | No | `587` | SMTP port (587 for TLS, 465 for SSL). |
| `EMAIL_USE_TLS` | No | `true` | STARTTLS toggle. |
| `EMAIL_HOST_USER` | Optional | `""` | SMTP username / sender email. |
| `EMAIL_HOST_PASSWORD` | Optional | `""` | SMTP password or Google App Password. |
| `DEFAULT_FROM_EMAIL` | No | `noreply@insightloop.io` | Default From address for emails. |
| `ADMIN_EMAIL` | No | `admin@insightloop.io` | Destination address for contact form submissions. |
| `SERVE_STATIC` | No | `false` | When `true`, Node serves `apps/web/dist` directly. |
| `REHASH_PASSWORDS_ON_LOGIN` | No | `false` | Rehashes legacy algorithms to PBKDF2 upon successful login. |

---

## 2. Frontend Build Environment Variables (`apps/web/.env.example`)

The React application on Vercel requires the following public variables injected at build time:
- `VITE_API_BASE_URL`: `https://insightloop.onrender.com/api/v1`
- `VITE_WS_BASE_URL`: `wss://insightloop.onrender.com`
- `VITE_GOOGLE_CLIENT_ID`: `572736622320-3mtp1g63p07t1karnjo4df2nt3s6kmko.apps.googleusercontent.com`

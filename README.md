# InsightLoop

InsightLoop is a modern, high-performance SaaS platform built for make-to-order manufacturers and artisans. It provides real-time operational visibility across inventory, worker material assignments and wages, automated invoicing (with custom PDFKit PDF generation and WhatsApp bill sharing), live dashboard analytics with WebSocket updates, AI assistant query parsing, and CSV data ingestion.

The project is structured as a TypeScript Turborepo monorepo:
- **`apps/api`**: Node.js 22 LTS & Express 4.21 API (native MongoDB v6 driver, Zod validation, Pino logging, WebSockets, Nodemailer, PDFKit).
- **`apps/web`**: React 19 Single Page Application (Vite 6, Tailwind CSS, Recharts, Lucide React, Sonner, TanStack Query).
- **`packages/shared`**: Shared TypeScript business logic, Zod validation schemas, and financial math calculations (Banker's rounding, grand totals, wage balances, profit margins).
- **`docs/`**: Production engineering manuals, architectural audits, deployment runbooks, and operational guides.

---

## 1. Live Deployment & Architecture

| Tier | Host / Provider | Production URL | Notes |
| :--- | :--- | :--- | :--- |
| **Frontend Web App** | Vercel Edge CDN | [`https://insightloop.vercel.app`](https://insightloop.vercel.app) | React 19 SPA, HTTPS, automated branch deployments |
| **Backend REST API** | Render Web Service | [`https://insightloop.onrender.com`](https://insightloop.onrender.com) | Node.js 22 runtime, Health check at `/health` |
| **Primary Database** | MongoDB Atlas | Replica Set (`ap-south-1`) | MongoDB 7.0+, TLS 1.3, automated continuous daily backups |
| **State & Cache** | Redis / Memory | Port `6379` | Token blacklist, sliding-window rate limiting |

```mermaid
graph TD
    Client([Manufacturer / Artisan Web Client]) -->|HTTPS / WSS| Vercel[Vercel CDN - React 19 SPA]
    Vercel -->|REST API Requests| Render[Render Web Service - Node.js 22 API]
    Vercel -->|Live Dashboard/Chat WSS| Render
    Render -->|Tenant-Scoped Queries| Atlas[(MongoDB Atlas 7.0+ Replica Set)]
    Render -->|Token Revocation & Rate Limit| Redis[(Redis 7.x / Memory Fallback)]
    Render -->|Invoice PDFs| GridFS[(GridFS Storage)]
    Render -->|WhatsApp Billing Links| MetaWS[Meta Cloud WhatsApp API / wa.me]
```

---

## 2. Quick Start (Local Development)

### Prerequisites
- **Node.js**: v22.x LTS (`.nvmrc` specifies `22`)
- **pnpm**: v11.x (managed via Corepack: `corepack enable`)
- **MongoDB**: MongoDB 7.0+ instance running locally on `127.0.0.1:27017` (or via Docker Compose)
- **Redis**: Redis 7.x (optional; defaults to in-memory store if omitted)

### Setup & Local Execution
```bash
# 1. Enable pnpm via Corepack
corepack enable
pnpm --version

# 2. Install workspace dependencies
pnpm install --frozen-lockfile

# 3. Start local MongoDB & Redis via Docker Compose
docker compose up -d

# 4. Seed development database with deterministic test fixtures
pnpm tsx scripts/seed.ts mongodb://localhost:27017/InsightLoop_dev

# 5. Build all packages in the Turborepo monorepo
pnpm build

# 6. Start development servers (API on http://localhost:4000, Web on http://localhost:5173)
pnpm dev
```

---

## 3. Automated Testing & Verification Gates

InsightLoop maintains a comprehensive multi-tiered verification pipeline:

```bash
# Run all workspace test suites (API unit/integration + Web component tests)
pnpm test

# Run TypeScript typechecking across all workspace packages
pnpm typecheck

# Run ESLint across all workspace packages
pnpm lint

# Run contract parity suite against recorded snapshots
pnpm test:contracts

# Run multi-tenant security isolation audit
pnpm test:tenancy

# Run chaos engineering & hostile input resilience probes
pnpm test:chaos

# Run end-to-end Make-to-Order lifecycle flow
node scripts/e2e_order_flow.mjs

# Run architectural wiring & silent-error gates
node scripts/check_wiring.mjs
node scripts/check_silent_errors.mjs
node scripts/check_dependencies_and_dead_code.mjs
node scripts/check_render_env_parity.mjs
node scripts/check_routed_page_tests.mjs
```

---

## 4. Engineering Documentation Index

The complete documentation suite is organized by functional domain under [`docs/`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/):

### Audits & Production Certification
- **Production Readiness Report**: [`docs/audit/PRODUCTION_READINESS_REPORT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/audit/PRODUCTION_READINESS_REPORT.md)
- **Initial Architecture Audit**: [`docs/audit/INITIAL_ARCHITECTURE_AUDIT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/audit/INITIAL_ARCHITECTURE_AUDIT.md)
- **Functional Audit**: [`docs/audit/FUNCTIONAL_AUDIT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/audit/FUNCTIONAL_AUDIT.md)
- **Security Audit**: [`docs/audit/SECURITY_AUDIT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/audit/SECURITY_AUDIT.md)
- **Security Checklist**: [`docs/security/SECURITY_CHECKLIST.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/security/SECURITY_CHECKLIST.md)

### Database & Data Integrity
- **Database Architecture**: [`docs/database/DATABASE_ARCHITECTURE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/DATABASE_ARCHITECTURE.md)
- **Migration Guide**: [`docs/database/MIGRATION_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/MIGRATION_GUIDE.md)
- **Backup & Recovery**: [`docs/database/BACKUP_AND_RECOVERY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/database/BACKUP_AND_RECOVERY.md)

### System Design & Scalability
- **System Architecture**: [`docs/architecture/SYSTEM_ARCHITECTURE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/architecture/SYSTEM_ARCHITECTURE.md)
- **Scalability & Reliability**: [`docs/architecture/SCALABILITY_AND_RELIABILITY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/architecture/SCALABILITY_AND_RELIABILITY.md)
- **Data Flow Specifications**: [`docs/architecture/DATA_FLOW.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/architecture/DATA_FLOW.md)

### Automated Testing
- **Testing Strategy**: [`docs/testing/TESTING_STRATEGY.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/testing/TESTING_STRATEGY.md)
- **Test Execution Guide**: [`docs/testing/TEST_EXECUTION_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/testing/TEST_EXECUTION_GUIDE.md)

### Production Deployment
- **Production Deployment Guide**: [`docs/deployment/PRODUCTION_DEPLOYMENT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/deployment/PRODUCTION_DEPLOYMENT.md)
- **Environment Configuration**: [`docs/deployment/ENVIRONMENT_CONFIGURATION.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/deployment/ENVIRONMENT_CONFIGURATION.md)
- **Rollback Procedure**: [`docs/deployment/ROLLBACK_PROCEDURE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/deployment/ROLLBACK_PROCEDURE.md)

### Product Operations & Customer Onboarding
- **First Customer Onboarding**: [`docs/product/FIRST_CUSTOMER_ONBOARDING.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/product/FIRST_CUSTOMER_ONBOARDING.md)
- **User Guide**: [`docs/product/USER_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/product/USER_GUIDE.md)
- **Troubleshooting Manual**: [`docs/product/TROUBLESHOOTING.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/product/TROUBLESHOOTING.md)

### Operations & Incident Response
- **Checkpoint Report (WhatsApp & AI Business Notebook)**: [`docs/CHECKPOINT_WHATSAPP_AI_NOTEBOOK_REPORT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/CHECKPOINT_WHATSAPP_AI_NOTEBOOK_REPORT.md)
- **WhatsApp Implementation Audit (M0)**: [`docs/WHATSAPP_AI_IMPLEMENTATION_AUDIT.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/WHATSAPP_AI_IMPLEMENTATION_AUDIT.md)
- **WhatsApp Coexistence & AI Runbook**: [`docs/operations/WHATSAPP_COEXISTENCE_AND_RUNBOOK.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/operations/WHATSAPP_COEXISTENCE_AND_RUNBOOK.md)
- **Monitoring & Logging**: [`docs/operations/MONITORING_AND_LOGGING.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/operations/MONITORING_AND_LOGGING.md)
- **Incident Response Plan**: [`docs/operations/INCIDENT_RESPONSE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/operations/INCIDENT_RESPONSE.md)
- **Maintenance Guide**: [`docs/operations/MAINTENANCE_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/operations/MAINTENANCE_GUIDE.md)

---

## 5. Production Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `NODE_ENV` | **YES** | Target environment (`production`). |
| `PORT` | **YES** | HTTP listen port (injected by Render, defaults to `4000`). |
| `MONGODB_URI` | **YES** | MongoDB connection URI (`mongodb+srv://...`). |
| `MONGODB_DB_NAME` | **YES** | Production database name (`InsightLoop`). |
| `JWT_SECRET` | **YES** | Minimum 32-character secret key for JWT HMAC signing. |
| `CORS_ORIGIN` | **YES** | Allowed CORS origins (`https://insightloop.vercel.app`). |
| `FRONTEND_ORIGIN` | **YES** | Public frontend base URL for redirects and links. |
| `GOOGLE_CLIENT_ID`| **YES** | Google OAuth2 Client ID for Google Single Sign-On. |
| `METRICS_TOKEN` | **YES** | Bearer token required for `/health/detailed` and `/metrics`. |
| `STORAGE_DRIVER` | Optional | File storage engine: `gridfs` (default) or `s3`. |
| `REDIS_URL` | Optional | External Redis connection URI for cross-pod state. |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | Meta Cloud WhatsApp phone number ID. |
| `WHATSAPP_ACCESS_TOKEN` | Optional | Meta Cloud WhatsApp bearer access token. |
| `EMAIL_HOST` | Optional | SMTP mail host (e.g. `smtp.gmail.com`). |
| `EMAIL_PORT` | Optional | SMTP mail port (`587`). |
| `EMAIL_HOST_USER` | Optional | SMTP username / sender email. |
| `EMAIL_HOST_PASSWORD` | Optional | SMTP application password. |

---

## 6. License

Proprietary — All rights reserved. InsightLoop Engineering.

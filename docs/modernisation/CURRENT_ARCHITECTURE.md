# InsightLoop: Current Architecture Baseline (Phase 0)

**Status:** TESTED / HISTORICAL BASELINE (`ab5d2347dc865efddf489199ce6b9e3860b78470`; Replaced by Modernised Architecture in `TARGET_ARCHITECTURE.md`)  
**Scope:** Monorepo (`packages/shared`, `apps/api`, `apps/web`), Deployment Blueprints, Security & Quality Gates  

---

## 1. Monorepo Package Topology

| Package | Path | Role | Key Dependencies |
| :--- | :--- | :--- | :--- |
| `@insightloop/shared` | `packages/shared/` | Zod request/domain schemas, banker's rounding math (`math.ts`), phone normalization (`phone.ts`), constants (`constants.ts`) | `zod` `^4.3.6` |
| `@insightloop/api` | `apps/api/` | Express REST API, `ws` WebSocket gateway, MongoDB repositories, PDFKit generator, Meta/OpenWA adapters, LLM client | `express` `^4.21.2`, `mongodb` `^6.15.0`, `ioredis` `^5.6.1`, `pdfkit`, `ws`, `jsonwebtoken`, `pino` |
| `@insightloop/web` | `apps/web/` | React 19 SPA, Tailwind CSS v4, Recharts dashboards, Axios HTTP client, WebSocket consumer | `react` `19.3.0`, `react-router-dom`, `axios`, `recharts`, `lucide-react`, `sonner` |
| `@insightloop/tsconfig` | `packages/tsconfig/` | Strict shared TypeScript configuration (`strict: true`) | `typescript` |
| `@insightloop/eslint-config` | `packages/eslint-config/` | Shared ESLint rules including security plugin checks | `eslint` |

---

## 2. Backend Architecture (`apps/api/src/`)

### 2.1 Entrypoint & Middleware Pipeline (`apps/api/src/server.ts`, `apps/api/src/app.ts`)
1. `bootstrap()` connects MongoDB (`connectMongo()`), connects optional Redis (`connectRedis()`), runs `assertStartupInvariants()`, initializes HTTP server + WebSocket gateway (`setupWebSocketGateway(server)`), sets graceful `SIGTERM`/`SIGINT` handlers, and binds `HOST:PORT` (default `0.0.0.0:8000`).
2. Express pipeline in `createApp()`:
   - `app.set('trust proxy', 1)`
   - Raw-body capture inside `express.json({ limit: '50mb', verify })` for Meta HMAC-SHA256 webhook signature validation (`X-Hub-Signature-256`) on `/api/v1/webhooks/whatsapp`
   - `helmet` security headers & CORS allowlist (`CORS_ORIGIN`, `FRONTEND_ORIGIN`)
   - `requestIdMiddleware` (`apps/api/src/middleware/requestId.ts`) + `requestTimingMiddleware` (`apps/api/src/middleware/requestTiming.ts`)
   - Public health/metrics endpoints (`/`, `/health`, `/health/detailed`, `/metrics`, `/api/v1/health/*`), Legacy `/contact` & `/api/v1/contact`, static and GridFS media `/media/*`, and `/api/v1/*` domain routers
   - Centralized `errorHandler` (`apps/api/src/middleware/errorHandler.ts`) translating domain `AppError` subclasses, Zod errors, JSON parse errors, and Mongo duplicate key errors (`11000`).

### 2.2 Domain Modules (`apps/api/src/modules/`)

| Module | Directory | Responsibility |
| :--- | :--- | :--- |
| **Auth** | `apps/api/src/modules/auth/` | Email/password signup & login, refresh token rotation, Google OAuth tokeninfo verification (`googleLogin`) |
| **Profile & Settings** | `apps/api/src/modules/profile/` | Company profile read/update, `workspace_settings` feature flags (`realtime_dashboard_refresh`, `jwt_session_authentication`, `ai_assistant_enabled`, `inventory_workspace_mode`) |
| **Inventory** | `apps/api/src/modules/inventory/` | Warehouses CRUD, raw materials & finished goods CRUD, semi-finished assignment tracking, warehouse summaries, immutable `stock_movements` history |
| **Workers & Payroll** | `apps/api/src/modules/workers/` | Workers CRUD, raw material assignments to bills/lines (`in_progress` production batches, raw issues, completion/cancellation), wage `pay_records`, partial/full payments |
| **Bills & Order Lifecycle** | `apps/api/src/modules/bills/` | Kacha & Pakka bill creation (`legacy` vs `order_first`), bill conversion, PDFKit bill download, customer payment recording, transportation/misc costs, shipments, profit preview & confirmation/reopen, WhatsApp bill share |
| **Dashboard & Exports** | `apps/api/src/modules/dashboard/` | Financial KPIs, revenue/expense 6-month series, profit trends, worker payout metrics, top workers ranking, CSV report exports (`bills`, `inventory`, `workers`, `profit-loss`) |
| **WhatsApp & Inbox** | `apps/api/src/modules/whatsapp/` | Tenant WhatsApp channel connection (Meta Cloud API & OpenWA), HMAC webhook verification & message ingestion, conversation/contact inbox, outbound messaging & local/GridFS media proxying |
| **AI Intelligence** | `apps/api/src/modules/ai-intelligence/`, `apps/api/src/modules/ai/` | OpenAI/Gemini structured classification & order/payment extraction (`llm.client.ts`), fuzzy entity resolution (`entityResolver.service.ts`), conversational ERP query assistant (`/api/v1/ai/command`) |
| **AI Business Notebook** | `apps/api/src/modules/notebook/` | Free-form business notes saved as `business_notes`, AI interpretation pipeline (`classifyIntent` + `extractEntities`), retry endpoint, proposal generation |
| **Approvals Center** | `apps/api/src/modules/approvals/` | Human-in-the-loop review queue (`business_action_proposals`), edit before approval, transactional execution into ERP (`businessActionExecutor.service.ts`), immutable audit logs (`business_action_logs`, `business_action_executions`) |
| **Double-Entry Ledger** | `apps/api/src/modules/ledger/` | Automated balanced `financial_journal_entries` posting (bill creation, bill payment, worker payout, expense), ledger reconciliation (`SUM(debits) == SUM(credits)`), reversing journal groups |
| **Storage** | `apps/api/src/modules/storage/` | `GridFSStorageDriver` on `app_media` bucket; placeholder `S3StorageDriver` currently extending/delegating to GridFS |
| **Contact & Health** | `apps/api/src/modules/contact/`, `apps/api/src/modules/health/` | Marketing contact form submission + optional SMTP notification, liveness/readiness/detailed health + Prometheus exposition |

### 2.3 WebSocket Gateway (`apps/api/src/ws/gateway.ts`)
Three WebSocket endpoints share one `WebSocketServer` (`noServer: true` upgrade handler):
- `/ws/dashboard/:companyId/`: Emits full dashboard snapshot on initial auth and on domain updates.
- `/ws/ai/:companyId/`: Bidirectional AI command execution and assistant session status.
- `/ws/whatsapp/:companyId/`: Real-time WhatsApp inbox message and proposal notifications.
Authentication supports `Sec-WebSocket-Protocol` subprotocol token (`bearer.<jwt>`), `Authorization` header, or first-frame JSON `{ type: 'authenticate', token }`, with strict JWT `company_id` vs URL `:companyId` tenant verification (`4003` close on mismatch) and `maxPayload` limits.

---

## 3. Frontend Architecture (`apps/web/src/`)

- **Routing (`apps/web/src/App.tsx`)**: React Router `<BrowserRouter>` wrapping `ErrorBoundary` and `<Suspense fallback={<RouteFallback />}>`. Public routes (`/`, `/login`, `/signup`) and authenticated routes under `<ProtectedRoute>` + `<DashboardLayout>`.
- **Networking (`apps/web/src/lib/api.ts`)**: Single Axios instance with `baseURL` from `VITE_API_BASE_URL` (default `/api/v1`), trailing-slash normalization (preserves empty path normalization safely via `ensureTrailingSlash`), request `Authorization` header injection, and single-flight 401 refresh lock (`isRefreshing` / `refreshQueue`).
- **Auth State (`apps/web/src/lib/auth.ts`)**: Stores `access_token`, `refresh_token`, and serialized `user` object in `localStorage`.
- **WebSocket Clients (`apps/web/src/lib/ws.ts`)**: `DashboardWsClient` and `AiWsClient` (plus generic WebSocket helpers) using exponential backoff reconnects and first-message JWT auth fallback alongside subprotocol negotiation.
- **State Management Pattern**: Currently 100% component-local `useState` + `useEffect` fetching; no query cache or request deduplication exists yet.

---

## 4. Deployment & Infrastructure Configuration

- **Render API (`render-blueprint.yaml`)**: Node 22 service (`plan: standard`), health check `/health`, 55 declared environment variables validated to match `.env.example` via `scripts/check_render_env_parity.mjs`. Note: historical baseline measurements in `docs/migration/evidence/perf_live.txt` reflect earlier Render Free tier cold-start behaviour (~26–43s) and remote Atlas roundtrips; current blueprint specifies `plan: standard`, while root `render-blueprint.yaml` configuration and `ap-south-1` database proximity remains essential.
- **Vercel SPA (`apps/web/vercel.json`, `vercel.json`)**: Vite static build with SPA catch-all rewrite.
- **Docker Compose (`docker-compose.yml`)**: Runs local `mongo:7.0` with replica set initialization, `api` (`apps/api/Dockerfile`), and `web` (`apps/web/Dockerfile` nginx unprivileged container on port 8080). Currently lacks `redis` and `postgres` services and separate worker container.

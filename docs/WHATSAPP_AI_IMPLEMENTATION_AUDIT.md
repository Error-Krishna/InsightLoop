# InsightLoop — M0 Implementation Audit: WhatsApp Integration & AI Business Notebook

**Audit Date:** 2026-12-02  
**Branch:** `feature/whatsapp-ai-business-notebook`  
**Verified Baseline Commit:** `a7bcd897d507c168830a8c458394caed23e61087` (merged `feature/order-first-workflow` @ `fca1715f4a16e6cd9a3a067cb17a4ba3af726a02` into `main`, matching `origin/main` and `origin/feature/whatsapp-ai-business-notebook`)  
**Remote:** `https://github.com/Error-Krishna/InsightLoop.git`  
**Authoritative Spec:** `InsightLoop_WhatsApp_AI_Business_Notebook_Source_of_Truth.pdf` (Version 1.0, 02 December 2026)  
**Scope:** Milestone M0 audit only — zero application code, schema, dependency, or environment mutations performed.

---

## 1. Current Repository Architecture (Verified Against Source Code)

### 1.1 Workspace & Monorepo Layout
- **Package manager / build orchestrator:** `pnpm@11.25.0` workspaces + `turbo` (`^2.4.4`), configured in `package.json`, `pnpm-workspace.yaml`, and `turbo.json`.
- **Packages & Apps:**
  - `packages/shared/` (`@insightloop/shared`) — Zod validation schemas (`packages/shared/src/schemas/`), shared enums/constants (`packages/shared/src/constants.ts`), and exact `decimal.js` / banker's rounding (`roundPy`, `roundCurrency`, `calculateBillTotals`, `calculateBillDerived`, `calculateSuggestedProfit`, `getAssignmentCommittedQuantity`, `getAssignmentProducedQuantity`) in `packages/shared/src/math.ts`.
  - `apps/api/` (`@insightloop/api`) — Node.js 22 + TypeScript + Express (`^4.21.2`), native `mongodb` driver (`^6.13.0`, no Mongoose), native `ws` (`^8.18.1`, no Socket.IO), optional `ioredis` (`^5.6.0`), `pdfkit` (`^0.20.2`), `nodemailer`, `pino`, `multer`. Follows a 4-tier domain-module layout (`*.routes.ts` -> `*.controller.ts` -> `*.service.ts` -> `*.repository.ts`).
  - `apps/web/` (`@insightloop/web`) — React 19, React Router 7 (`apps/web/src/App.tsx`), Vite 6, Tailwind v4, Axios (`apps/web/src/lib/api.ts`), custom `WebSocketClient` (`apps/web/src/lib/ws.ts`), Recharts, Lucide icons, Sonner toasts.
  - `packages/eslint-config/` & `packages/tsconfig/` — Shared lint and TypeScript configs.

### 1.2 Backend Modules & Collections
Registered Express routers in `apps/api/src/app.ts`:
- `health` (`apps/api/src/modules/health/`) — `/health`, `/health/detailed`, `/metrics`, `/api/v1/health/*`, `/api/v1/metrics`.
- `auth` (`apps/api/src/modules/auth/`) — `/api/v1/auth/*` (`login`, `signup`, `refresh`, `google`). Collections: `user`, `company`.
- `profile` (`apps/api/src/modules/profile/`) — `/api/v1/profile`, `/api/v1/profile/settings`.
- `inventory` (`apps/api/src/modules/inventory/`) — `/api/v1/inventory/*` (`warehouses`, `raw`, `finished`, `semi-finished/live`, `movements`, `warehouse-summary`). Collections: `inventory_items`, `warehouses`, `stock_movements`, `counters`.
- `workers` (`apps/api/src/modules/workers/`) — `/api/v1/workers/*` (worker CRUD, `material_assignments` lifecycle with batches/raw issues/complete/cancel, `pay_records` create/partial payment/mark-paid). Collections: `workers`, `material_assignments`, `pay_records`.
- `bills` (`apps/api/src/modules/bills/`) — `/api/v1/bills/*` (kacha/pakka CRUD, convert, record-payment, profit preview/confirm/reopen, transportation/misc costs, shipments, assignments, PDF, share-whatsapp). Collections: `bills`, `counters`.
- `dashboard` (`apps/api/src/modules/dashboard/`) — `/api/v1/dashboard/*` (`overview`, `summary`, `rev-exp`, `profit-trends`, `workers`, `top-workers`, `export/:type`).
- `insights` (`apps/api/src/modules/insights/`) — `/api/v1/insights/*` (statistical sales spike/ranking analysis). Collection: `insights`.
- `upload` (`apps/api/src/modules/upload/`) — `/api/v1/upload/*` (`manual`, `csv`) + `StorageService` (`apps/api/src/modules/upload/storage.service.ts`). Collections: `business_data`, `financial_summaries`, plus GridFS bucket `app_media` (`app_media.files`, `app_media.chunks`).
- `ai` (`apps/api/src/modules/ai/`) — `/api/v1/ai/config`, `/api/v1/ai/command`.
- `contact` (`apps/api/src/modules/contact/`) — `/api/v1/contact`, `/contact`. Collection: `contact_message`.
- Media streaming route: `GET /media/*` directly in `apps/api/src/app.ts`.
- WebSocket gateway: `apps/api/src/ws/gateway.ts` (`/ws/dashboard/:company_id/` and `/ws/ai-assistant/`).

### 1.3 Frontend Routes & Structure
Defined in `apps/web/src/App.tsx` with lazy loading and `ProtectedRoute` + `DashboardLayout` (`apps/web/src/features/dashboard/DashboardLayout.tsx`):
- Public: `/`, `/login`, `/signup`
- Protected: `/dashboard`, `/bills/kacha`, `/bills/pakka`, `/bills/order/:id`, `/inventory/finished`, `/inventory/semi-finished`, `/inventory/raw`, `/inventory/warehouses`, `/insights`, `/workers`, `/upload`, `/ai-assistant`, `/profile`, `/settings`.

### 1.4 Infrastructure & CI Gates
- **Docker Compose (`docker-compose.yml`):** Single-node `mongo:7.0` (without `--replSet`) and `redis:7.2-alpine`, both with healthchecks.
- **Deployment Blueprints:** `render-blueprint.yaml` (API on Render, `STORAGE_DRIVER=gridfs`, optional `REDIS_URL`), `vercel.json` (SPA on Vercel), `apps/api/Dockerfile`, `apps/web/Dockerfile`.
- **CI (`.github/workflows/ci.yml`) & Static Gates (`scripts/`):**
  - `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm audit --audit-level=high`
  - `scripts/check_wiring.mjs` (route reciprocity, `docs/migration/public-api-surface.md` check, WS event reciprocity, env var parity across `env.ts` / `.env.example` / `render-blueprint.yaml` / `vercel.json`, routed page test coverage)
  - `scripts/check_silent_errors.mjs` (zero raw `console.*` in `apps/api/src`, zero `TODO`/`FIXME`, documented catch blocks)
  - `scripts/check_citations.mjs` (validates file paths in `docs/` markdown files)
  - `scripts/check_no_python.mjs`, `scripts/check_doc_shape.mjs`, `scripts/e2e_order_flow.mjs`, `scripts/run_contract_suite.mjs`

---

## 2. Capability Audit Matrix (Existing vs. Spec)

| Spec Area | Status | Verified Reality in Codebase |
| :--- | :--- | :--- |
| **Monorepo, Express, Native MongoDB, React/Vite, `ws`** | **Already implemented** | Exact match (`apps/api/`, `apps/web/`, `packages/shared/`). |
| **Order-first workflow & bills** | **Already implemented** | Embedded in `bills` collection via `BillsService` (`apps/api/src/modules/bills/bills.service.ts`) and `calculateBillDerived` (`packages/shared/src/math.ts`). No separate `orders` collection. |
| **Bill PDF generation (PDFKit)** | **Already implemented** | `BillPdfService.renderBillPdf` (`apps/api/src/modules/bills/pdf.service.ts`) and `GET /api/v1/bills/:id/pdf` work and are verified by `apps/api/test/pdf_parity.test.ts`. |
| **Outbound bill WhatsApp dispatch** | **Partially implemented** | `WhatsAppService.shareBillPdf` (`apps/api/src/modules/bills/whatsapp.service.ts`) + `POST /api/v1/bills/:id/share-whatsapp` sends PDFs via `meta` (global env vars, `v21.0`, template `bill_share`) or `openwa`. Does **not** persist messages, link to conversations, store provider message IDs/statuses, allow recipient confirmation UI beyond buyer phone, or support per-company credentials. |
| **Meta WhatsApp connection & Coexistence** | **Not implemented** | Global env vars only (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_BUSINESS_ACCOUNT_ID`). No `whatsapp_connections` collection, no encrypted token storage, no Embedded Signup / Coexistence flow, no `/settings/integrations/whatsapp` route. |
| **Meta Webhooks (GET verify, POST signature, inbound)** | **Not implemented** | Zero webhook endpoints, zero raw-body capture for `X-Hub-Signature-256`, zero event/message deduplication or persistence. |
| **WhatsApp Inbox, Contacts, Conversations, Messages** | **Not implemented** | No `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages`, or `whatsapp_webhook_events` collections. No separate `customers` or `suppliers` collections exist (customer phone lives only inside `bills.buyer.phone`). |
| **Inbound Media Download & Private Access** | **Partially implemented** | `StorageService` (`apps/api/src/modules/upload/storage.service.ts`) provides GridFS (`app_media`). However, `GET /media/*` in `apps/api/src/app.ts` is **unauthenticated and public** (`Cache-Control: public, max-age=86400`), which cannot safely serve private WhatsApp customer media. |
| **AI Provider / LLM & Structured Outputs** | **Not implemented** | `apps/api/src/modules/ai/ai.service.ts` is strictly deterministic keyword matching (navigate, CSV export, 3 analytics queries). Zero LLM SDKs (`openai`, `@google/genai`, `@anthropic-ai/sdk`) are installed. |
| **AI Order Intelligence & Multi-message Drafts** | **Not implemented** | No message classifier, no order extractor, no entity resolver, no draft linking. |
| **AI Business Notebook & Immutable Notes** | **Not implemented** | No `business_notes` collection, no `/ai-notebook` route, no WhatsApp owner note command handling. |
| **Unified Approval Engine & Audit Logs** | **Not implemented** | No `business_action_proposals`, `business_action_logs`, `/approvals` route, or role-based owner/admin permission checks (`user` documents have no `role` field). |
| **Append-Only Double-Entry Financial Ledger** | **Not implemented** | No accounting ledger or chart of accounts exists. Only `stock_movements` (physical inventory), embedded `bills.payments`, `bills.transportation_costs`, `bills.misc_costs`, and `pay_records` exist. |
| **Worker Payments & Customer Receipts** | **Already implemented (with gaps vs. spec)** | `BillsService.recordPayment` pushes `{ amount, date, notes }` onto `bills.payments`. `WorkersService` supports flat/piece-rate `pay_records`, partial payments, and `markPaymentPaid`. **No customer advance liability** or **worker advance** concept exists yet. |
| **Supplier / Purchase / Expense / Reminder Subsystems** | **Not implemented** | No `suppliers` collection or purchase order workflow exists (raw items are added directly in `inventory_items`). No standalone `expenses` collection (only per-bill `transportation_costs`/`misc_costs`) and no `reminders` subsystem exist. |
| **Background Queue Infrastructure** | **Partially implemented / Requires investigation** | `ioredis` (`^5.6.0`) is wired optionally in `apps/api/src/db/redis.ts`, and `docker-compose.yml` defines Redis, but **BullMQ is not installed** and no worker process/queue exists. |
| **WebSocket Realtime Gateway** | **Already implemented (extensible)** | Native `ws` gateway (`apps/api/src/ws/gateway.ts`) supports `/ws/dashboard/:company_id/` and `/ws/ai-assistant/` using in-process `wsEvents` (`EventEmitter`). No WhatsApp/proposal/approval events yet. |

---

## 3. Existing Features That Can Be Reused

1. **Bill PDF Rendering (`apps/api/src/modules/bills/pdf.service.ts`):** `BillPdfService.renderBillPdf(bill, company)` and `BillsService.getBillPdf(scope, id)` generate PDFKit buffers directly without altering bill totals or status. Reuse directly in M2 outbound invoice delivery.
2. **Phone Normalization (`apps/api/src/modules/bills/whatsapp.service.ts`):** `normalizePhoneNumber` (handles 10-digit, `0`-prefixed 11-digit, `91`-prefixed 12-digit Indian numbers). Should be promoted to `packages/shared/` and extended carefully for E.164 handling without breaking existing unit tests in `apps/api/test/whatsapp_mock.test.ts`.
3. **Existing Business Domain Services (Execution Targets for M6):**
   - Orders/Bills: `BillsService.createBill`, `BillsService.updateBill`, `BillsService.convertToPakka`, `BillsService.recordPayment`, `BillsService.addTransportationCost`, `BillsService.addMiscCost` (`apps/api/src/modules/bills/bills.service.ts`).
   - Workers/Payroll: `WorkersService.createPayment`, `WorkersService.recordPartialPayment`, `WorkersService.markPaymentPaid` (`apps/api/src/modules/workers/workers.service.ts`).
4. **Precision Financial Math (`packages/shared/src/math.ts`):** `floatToExactDecimal`, `roundPy`, `roundCurrency`, `calculateBillTotals`, `calculateBillDerived`. Reuse for all financial calculations and ledger debit/credit balancing.
5. **Tenant Scope & Auth (`apps/api/src/middleware/auth.ts`, `apps/api/src/types/tenant.ts`, `apps/api/src/utils/jwt.ts`):** `requireAuth` injects `req.companyId` from verified JWT `company_id`, never trusting client-supplied tenant IDs.
6. **Storage Abstraction (`apps/api/src/modules/upload/storage.service.ts`):** `GridFSStorageDriver` in `StorageService` can store private WhatsApp media if paired with a new authenticated, company-scoped download route.
7. **WebSocket Gateway & Client (`apps/api/src/ws/gateway.ts`, `apps/web/src/lib/ws.ts`):** Authenticated company-scoped `ws` pattern and exponential-backoff `WebSocketClient`.
8. **Pino Logger, Error Envelope & Validation (`apps/api/src/utils/logger.ts`, `apps/api/src/utils/errors.ts`, `apps/api/src/middleware/validate.ts`, `apps/api/src/middleware/errorHandler.ts`):** Standardized `AppError` subclasses (`ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `BadGatewayError`) and Zod validation middleware.
9. **Company Workspace Settings (`apps/api/src/modules/profile/profile.service.ts`):** `company.workspace_settings` already stores per-company boolean feature flags (`realtime_dashboard_refresh`, `ai_assistant_enabled`, etc.), providing an existing pattern for per-company feature enablement.

---

## 4. Detailed Status of Existing WhatsApp Integration

- **Current implementation:** `apps/api/src/modules/bills/whatsapp.service.ts` + `BillsController.shareWhatsApp` (`POST /api/v1/bills/:id/share-whatsapp`).
- **Provider selection (`apps/api/src/config/env.ts`):**
  - `validateEnv()` inspects `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN`. If both are non-empty and not placeholders (`REPLACE_WITH_*`), `isMetaConfigured = true`.
  - If `WHATSAPP_PROVIDER` is unset/empty, it defaults to `'meta'` when `isMetaConfigured` is true, else `'openwa'`.
  - If `WHATSAPP_ENABLED` is unset/empty, it defaults to `isMetaConfigured`.
  - Note: `WhatsAppService.shareBillPdf()` checks `env.WHATSAPP_PROVIDER` and provider-specific credentials, **not** `env.WHATSAPP_ENABLED`.
- **Meta Cloud API path:** Hardcoded global `env.WHATSAPP_PHONE_NUMBER_ID`, `env.WHATSAPP_ACCESS_TOKEN`, `env.WHATSAPP_API_VERSION` (`v21.0`), `env.WHATSAPP_BILL_TEMPLATE_NAME` (`bill_share`), `env.WHATSAPP_BILL_TEMPLATE_LANGUAGE` (`en_US`), `env.WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR` (`false`). Uploads PDF via multipart `FormData` to `/${apiVersion}/${phoneNumberId}/media` then sends a template message to `/${apiVersion}/${phoneNumberId}/messages`.
- **OpenWA path:** Calls `${OPENWA_BASE_URL}/api/sessions` with `x-api-key: OPENWA_API_KEY`, selects `'ready'` session, and posts base64 document to `/api/sessions/${id}/messages/send-document` (`chatId: ${phone}@c.us`).
- **Frontend UI:**
  - `apps/web/src/features/bills/OrderDetailPage.tsx` and `apps/web/src/features/bills/BillManager.tsx` call `POST /bills/${bill.id}/share-whatsapp/` with no body (relying solely on `bill.buyer?.phone`) and show a toast on completion.
- **Gaps relative to PDF:**
  1. Inbound support: **None** (outbound PDF only).
  2. Per-company connection storage: **None** (global env credentials only).
  3. Recipient override/selection UI & confirmation modal: `BillsController.shareWhatsApp` accepts `{ phone?: string }` in body, but UI neither prompts for confirmation nor allows picking/editing phone before send.
  4. Persistence & status reconciliation: Send does not record a `whatsapp_messages` document, `providerMessageId`, correlation ID, or link to bill/conversation.
  5. Route mismatch: Existing route is `POST /api/v1/bills/:id/share-whatsapp`, whereas PDF proposes `POST /api/v1/bills/:billId/whatsapp`.
  6. Note on local branch `feature/openwa-docker` (`8bbab52`): An older unmerged local branch from 2026-10-18 exists with OpenWA compose/status route experiments, separate from the verified `main`/`fca1715` baseline.

---

## 5. Missing Components Required by the PDF

1. **Meta Connection & Provider Adapter Layer (M1):**
   - Provider adapter interface isolating Meta Cloud API (`sendText`, `sendDocument`, `uploadMedia`, `downloadMedia`, `parseWebhook`, `verifySignature`, `mapStatus`) while preserving OpenWA compatibility.
   - `whatsapp_connections` collection with AES-256-GCM encrypted token storage (`META_TOKEN_ENCRYPTION_KEY`), connection state machine (`NOT_CONNECTED`, `PENDING_SETUP`, `CONNECTED`, `DEGRADED`, `REAUTH_REQUIRED`, `DISCONNECTING`, `DISCONNECTED`), and onboarding mode (`cloud_api`, `coexistence`, `manual_pilot`).
   - Meta Webhook routes (`GET /api/v1/webhooks/whatsapp` challenge verification; `POST /api/v1/webhooks/whatsapp` raw-body `X-Hub-Signature-256` constant-time HMAC verification, `phone_number_id` -> `company_id` tenant resolution, unknown-number quarantine, `whatsapp_webhook_events` deduplication).
   - Connection API endpoints (`GET /api/v1/whatsapp/connection`, `POST /api/v1/whatsapp/connect`, `POST /api/v1/whatsapp/disconnect`) and `/settings/integrations/whatsapp` page.
2. **Outbound Invoice Delivery Tracking & UI Confirmation (M2):**
   - Recipient validation/selection modal on bill detail (`apps/web/src/features/bills/OrderDetailPage.tsx`) and persistence of send intent, correlation ID, provider message ID, status (`queued`/`sent`/`delivered`/`read`/`failed`), and bill/conversation link.
3. **WhatsApp Inbox, Contacts & Authenticated Media (M3):**
   - `whatsapp_contacts`, `whatsapp_conversations`, `whatsapp_messages` collections + indexes.
   - Inbox APIs (`GET /api/v1/whatsapp/conversations`, `GET /api/v1/whatsapp/conversations/:id/messages`, `POST /api/v1/whatsapp/messages`) and service-window/template checks.
   - Private media download from Meta and authenticated, company-scoped serving (fixing `/media/*` public exposure for WhatsApp attachments).
   - Frontend `/whatsapp` and `/whatsapp/:conversationId` pages + customer context panel + WebSocket events.
4. **AI Provider Integration & Order Intelligence (M4):**
   - Server-side LLM client with strict Zod structured output validation, prompt-injection isolation, and outage/retry handling.
   - `messageClassifier` (9 intents: `ORDER_INTENT`, `PRODUCT_ENQUIRY`, `INVOICE_REQUEST`, `PAYMENT_NOTIFICATION`, `DELIVERY_ENQUIRY`, `COMPLAINT_OR_RETURN`, `GENERAL`, `NOTE_COMMAND`, `UNKNOWN`).
   - `orderExtractor`, `entityResolver` (server-side matching of customers from `bills.buyer`/`whatsapp_contacts` and products from `inventory_items`), and multi-message draft linking.
5. **AI Business Notebook (M5):**
   - Immutable `business_notes` collection; website (`/ai-notebook`) and owner-authenticated WhatsApp command intake (`NOTE_COMMAND` with explicit prefix/command).
   - `notebookInterpreter` supporting allowlisted intents (`RECEIVE_PAYMENT`, `WORKER_PAYMENT`, `FINANCIAL_SETTLEMENT`, `RECORD_PURCHASE`, `RECORD_EXPENSE`, `UPDATE_RECEIVABLE`, `UPDATE_PAYABLE`, `CREATE_REMINDER`, `ADD_NOTE`, `UNKNOWN`), including multi-event splitting (e.g., the ₹5,000 client-to-worker transfer case).
6. **Unified Approval Engine, Audit Logs & Append-Only Financial Ledger (M6):**
   - `business_action_proposals` state machine (`DRAFT`, `NEEDS_CLARIFICATION`, `PENDING_APPROVAL`, `APPROVED`, `EXECUTING`, `EXECUTED`, `REJECTED`, `EXECUTION_FAILED`, `SUPERSEDED`, `EXPIRED`) with versioned edits, compare-and-set execution lock, idempotency key (`company_id + proposal_id + action_id`), and durable execution saga.
   - `business_action_logs` (immutable audit trail) and `financial_journal_entries` (append-only double-entry journal using `Decimal` / `roundPy`, balanced debit/credit per `journal_group_id`, reversal support, reconciliation with `bills.payments` and `pay_records`).
   - `businessActionExecutor` allowlisted handlers calling existing `BillsService` / `WorkersService`.
   - Frontend `/approvals` center and role/authorization enforcement.
7. **Production Readiness & Operations (M7):**
   - Per-company feature flags, rate limits on send/AI/approval/webhook endpoints, Prometheus metrics without PII, retention policies, and owner onboarding/Coexistence documentation.

---

## 6. Files Likely to Require Changes & New Modules Required

### 6.1 Existing Files Likely Requiring Changes (by Milestone)
- **Shared (`packages/shared/src/`):**
  - `packages/shared/src/constants.ts` — Add connection states, message directions/intents, proposal statuses, action codes, ledger account/event types, and WebSocket event constants.
  - `packages/shared/src/index.ts` — Export new schemas, phone normalization helper, and constants.
  - `packages/shared/src/schemas/profile.ts` — Add optional per-company feature flags (e.g. `whatsapp_inbox_enabled`, `ai_notebook_enabled`) if stored in `workspace_settings`.
- **Backend (`apps/api/src/`):**
  - `apps/api/src/config/env.ts` — Add server-side `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION`, `META_WEBHOOK_VERIFY_TOKEN`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_TOKEN_ENCRYPTION_KEY`, and LLM provider env vars + feature flag defaults.
  - `apps/api/src/app.ts` — Capture raw request body for `POST /api/v1/webhooks/whatsapp` (preserving `express.json()` everywhere else), mount new routers (`whatsapp`, `webhooks`, `business-notes`, `business-actions`, `ledger`), and add company-scoped media route (keeping existing `/media/*` compatible or securing private prefixes).
  - `apps/api/src/db/mongo.ts` — Add additive indexes for all new collections in `ensureIndexes()`.
  - `apps/api/src/modules/bills/whatsapp.service.ts` — Refactor to delegate to the new provider adapter while keeping `WhatsAppService.shareBillPdf`, `normalizePhoneNumber`, and existing error classes (`WhatsAppNotConfigured`, `OpenWANotConfigured`, etc.) backward-compatible.
  - `apps/api/src/modules/bills/bills.routes.ts` & `apps/api/src/modules/bills/bills.controller.ts` & `apps/api/src/modules/bills/bills.service.ts` — Support `POST /api/v1/bills/:id/whatsapp` (alias/successor alongside existing `/share-whatsapp`), recipient override, and message persistence hook.
  - `apps/api/src/ws/gateway.ts` — Add company-scoped WhatsApp inbox / proposal / approval real-time broadcast events.
  - `apps/api/src/modules/auth/auth.repository.ts` & `apps/api/src/utils/jwt.ts` — Add optional `role` support if multi-user RBAC is enabled (see Section 12).
  - `apps/api/src/modules/health/health.service.ts` — Expose queue/webhook health metrics safely.
- **Frontend (`apps/web/src/`):**
  - `apps/web/src/App.tsx` — Add lazy routes: `/whatsapp`, `/whatsapp/:conversationId`, `/ai-notebook`, `/approvals`, `/settings/integrations/whatsapp`.
  - `apps/web/src/features/dashboard/DashboardLayout.tsx` — Add sidebar navigation links (gated by company feature flags / capability).
  - `apps/web/src/features/bills/OrderDetailPage.tsx` — Add recipient confirmation/selection dialog for Send via WhatsApp and delivery status indicator.
  - `apps/web/src/features/settings/SettingsPage.tsx` — Link to WhatsApp integration setup (`/settings/integrations/whatsapp`).
- **Config / Docs / CI:**
  - `.env.example`, `render-blueprint.yaml`, `docs/migration/public-api-surface.md`, `apps/api/package.json` (if adding LLM SDK or `bullmq`).

### 6.2 New Modules & Files Required (Planned Structure)
- **Shared:** `packages/shared/src/schemas/` (`whatsapp.ts`, `notebook.ts`, `approvals.ts`, `ledger.ts`) and `phone.ts` inside `packages/shared/src/`.
- **Backend Modules (`apps/api/src/modules/`):**
  - `apps/api/src/modules/whatsapp/` — Meta Cloud adapter, OpenWA adapter wrapper, token encryption utility (`aes-256-gcm`), connection service/repo, webhook controller/service, message ingestion/dedup service, conversation/contact repo, media proxy/download service, routes.
  - `apps/api/src/modules/ai-intelligence/` (or extending `apps/api/src/modules/ai/`) — LLM provider client, `messageClassifier`, `orderExtractor`, `notebookInterpreter`, `entityResolver`.
  - `apps/api/src/modules/notebook/` — `business_notes` routes/controller/service/repo.
  - `apps/api/src/modules/approvals/` — `business_action_proposals` & `business_action_logs` routes/controller/service/repo + allowlisted `businessActionExecutor`.
  - `apps/api/src/modules/ledger/` — `financial_journal_entries` service/repo/reconciliation.
- **Frontend Features (`apps/web/src/features/`):**
  - `apps/web/src/features/whatsapp/` (Inbox, ConversationDetail, ContextPanel, OrderProposalCard, WhatsAppIntegrationSettingsPage)
  - `apps/web/src/features/notebook/` (AiNotebookPage)
  - `apps/web/src/features/approvals/` (ApprovalsCenterPage)

---

## 7. Database Migration & Compatibility Considerations

1. **Native Driver & Schema Version:** `apps/api/src/config/startupInvariants.ts` checks `schema_migrations` (`EXPECTED_SCHEMA_VERSION = 1`) and calls `ensureIndexes(db)` (`apps/api/src/db/mongo.ts`) on every startup. All new collections and indexes should be added additively so existing collections (`user`, `company`, `bills`, `workers`, `material_assignments`, `pay_records`, `inventory_items`, `stock_movements`, `warehouses`, `business_data`, `financial_summaries`, `insights`, `counters`) remain 100% untouched in shape and indexes (`scripts/check_doc_shape.mjs` validates frozen shapes for all 12 existing collections).
2. **MongoDB Transaction Topology (Critical Finding):** `docker-compose.yml` runs standalone `mongo:7.0` (not a replica set). Multi-document MongoDB transactions (`session.withTransaction`) fail on standalone `mongod`. Production MongoDB topology (Atlas vs. standalone) is not verified in code. Therefore, M6 execution **must not** rely unconditionally on multi-document transactions; it must implement the PDF's durable execution journal/saga (`PENDING_APPROVAL -> EXECUTING -> EXECUTED / EXECUTION_FAILED`), unique execution idempotency key (`company_id + proposal_id + action_id`), and compensating rollback, optionally wrapping in a transaction only when runtime topology inspection confirms a replica set.
3. **Redis & Queue Infrastructure (Critical Finding):** `ioredis` (`^5.6.0`) is installed, `REDIS_URL` is optional (default `''`), and `BullMQ` is **not** installed. Readiness (`/api/v1/health/ready`) passes without Redis. Any async webhook/AI queue must either support an explicit MongoDB-backed polling/outbox fallback when `REDIS_URL` is unconfigured OR require Redis + BullMQ in production after explicit architectural approval.
4. **Backward Compatibility on `bills` & `pay_records`:** Existing bills have `payments: [{ amount, date, notes }]` and `pay_records` have `source_assignment_id`, `bill_id`, `amount_paid`, `paid`. Any new `financial_journal_entries` ledger must reference `bill_id` / `payment_index` / `pay_record_id` without altering existing `bills` or `pay_records` field contracts.

---

## 8. Security & Tenant-Isolation Considerations

1. **`/media/*` Is Currently Unauthenticated (High Risk):** `app.get('/media/*', ...)` in `apps/api/src/app.ts` (lines 108–141) has no `requireAuth` and sends `Cache-Control: public, max-age=86400`. WhatsApp inbound/outbound customer documents and images **must not** be served through unauthenticated `/media/*`. Implement authenticated, company-scoped media retrieval (e.g., `/api/v1/whatsapp/media/:mediaId`) checking `req.companyId` and serving `Cache-Control: private, no-store`, while leaving existing public company logo/export paths intact.
2. **No RBAC / Role Field on Users (High Risk):** `UserDoc` (`apps/api/src/modules/auth/auth.repository.ts`) and `TokenPayload` (`apps/api/src/utils/jwt.ts`) have no `role` field; `requireAuth` grants every user of a `company_id` full write access. PDF §10.3 requires owner/admin-only approval. Adding a `role` field requires a backward-compatibility policy for existing users (Section 12).
3. **Webhook Raw-Body Signature Verification:** `app.ts` applies global `express.json()` (line 72). Meta's `X-Hub-Signature-256` HMAC-SHA256 verification requires the **exact raw request bytes** before JSON parsing. We must attach `express.json({ verify: (req, _res, buf) => { ... } })` (or route-level `express.raw()` for `/api/v1/webhooks/whatsapp`) and verify using `crypto.timingSafeEqual`.
4. **Tenant Resolution on Webhooks:** Inbound webhooks do not carry JWTs. `company_id` must be resolved exclusively by verified `(provider, phone_number_id)` lookup in `whatsapp_connections` (never from message text or payload hints). Unknown `phone_number_id` events must be stored in quarantine with `company_id: null` and never processed by AI.
5. **Token Encryption at Rest:** `whatsapp_connections` must store tokens encrypted with AES-256-GCM using `META_TOKEN_ENCRYPTION_KEY` (kept only in server environment secrets, never in MongoDB or Vite `VITE_*` env vars, never returned in API responses or Pino logs).
6. **Prompt Injection & Untrusted Data:** Inbound WhatsApp messages and OCR/PDF text are untrusted input. LLM prompts must treat them strictly as data, return Zod-validated JSON from the allowlisted action catalogue, and resolve all entity IDs (`customer`, `worker`, `product`, `bill`) exclusively in company-scoped backend repositories.
7. **In-Memory Rate Limiter:** `apps/api/src/middleware/rateLimiter.ts` currently uses in-memory `Map` stores. Send/AI/approval/webhook rate limiters should consider Redis when available or safe per-process limits.

---

## 9. Existing Test Coverage & Baseline Verification Results

All baseline checks were executed directly on the verified baseline (`a7bcd89` / `fca1715`) prior to creating any audit changes:

| Gate / Command | Scope | Observed Result |
| :--- | :--- | :--- |
| `pnpm build` | `@insightloop/shared`, `@insightloop/web`, `@insightloop/api` | **Passed** (3/3 packages built cleanly) |
| `pnpm typecheck` | `@insightloop/shared`, `@insightloop/web`, `@insightloop/api` | **Passed** (0 errors) |
| `pnpm lint` | `@insightloop/shared`, `@insightloop/web`, `@insightloop/api` | **Passed** (0 errors) |
| `pnpm --filter @insightloop/shared test` | `packages/shared` (`test/math.test.ts`) | **Passed** (1 file, **6/6** tests; includes 100,036 rounding vectors) |
| `pnpm --filter @insightloop/web test` | `apps/web` (26 test files) | **Passed** (26 files, **121/121** tests) |
| `pnpm --filter @insightloop/api test` | `apps/api` (67 test files) | **Passed** (67 files, **411/411** tests) |
| **Total Unit Tests** | All workspace packages | **538/538 passing** |
| `node scripts/e2e_order_flow.mjs` | 17-step live HTTP order-first E2E against `InsightLoop_test` | **Passed** (all 17 steps & 11 failure/concurrency assertions) |
| `node scripts/check_doc_shape.mjs` | Deterministic document shape verification across 12 collections | **Passed** (12/12 models conform) |
| `node scripts/check_wiring.mjs` | Route wiring (85 routes / 78 SPA calls), WS, env vars, 19 page suites | **Passed** (0 violations) |
| `node scripts/check_silent_errors.mjs` | Console/TODO/catch/skipped-test integrity | **Passed** (0 violations) |
| `node scripts/check_citations.mjs` | Doc path & symbol verification | **Passed** (931 citations, 148 symbols valid) |
| `node scripts/check_no_python.mjs` | Python/Django decommissioning check | **Passed** (492 files audited, 0 violations) |
| `docker compose config -q` | Compose file syntax | **Passed** (`insightloop-mongodb`, `insightloop-redis` healthy locally) |

*Note:* Running `apps/api/test/b11_bill_pdf_whatsapp.test.ts` regenerates `docs/migration/evidence/sample_bill_kacha.pdf` and `docs/migration/evidence/sample_bill_pakka.pdf` with current PDF timestamps (`CreationDate` / `/ID`); those two timestamp-only side-effect files were restored before committing/pushing `main`.

---

## 10. Risks of Breaking Existing Functionality

1. **Order-First & Inventory Invariants:** Any AI order creation that bypasses `BillsService.createBill` or creates `inventory_item_id`-linked legacy bills would break make-to-order stock invariants. AI proposals must exclusively call `BillsService.createBill` (without `workflow: 'legacy'`).
2. **Dashboard Profit & Wage Double-Deduction:** `DashboardService.getUnlinkedWorkerPaymentsPaid` (`apps/api/src/modules/dashboard/dashboard.service.ts`) explicitly excludes `pay_records` that have `bill_id` or `source_assignment_id` in `bills.worker_assignment_ids` so order-linked wages are not deducted twice. Any worker payment created/settled via AI Notebook must accurately link `bill_id` / `source_assignment_id` or settle existing `pay_records` rather than creating duplicate standalone `pay_records`.
3. **Existing `share-whatsapp` & `WHATSAPP_PROVIDER` Compatibility:** Existing tests (`apps/api/test/whatsapp_mock.test.ts`, `apps/api/test/b11_bill_pdf_whatsapp.test.ts`) and `OrderDetailPage.tsx` / `BillManager.tsx` rely on `POST /api/v1/bills/:id/share-whatsapp`, `WhatsAppService.shareBillPdf`, `normalizePhoneNumber`, and `WHATSAPP_PROVIDER=openwa|meta` env auto-resolution. Breaking these signatures or removing OpenWA will regress CI and existing deployments.
4. **`check_wiring.mjs` CI Gate:** Adding new Express routes, env vars, WebSocket message types, or React pages without simultaneous updates to `apps/web/src`, `docs/migration/public-api-surface.md`, `.env.example`, `render-blueprint.yaml`, and page integration tests will fail CI immediately.
5. **Startup Invariants (`assertStartupInvariants`):** Modifying `EXPECTED_SCHEMA_VERSION` without updating tests (`apps/api/test/startup_invariants.test.ts`) or breaking `ensureIndexes` will block API boot.

---

## 11. Recommended Implementation Sequence (M1–M7)

Follow the PDF milestone dependency order strictly, committing and passing regression gates at each milestone:

1. **M1 — Meta WhatsApp Foundation:** Centralize `META_*` config & encryption helper; implement provider adapter interface + Meta Cloud API adapter + preserved OpenWA fallback; `whatsapp_connections` + `whatsapp_webhook_events` + `whatsapp_messages` repositories/indexes; signed `GET`/`POST /api/v1/webhooks/whatsapp`; `/api/v1/whatsapp/connection|connect|disconnect`; `/settings/integrations/whatsapp` UI. Test with Meta test number.
2. **M2 — Outbound Invoice PDF Delivery:** Reuse `BillPdfService.renderBillPdf`; add recipient confirmation modal on `OrderDetailPage`; support `POST /api/v1/bills/:id/whatsapp` (and keep `/share-whatsapp` compatible); record outbound `whatsapp_messages`, correlation ID, `providerMessageId`, and webhook status updates (`sent`/`delivered`/`read`/`failed`).
3. **M3 — Inbound WhatsApp Inbox & Authenticated Media:** Implement `whatsapp_contacts` and `whatsapp_conversations`; download Meta inbound media into GridFS with private company-scoped retrieval endpoint; build `/whatsapp` and `/whatsapp/:conversationId` Inbox + customer context panel + service-window/template composer checks; emit company-scoped WebSocket events.
4. **M4 — AI Order Intelligence:** Integrate approved LLM provider with Zod structured outputs; implement `messageClassifier` (9 intents) and `orderExtractor`; implement `entityResolver` against `bills.buyer` + `whatsapp_contacts` + `inventory_items`; persist `PENDING_APPROVAL` order proposals and multi-message draft context (requiring M6 approval controls before enabling execution).
5. **M5 — AI Business Notebook:** Create immutable `business_notes` collection; add `/ai-notebook` UI and authenticated WhatsApp `NOTE_COMMAND` intake; implement `notebookInterpreter` for allowlisted intents and split multi-event transactions (e.g., receipt + worker transfer).
6. **M6 — Unified Approval Engine, Audit Logs & Append-Only Ledger:** Build `business_action_proposals` state machine, versioned edits, compare-and-set execution lock, durable saga + idempotency key, `business_action_logs`, `financial_journal_entries` (balanced `Decimal`/`roundPy` double-entry + reversals + reconciliation), allowlisted `businessActionExecutor` calling `BillsService` / `WorkersService`, and `/approvals` UI.
7. **M7 — Production Hardening & First-Customer Rollout:** Per-company feature flags, rate limits, Prometheus metrics (no PII), retention jobs, E2E acceptance matrix verification, owner Coexistence onboarding & smoke tests.

---

## 12. Contradictions / Discrepancies Between PDF and Actual Repository & Decisions Required

### 12.1 Verified Discrepancies (PDF vs. Codebase)
1. **Orders Are Bill-Backed (`bills`), Not a Separate `orders` Collection:**
   - *PDF assumption:* Refers to "order/bill service" and "draft -> confirmed -> ... -> closed".
   - *Repo reality:* No `orders` collection exists. Orders are `bills` documents (`workflow: 'order_first'`), and in `calculateBillDerived()` (`packages/shared/src/math.ts`), **all `order_first` bills start at `order_status = 'confirmed'`** (only legacy `kacha` bills get `'draft'`).
   - *Impact:* AI order proposals should remain in `business_action_proposals` (`PENDING_APPROVAL`) until owner approval, and only on approval create a `kacha` or `pakka` bill (entering `'confirmed'`).
2. **No `customers`, `suppliers`, `expenses`, or `reminders` Collections Exist:**
   - *PDF assumption:* Mentions customer records, supplier purchases (`RECORD_PURCHASE`), expenses (`RECORD_EXPENSE`), and reminders (`CREATE_REMINDER`).
   - *Repo reality:* Customers exist only as embedded `buyer` subdocuments inside `bills`. Suppliers, purchase orders, standalone expenses (beyond per-bill `transportation_costs` and `misc_costs`), and reminders **do not exist** in the codebase.
   - *Impact:* Out-of-the-box executable actions for M6 are limited to customer orders (`bills`), customer receipts (`bills.payments`), bill expenses (`transportation_costs`/`misc_costs`), and worker payments (`pay_records`), unless scoped extensions for `suppliers`/`expenses`/`reminders` are explicitly approved.
3. **No User Roles (`owner` / `admin` / `staff`) Exist in Auth:**
   - *PDF assumption (§10.3):* "Initially only existing owner/company-admin role may approve; inspect current auth model rather than inventing another."
   - *Repo reality:* `UserDoc` and JWT `TokenPayload` have no `role` field; every authenticated user in a `company_id` has full access.
4. **No Accounting Ledger, Customer Advances, or Worker Advances Exist:**
   - *Repo reality:* `BillsService.recordPayment` requires a specific `bill_id` (no unallocated customer advance); `WorkersService.createPayment` rejects `amount_paid > units * rate` (no unlinked worker advance). Supporting advances requires explicitly scoped extensions.
5. **No LLM Provider Is Integrated:**
   - *Repo reality:* `AiService` is keyword-matching only; no LLM SDK or API key env var exists.
6. **Public `/media/*` Endpoint:**
   - *Repo reality:* `GET /media/*` in `apps/api/src/app.ts` has no authentication or tenant check; WhatsApp media requires a private authenticated route.
7. **Endpoint Name Difference:**
   - *Repo reality:* Existing bill share route is `POST /api/v1/bills/:id/share-whatsapp`; PDF proposes `POST /api/v1/bills/:billId/whatsapp`. Both can coexist via aliasing.
8. **MongoDB Standalone vs. Transactions & Redis/BullMQ:**
   - *Repo reality:* Local Docker `mongo:7.0` is standalone (no replica set); BullMQ is not installed and Redis is optional.

### 12.2 Explicit Decisions Requiring Owner Input Before M1/M4/M5/M6
1. **LLM Provider & Model Selection (for M4/M5):** Which LLM provider/model and API key should be configured server-side (e.g., Gemini API vs. OpenAI vs. Anthropic) with strict JSON schema / structured output support?
2. **Meta Business App & Coexistence Eligibility (for M1):** Confirm Meta Business Portfolio / Developer App ownership, the existing WhatsApp Business App phone number's country/app version/linked devices/catalog/quick-replies usage, and whether to start M1 with a Meta test number before Coexistence evaluation.
3. **Authorization / Role Model (for M6):** Should all existing authenticated users of a company be treated as `owner` by default (adding an optional `role?: 'owner' | 'staff'` field defaulting to `'owner'` for existing users), or should explicit role assignment be added to `user` records?
4. **Kacha vs. Pakka Default for AI-Extracted Orders (for M4/M6):** When an approved AI order proposal executes via `BillsService.createBill`, should it default to `kacha` (convert to `pakka` when GST details are added) or let the owner pick `kacha`/`pakka` in the approval modal?
5. **Scope of Purchases, Standalone Expenses, Customer/Worker Advances & Reminders (for M5/M6):** Since `suppliers`, standalone `expenses`, unallocated advances, and `reminders` do not exist in InsightLoop today, should M5/M6 restrict executable mutations to existing `bills` + `pay_records` (routing unsupported types to `NEEDS_CLARIFICATION` / `ADD_NOTE`), or should minimal new collections be approved?
6. **Queue Strategy (for M1/M3/M4):** Should webhook/AI async processing require `REDIS_URL` + BullMQ in production, or use a MongoDB-backed durable outbox/worker when `REDIS_URL` is absent?
7. **Production MongoDB Topology (for M6):** Does the production MongoDB deployment (e.g., MongoDB Atlas) run as a replica set supporting multi-document transactions, or should M6 rely primarily on the durable saga/execution journal?

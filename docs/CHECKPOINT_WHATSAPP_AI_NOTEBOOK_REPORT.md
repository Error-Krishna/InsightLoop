# InsightLoop — Checkpoint Project Report (WhatsApp Integration & AI Business Notebook)

**Checkpoint Date:** 2026-12-02  
**Branch:** `feature/whatsapp-ai-complete` (branched from `main` @ `f62c8f7`)  
**Status:** Feature-complete prototype frozen at checkpoint (`M0`–`M7` implemented and verified). Pre-publish hardening, live Coexistence verification, and UX/workflow refinements remain open before production launch (see Section 6).

---

## 1. Platform Overview & Architecture

InsightLoop is a multi-tenant make-to-order manufacturing SaaS workspace structured as a TypeScript Turborepo monorepo:

- **`packages/shared`** (`@insightloop/shared`): Shared domain constants (`packages/shared/src/constants.ts`), Zod schemas (`packages/shared/src/schemas/`), and Decimal.js banker's-rounding financial math (`packages/shared/src/math.ts`).
- **`apps/api`** (`@insightloop/api`): Node.js 22 + Express REST API + native `ws` WebSocket gateway (`apps/api/src/ws/gateway.ts`), native `mongodb` v6 driver (`apps/api/src/db/mongo.ts`), optional `ioredis`, PDFKit invoice generation, AES-256-GCM token encryption (`apps/api/src/utils/tokenCrypto.ts`), Pino structured logging, and GridFS/S3/local media persistence (`apps/api/src/modules/upload/storage.service.ts`).
- **`apps/web`** (`@insightloop/web`): React 19 + React Router 7 SPA (`apps/web/src/App.tsx`), Tailwind CSS v4, Axios token-refresh client (`apps/web/src/lib/api.ts`), and custom auto-reconnecting `WebSocketClient` (`apps/web/src/lib/ws.ts`).

```mermaid
flowchart LR
    Browser["Owner / Staff Browser\n(apps/web)"] -->|"/api/v1/* + /ws/*"| API["Express + WS Gateway\n(apps/api)"]
    Meta["Meta Cloud API\n(WhatsApp Business)"] -->|"Signed HTTPS Webhooks\n(X-Hub-Signature-256)"| API
    API -->|"AES-256-GCM Credentials"| Meta
    API -->|"Prompt-Wrapped JSON"| LLM["Configured LLM\n(Groq / OpenAI / Gemini)"]
    API --> Mongo[("MongoDB\n(InsightLoop)")]
    API --> GridFS[("GridFS\napp_media")]
```

### Core Architectural Rules Enforced Across All Modules
1. **Strict Tenant Scoping (`company_id`):** Every authenticated REST route reads `req.companyId` exclusively from the verified JWT payload (`apps/api/src/middleware/auth.ts`). Meta webhooks resolve `company_id` from active `(provider, phone_number_id)` in `whatsapp_connections`; unrecognized phone numbers are quarantined as `quarantined_unknown_tenant` (`company_id: null`) without triggering AI or business writes.
2. **RBAC Role Guard:** `apps/api/src/middleware/requireRole.ts` enforces `owner` / `admin` privileges on WhatsApp connect/disconnect, proposal editing/approval/rejection, and ledger reversals (`staff` receives HTTP `403`). Legacy user records without a `role` field default to `'owner'` at token generation (`apps/api/src/utils/jwt.ts`).
3. **Human-in-the-Loop Financial Safety:** Neither inbound WhatsApp messages nor AI Business Notebook notes mutate bills, workers, inventory, or accounting balances directly. AI always writes a `business_action_proposals` record, and mutations execute only after explicit `owner` / `admin` approval.
4. **No Silent Env Leakage in Tests:** `apps/api/src/config/env.ts` only loads `.env` when `!process.env.VITEST && process.env.NODE_ENV !== 'test'`, preventing local development `.env` settings from touching `InsightLoop_test`.

---

## 2. Feature-by-Feature Explanation & How Each Works

### 2.1 Authentication, Profile, Settings & Feature Flags
- **How it works:** JWT access/refresh tokens (`apps/api/src/modules/auth/auth.service.ts`), Google OAuth verification, PBKDF2 SHA-256 password parity (`pbkdf2_sha256$600000$...`), and single-flight token refresh in `apps/web/src/lib/api.ts`.
- **Workspace Settings (`apps/api/src/modules/profile/profile.service.ts`, `apps/web/src/features/settings/SettingsPage.tsx`):** Company-scoped toggles include `whatsapp_inbox_enabled`, `ai_order_intelligence_enabled`, and `ai_notebook_enabled` alongside existing workspace flags.

### 2.2 Core Manufacturing & Billing Engine (`Bills`, `Workers`, `Inventory`, `Dashboard`, `Insights`, `Upload`)
- **How it works:**
  - `BillsService` (`apps/api/src/modules/bills/bills.service.ts`) supports `kacha` and `pakka` invoices, `order_first` vs stock-first fulfillment (`confirmed -> in_production -> ready_to_ship -> shipped -> closed`), partial/full customer payments, transportation/misc expenses, profit preview/confirmation, and PDF generation (`GET /api/v1/bills/:id/pdf`).
  - `WorkersService` (`apps/api/src/modules/workers/workers.service.ts`) manages worker profiles, raw material issue/batch/completion/cancellation (`material_assignments`), and piece-rate or flat wage `pay_records`.
  - `InventoryService` (`apps/api/src/modules/inventory/inventory.service.ts`) tracks raw/semi-finished/finished stock and append-only `stock_movements`.

### 2.3 M1 — Meta WhatsApp Business Foundation
- **Files:** `apps/api/src/modules/whatsapp/whatsapp.routes.ts`, `apps/api/src/modules/whatsapp/whatsapp.controller.ts`, `apps/api/src/modules/whatsapp/whatsapp.service.ts`, `apps/api/src/modules/whatsapp/whatsapp.repository.ts`, `apps/api/src/modules/whatsapp/meta.adapter.ts`, `apps/web/src/features/whatsapp/WhatsAppSettingsPage.tsx`.
- **How it works:**
  1. Owners configure `provider` (`meta`), `onboarding_mode` (`coexistence` | `new_business_number` | `manual_pilot`), `waba_id`, `phone_number_id`, `display_number`, and Meta System User / Test access token at `/settings/integrations/whatsapp` (`POST /api/v1/whatsapp/connect`).
  2. Access tokens are encrypted with AES-256-GCM (`apps/api/src/utils/tokenCrypto.ts`) using `META_TOKEN_ENCRYPTION_KEY` before storage in `whatsapp_connections`; plaintext tokens are never returned to the browser.
  3. Inbound Meta webhooks (`GET /api/v1/webhooks/whatsapp` hub challenge and `POST /api/v1/webhooks/whatsapp` verified with constant-time HMAC-SHA256 `X-Hub-Signature-256` against `req.rawBody`) are deduplicated idempotently in `whatsapp_webhook_events`.
  4. Outbound sends encountering Meta HTTP `401`/`403`/OAuth `code: 190` automatically transition the company's connection to `status: "REAUTH_REQUIRED"`, blocking further sends (`400`) until reconnected with a fresh Meta token.
  5. `POST /api/v1/whatsapp/disconnect` clears the encrypted token and transitions to `DISCONNECTED` while keeping all conversations, messages, notes, proposals, and ledger entries intact.

### 2.4 M2 — Outbound Invoice PDF Delivery via WhatsApp
- **Files:** `apps/api/src/modules/bills/bills.routes.ts`, `apps/api/src/modules/bills/bills.controller.ts`, `apps/api/src/modules/bills/bills.service.ts`, `apps/api/src/modules/whatsapp/meta.adapter.ts`, `apps/web/src/features/bills/OrderDetailPage.tsx`.
- **How it works:**
  1. On an invoice detail page (`/bills/order/:id`), clicking WhatsApp delivery opens a confirmation modal displaying buyer phone, template selection, and custom message/link preview (`POST /api/v1/bills/:id/whatsapp`, preserving `POST /api/v1/bills/:id/share-whatsapp` and `GET /api/v1/bills/:id/whatsapp` delivery history).
  2. `BillsService` generates the PDF buffer via PDFKit, calls `WhatsAppFoundationService.sendBillDocumentForCompany`, uploads the PDF bytes to Meta Media API (`MetaWhatsAppAdapter.uploadMedia`), sends the WhatsApp document message (`MetaWhatsAppAdapter.sendDocument`) or bill template, and records an outbound `whatsapp_messages` row linked to `bill_id` and the conversation thread.
  3. Subsequent Meta webhook delivery statuses (`sent`, `delivered`, `read`, `failed`) update the message record and emit real-time WebSocket events.

### 2.5 M3 — WhatsApp Business Inbox, Contacts, Private Media & WebSocket
- **Files:** `apps/api/src/modules/whatsapp/inbox.repository.ts`, `apps/api/src/modules/whatsapp/inbox.service.ts`, `apps/api/src/app.ts`, `apps/api/src/ws/gateway.ts`, `apps/web/src/features/whatsapp/WhatsAppInboxPage.tsx`.
- **How it works:**
  1. Inbound and outbound messages automatically upsert normalized phone records into `whatsapp_contacts` and thread summaries into `whatsapp_conversations` (tracking `unread_count`, `service_window_expires_at` = last inbound customer message + 24 hours, `has_customer_match`, and `last_intent`).
  2. Opening `/whatsapp` or `/whatsapp/:conversationId` loads filtered conversations (`GET /api/v1/whatsapp/conversations`), full message history + matched customer bills/payments/linked proposals (`GET /api/v1/whatsapp/conversations/:id/messages`), and subscribes to `/ws/whatsapp/:company_id/`.
  3. **24-Hour Customer Service Window:** `WhatsAppInboxPage` and `POST /api/v1/whatsapp/messages` enforce Meta's rule—free-form replies are enabled while `service_window_open` is true; outside the 24h window, template replies are required.
  4. **Private Media Security:** Inbound images/documents/audio are downloaded via `MetaWhatsAppAdapter.downloadMedia` (capped by `WHATSAPP_MEDIA_MAX_MB`), stored under `whatsapp-media/<company_id>/...` in GridFS/storage, blocked from unauthenticated `GET /media/whatsapp-media/*` with HTTP `403`, and served only via authenticated `GET /api/v1/whatsapp/media/:messageId` with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

### 2.6 M4 — AI Order & Payment Intent Intelligence
- **Files:** `apps/api/src/modules/ai-intelligence/llm.client.ts`, `apps/api/src/modules/ai-intelligence/entityResolver.repository.ts`, `apps/api/src/modules/ai-intelligence/entityResolver.service.ts`, `apps/api/src/modules/ai-intelligence/aiIntelligence.service.ts`.
- **How it works:**
  1. `whatsapp.service.ts` invokes the registered post-ingest hook asynchronously (`setImmediate`) for each newly stored message unless `ai_order_intelligence_enabled === false`.
  2. Untrusted message content is wrapped inside `<UNTRUSTED_INPUT>...</UNTRUSTED_INPUT>` with a strict JSON Zod schema in `LlmClient.runStructured` (`AI_PROVIDER` = `none` | `gemini` | `openai` | `groq`, plus `setLlmExecutorForTests` for deterministic integration suites).
  3. Messages are classified into intents (`ORDER_INTENT`, `PAYMENT_NOTIFICATION`, `INVOICE_REQUEST`, `DELIVERY_ENQUIRY`, `PRODUCT_ENQUIRY`, `COMPLAINT_OR_RETURN`, `GENERAL`, `NOTE_COMMAND`, `UNKNOWN`).
  4. `ORDER_INTENT` extracts customer hints + line items and uses `EntityResolverService` to match existing customers, bills, and inventory items (using catalog `selling_price` when missing, flagging missing rate/product/ambiguous matches into `missing_fields` + `warnings`), then creates a draft `BusinessActionProposal` (`CREATE_ORDER_DRAFT`)—never a live `bills` document prior to approval.
  5. `PAYMENT_NOTIFICATION` parses amount and checks open bills via `EntityResolverService.resolveCustomer`, queuing a `RECORD_CUSTOMER_RECEIPT` proposal (`INVOICE_RECEIPT` if a unique bill matches, otherwise `NEEDS_CLARIFICATION` for bill selection or `CUSTOMER_ADVANCE`).
  6. If the LLM provider is unconfigured or errors (`AiProviderUnavailableError`, HTTP `503`), the raw message remains persisted with `processing_status: "failed"` for inspection and retry.

### 2.7 M5 — AI Business Notebook (Website + Verified WhatsApp `/note`)
- **Files:** `apps/api/src/modules/notebook/notebook.repository.ts`, `apps/api/src/modules/notebook/notebook.service.ts`, `apps/api/src/modules/notebook/notebook.controller.ts`, `apps/api/src/modules/notebook/notebook.routes.ts`, `apps/web/src/features/notebook/AiNotebookPage.tsx`, `packages/shared/src/schemas/notebook.ts`.
- **How it works:**
  1. **Immutable Source Notes:** Submitting plain text at `/ai-notebook` (`POST /api/v1/business-notes/`) immediately inserts an immutable document into `business_notes` (`original_text`, `channel: "website"`, `author_email`) before invoking AI, so notes are preserved even during AI outages.
  2. **Interpretation & Retry:** `NotebookService` calls `AiIntelligenceService.interpretNotebook`, resolves customer/worker/bill hints via `EntityResolverService` (including multi-step events like receiving cash from a client and transferring it directly to a worker as two linked operations: `RECORD_CUSTOMER_RECEIPT` + `RECORD_WORKER_PAYMENT`), and creates a linked `BusinessActionProposal`. Failed interpretations mark `interpretation_status: "FAILED"` and can be re-run via **Retry Interpretation** (`POST /api/v1/business-notes/:id/retry/`), incrementing `interpretation_version` and superseding prior unexecuted proposals.
  3. **Direct WhatsApp Notebook Commands:** Owners can text `/note ...`, `#note ...`, or `note: ...` directly on WhatsApp **if** Meta webhooks reach the server and the sender matches an owner-verified number (`message.direction === 'owner_echo'`, connected `display_number`, or normalized `company.phone`). Normal WhatsApp Business App echoes without an explicit prefix are ignored by the notebook so ordinary customer chats never trigger accounting drafts, and non-owner customer numbers sending `/note` are blocked.

### 2.8 M6 — Approvals Center & Double-Entry Financial Ledger
- **Files:** `apps/api/src/modules/approvals/approvals.repository.ts`, `apps/api/src/modules/approvals/approvals.service.ts`, `apps/api/src/modules/approvals/businessActionExecutor.service.ts`, `apps/api/src/modules/approvals/approvals.controller.ts`, `apps/api/src/modules/approvals/approvals.routes.ts`, `apps/api/src/modules/ledger/`, `apps/web/src/features/approvals/ApprovalsCenterPage.tsx`, `packages/shared/src/schemas/approvals.ts`, `packages/shared/src/schemas/ledger.ts`.
- **How it works:**
  1. **Proposal States & Missing-Field Readiness:** Proposals stay in `NEEDS_CLARIFICATION` when any required field is missing (for example `bill_id`, `worker_id`, `pay_record_id`, `rate`, `product`, `accounts`, or invalid `classification`) or confidence < `0.4`. Unsupported domains (`RECORD_PURCHASE_DRAFT`, `UPDATE_RECEIVABLE`, `UPDATE_PAYABLE`, `CREATE_REMINDER`) stay in `NEEDS_CLARIFICATION` (`supported_workflow`).
  2. **Edit & Revalidate (`PATCH /api/v1/business-actions/:id/`):** Owners/admins can adjust amounts, quantities, rates, operation-scoped classifications, linked Bill/Worker selectors, customer info, accounts, and notes with optimistic version locking (`version`). Revalidating with complete fields promotes the proposal to `PENDING_APPROVAL`.
  3. **Concurrency-Safe Execution (`POST /api/v1/business-actions/:id/approve/`):**
     - `ApprovalsRepository.acquireExecutionLock` performs an atomic compare-and-set (`status: 'PENDING_APPROVAL'`, `version` match → `status: 'EXECUTING'`), rejecting double-clicks or stale versions with HTTP `409`.
     - Inside `withOptionalTransaction` (`apps/api/src/db/transaction.ts`, using MongoDB ACID sessions on replica sets and guarded atomic locks on standalone servers), `BusinessActionExecutor` inserts a unique `(company_id, proposal_id, action_id)` lock in `business_action_executions` and dispatches to existing services:
       - `CREATE_ORDER_DRAFT` / `CONFIRM_ORDER` → `BillsService.createBill` (`order_first`).
       - `RECORD_CUSTOMER_RECEIPT` (`INVOICE_RECEIPT`) → `BillsService.recordPayment` + balanced `CASH_BANK` / `CUSTOMER_RECEIVABLE` ledger lines.
       - `RECORD_CUSTOMER_RECEIPT` (`CUSTOMER_ADVANCE`) → balanced `CASH_BANK` / `CUSTOMER_ADVANCE_LIABILITY` ledger entry without inflating invoice revenue.
       - `RECORD_WORKER_PAYMENT` (`WORKER_SETTLEMENT` / `WORKER_WAGE_EXPENSE` / `WORKER_ADVANCE`) → `WorkersService.recordPayment` (when linked to `pay_record_id`) or wage/advance balanced ledger entries (`WORKER_WAGE_EXPENSE` / `WORKER_ADVANCE_ASSET` vs `CASH_BANK` / `ACCOUNTS_PAYABLE`).
       - `RECORD_EXPENSE` → `BillsService.addTransportationCost` / `addMiscCost` + balanced expense ledger entry.
       - `RECORD_TRANSFER` → balanced account-to-account transfer ledger entry.
     - Every lifecycle event (`CREATED`, `EDITED`, `EXECUTION_STARTED`, `EXECUTED`, `EXECUTION_FAILED`, `REJECTED`, `SUPERSEDED`) is appended to `business_action_logs`.
  4. **Double-Entry Financial Ledger (`LedgerService`):** Enforces `sum(debit) === sum(credit)` using `roundPy` in `financial_journal_entries`, provides reconciliation diagnostics (`GET /api/v1/ledger/reconcile`), and supports non-destructive reversals (`POST /api/v1/ledger/groups/:groupId/reverse`, `owner`/`admin` only).

---

## 3. Data Model, Collections & Indexes

Added/updated indexes in `apps/api/src/db/mongo.ts` (`ensureIndexes`):
- `whatsapp_connections` (`company_id` unique; `(provider, phone_number_id)` unique partial index when non-empty)
- `whatsapp_webhook_events` (`(provider, event_hash)` unique)
- `whatsapp_contacts` (`(company_id, phone_normalized)` unique)
- `whatsapp_conversations` (`(company_id, contact_id)` unique; `(company_id, last_message_at)`)
- `whatsapp_messages` (`(company_id, conversation_id, timestamp)` + existing `provider_message_id` / `correlation_id` / `bill_id` indexes)
- `whatsapp_processing_jobs` (`(company_id, idempotency_key)` unique; `(status, created_at)`)
- `business_notes` (`(company_id, created_at)`)
- `business_action_proposals` (`(company_id, status, created_at)`; `(company_id, source_type, source_id)`)
- `business_action_executions` (`(company_id, proposal_id, action_id)` unique)
- `business_action_logs` (`(company_id, proposal_id, timestamp)`)
- `financial_journal_entries` (`(company_id, idempotency_key)` unique; `(company_id, journal_group_id)`)

---

## 4. API Routes & Frontend Screens Added / Updated

- **New / Updated SPA Routes (`apps/web/src/App.tsx`):**
  - `/whatsapp` and `/whatsapp/:conversationId` → `WhatsAppInboxPage`
  - `/ai-notebook` → `AiNotebookPage`
  - `/approvals` → `ApprovalsCenterPage`
  - `/settings/integrations/whatsapp` → `WhatsAppSettingsPage`
  - `/bills/order/:id` → `OrderDetailPage` (WhatsApp PDF confirmation modal)
  - `/settings` → `SettingsPage` (WhatsApp & AI workspace flags)
- **WebSocket Channels (`apps/api/src/ws/gateway.ts`):** `/ws/dashboard/:company_id/`, `/ws/ai-assistant/`, and `/ws/whatsapp/:company_id/`.
- **Full API Inventory:** See `docs/migration/public-api-surface.md` for all non-SPA/operational routes and `scripts/check_wiring.mjs` for verified SPA-to-Express route parity.

---

## 5. Local Development Environment Notes

- **Database & Redis:** `docker-compose.yml` provides `insightloop-mongodb` (`27017`) and `insightloop-redis` (`6379`).
- **Vite Proxy & Port `4000`:** `apps/web/vite.config.js` proxies `/api/v1`, `/media`, and `/ws` to `http://127.0.0.1:4000` (overridable via `BACKEND_URL`). Ensure any standalone API container (such as legacy `insightloop-api`) is stopped (`--restart=no`) so `pnpm dev` (`apps/api`) binds `:4000`.
- **Dev `.env` Separation:** When running `pnpm --filter @insightloop/api dev`, `cwd` is `apps/api/`. Put local dev configuration (`PORT=4000`, `NODE_ENV=development`, `MONGODB_URI=mongodb://localhost:27017/InsightLoop`, `MONGODB_DB_NAME=InsightLoop`, `AI_*`, `META_*`) in a gitignored `.env` inside `apps/api/` so production `.env` values at repo root (`PORT=10000`, Docker hostnames) do not break local host startup.

---

## 6. Known Limitations & Pre-Publish Fix List (When Resuming)

Before releasing to live external customers, address the following known logical, operational, and UX gaps:

1. **Interactive WhatsApp Owner Approval & Clarification Loop:**
   - *Current state:* Owner WhatsApp `/note` ingestion creates proposals automatically, but reviewing missing fields and clicking **Approve & Execute** still requires opening `/approvals` on the website.
   - *Needed next:* Support WhatsApp reply confirmation / clarification prompts back to the verified owner phone so owners can confirm, clarify, or reject proposals directly inside WhatsApp with strict anti-spoofing and idempotent confirmation codes.
2. **Logical & Domain Workflow Fixes (Reported User Flow Issues):**
   - Audit natural-language prompt edge cases (partial payments, ambiguous worker/customer names, mixed currency/unit phrasing, creating new workers/customers vs linking advances, and direct client→worker settlements without pre-existing `pay_records`).
   - Review `Bills` / `Workers` / `Ledger` interactions where standalone ledger entries (advances, expenses, settlements) should show in dedicated UI views (e.g., an **Accounting Ledger Explorer & Reconciliation** page for `/api/v1/ledger/entries`, `/api/v1/ledger/reconcile`, and group reversal).
   - Add `pay_record_id` selector dropdown inside `ApprovalsCenterPage` Edit modal when `WORKER_SETTLEMENT` is selected.
3. **Production Meta Cloud API & Coexistence Readiness:**
   - Replace temporary 24-hour Meta developer access tokens (`EAA...`, which trigger `REAUTH_REQUIRED` after expiry) with a permanent Meta System User token or Embedded Signup OAuth flow (`META_APP_ID`, `META_EMBEDDED_SIGNUP_CONFIG_ID`).
   - Deploy a stable public HTTPS webhook endpoint for `/api/v1/webhooks/whatsapp` (local dev requires an HTTPS tunnel), subscribe `messages` + `smb_message_echoes`, and complete Meta App Review permissions before connecting a real business's WhatsApp Business App number in Coexistence mode.
4. **Background Job Durability & Scale:**
   - `whatsapp.service.ts` currently dispatches `postIngestHook` using `setImmediate` in the HTTP webhook handler process. Before high concurrency, move ingestion/AI retry processing onto a durable worker queue backed by `whatsapp_processing_jobs` / Redis (surviving pod restarts during an LLM outage).
5. **Production MongoDB Replica Set:**
   - `withOptionalTransaction` uses ACID multi-document transactions when the server reports replica-set/mongos topology, and falls back to CAS + idempotency locks on standalone MongoDB (`docker-compose.yml`). Production (`MONGODB_URI`) must run on a replica set (e.g. MongoDB Atlas) for full multi-collection rollback guarantees.
6. **UI Gaps to Polish Before Launch:**
   - Add an **Admin/Staff Role Management UI** so `owner` accounts can assign `admin` or `staff` roles without direct DB edits.
   - Add attachment/document composer upload in `WhatsAppInboxPage` (currently text/template reply + outbound invoice PDFs from `OrderDetailPage`).
   - Unify or simplify `.env` handling between the repo root and `apps/api/` for developers cloning fresh.

---

## 7. Resuming From This Checkpoint

```bash
# 1. Verify clean branch and latest checkpoint
git checkout feature/whatsapp-ai-complete
git status

# 2. Ensure MongoDB & Redis are running (without stale API container on :4000)
docker compose up -d

# 3. Install, build, typecheck, lint, and run all verification gates
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck && pnpm lint
node scripts/check_wiring.mjs
node scripts/check_routed_page_tests.mjs
node scripts/check_silent_errors.mjs
node scripts/check_citations.mjs
node scripts/check_no_python.mjs
pnpm test
pnpm --filter @insightloop/api run test:coverage && node scripts/check_branch_coverage.mjs
```

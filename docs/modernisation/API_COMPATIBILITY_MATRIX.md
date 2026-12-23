# InsightLoop: API & WebSocket Compatibility Matrix

**Status:** TESTED (105 Registered HTTP Routes + 3 WebSocket Channels Preserved & Verified Across MongoDB and PostgreSQL 17)  
**Contract Source:** `scripts/extract_routes.mjs` & `apps/web/src/features/`  

All existing HTTP paths, status codes, JSON shapes, auth semantics, and trailing-slash tolerances MUST remain backwards-compatible throughout Phases 1–6.

---

## 1. HTTP API Compatibility Table (`/api/v1/*` & Root)

### 1.1 Health, Diagnostics & Contact (Public + Metrics-Token Gated)

| Method | Path | Auth / Role | Primary Consumers | Preserved Contract Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/` | Public | Smoke checks | `{ status, service }` HTTP 200 |
| `GET` | `/health` | Public | Render health probe | `{ status: 'ok', service }` HTTP 200 |
| `GET` | `/health/detailed` | `METRICS_TOKEN` | Ops telemetry | `503` if Mongo down, `200` with lag/memory/redis |
| `GET` | `/metrics` | `METRICS_TOKEN` | Prometheus scraper | Text Prometheus metrics v0.0.4 |
| `GET` | `/api/v1/health/live` | Public | K8s / load balancer | `{ status: 'ok', service }` |
| `GET` | `/api/v1/health/ready` | Public | Readiness check | `{ status: 'ready'|'unhealthy', checks }` |
| `GET` | `/api/v1/health/detailed` | `METRICS_TOKEN` | Ops telemetry | Same as `/health/detailed` |
| `GET` | `/api/v1/health/metrics` | `METRICS_TOKEN` | Prometheus scraper | Same as `/metrics` |
| `POST` / `ALL` | `/api/v1/contact`, `/contact` | Public (`x-csrftoken` legacy check on `/contact`) | `LandingPage.tsx` | `200` `{ message }` on POST, `405` on non-POST |

### 1.2 Authentication & Profile (`apps/api/src/modules/auth/`, `apps/api/src/modules/profile/`)

| Method | Path | Auth / Role | Frontend Consumers | Contract & Migration Invariants |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | Public (rate-limited) | `LoginPage.tsx` | Lowercase email lookup, legacy PBKDF2 + Argon2id verify, optional transparent rehash |
| `POST` | `/api/v1/auth/signup` | Public (rate-limited) | `SignupPage.tsx` | Atomic company + user + starter seeds |
| `POST` | `/api/v1/auth/refresh` | Refresh JWT | `apps/web/src/lib/api.ts` | Returns rotated access/refresh tokens |
| `POST` | `/api/v1/auth/google` | Public (Google ID token) | `GoogleSignInButton.tsx` | Audience-verified Google login or auto-provisioned company |
| `GET` / `PUT` | `/api/v1/profile` | JWT (`requireRole(['owner'])` on PUT) | `ProfilePage.tsx`, `DashboardLayout.tsx` | Company & owner details (`company_id` immutable) |
| `GET` / `PUT` | `/api/v1/profile/settings` | JWT (`requireRole(['owner'])` on PUT) | `SettingsPage.tsx` | `workspace_settings` object flags |

### 1.3 Inventory & Warehouses (`apps/api/src/modules/inventory/`)

| Method | Path | Auth / Role | Frontend Consumers | Contract & Migration Invariants |
| :--- | :--- | :--- | :--- | :--- |
| `GET` / `POST` | `/api/v1/inventory/warehouses` | JWT | `WarehousesPage.tsx`, `InventoryItemsPage.tsx` | Returns array / created warehouse |
| `PUT` / `DELETE` | `/api/v1/inventory/warehouses/:id` | JWT | `WarehousesPage.tsx` | Tenant-scoped update/delete |
| `GET` | `/api/v1/inventory/meta/warehouse-summary`, `/api/v1/inventory/warehouse-summary` | JWT | `InventoryItemsPage.tsx`, `WarehousesPage.tsx` | Dual alias routes preserved; optimize N+1 internally |
| `GET` | `/api/v1/inventory/movements` | JWT | `OrderDetailPage.tsx` | Immutable `stock_movements` log |
| `GET` | `/api/v1/inventory/finished` | JWT | `FinishedInventoryPage.tsx`, `BillBuilder.tsx`, `OrderDetailPage.tsx` | List finished items |
| `PUT` | `/api/v1/inventory/finished/:id` | JWT | `FinishedInventoryPage.tsx` | Update price/reorder/warehouse/stock |
| `GET` | `/api/v1/inventory/semi-finished/live` | JWT | `SemiFinishedInventoryPage.tsx` | Live in-progress assignments hydrated with bill numbers |
| `GET` / `POST` | `/api/v1/inventory/raw` | JWT | `RawInventoryPage.tsx`, `WorkersPage.tsx`, `OrderDetailPage.tsx` | List / create raw materials with monotonic `SKU-*` |
| `PUT` / `DELETE` | `/api/v1/inventory/raw/:id` | JWT | `RawInventoryPage.tsx` | Tenant-scoped update/delete |

### 1.4 Workers & Payroll (`apps/api/src/modules/workers/`)

| Method | Path | Auth / Role | Frontend Consumers | Contract & Migration Invariants |
| :--- | :--- | :--- | :--- | :--- |
| `GET` / `POST` | `/api/v1/workers` | JWT | `WorkersPage.tsx`, `OrderDetailPage.tsx` | List workers / create worker |
| `GET` / `PUT` / `DELETE` | `/api/v1/workers/:worker_id` | JWT | `WorkersPage.tsx` | Reject delete if open assignments remain (`400`) |
| `GET` / `POST` | `/api/v1/workers/:worker_id/materials` | JWT | `WorkersPage.tsx`, `OrderDetailPage.tsx` | List / assign materials (`bill_id` + line validation, atomic raw deduction) |
| `POST` | `/api/v1/workers/materials/:assignment_id/batches` | JWT | `WorkersPage.tsx`, `OrderDetailPage.tsx` | Record produced batch & credit finished stock |
| `POST` | `/api/v1/workers/materials/:assignment_id/issues` | JWT | `OrderDetailPage.tsx` | Issue additional raw materials |
| `PUT` | `/api/v1/workers/materials/:assignment_id/complete` | JWT | `WorkersPage.tsx`, `OrderDetailPage.tsx` | Atomic completion, unused raw return, wage `pay_records` creation |
| `PUT` | `/api/v1/workers/materials/:assignment_id/cancel` | JWT | `WorkersPage.tsx`, `OrderDetailPage.tsx` | Cancel (`produced === 0`), full raw material refund |
| `GET` / `POST` | `/api/v1/workers/:worker_id/payments` | JWT | `WorkersPage.tsx` | List payments / record standalone wage |
| `PUT` | `/api/v1/workers/payments/:payment_id/mark-paid` | JWT | `WorkersPage.tsx` | Mark full wage paid (`paid` status + ledger posting) |
| `POST` | `/api/v1/workers/payments/:payment_id/record-payment` | JWT | `WorkersPage.tsx` | Partial/full payment amount using banker rounding |

### 1.5 Bills, PDF & Shipments (`apps/api/src/modules/bills/`)

| Method | Path | Auth / Role | Frontend Consumers | Contract & Migration Invariants |
| :--- | :--- | :--- | :--- | :--- |
| `GET` / `POST` | `/api/v1/bills` | JWT | `BillManager.tsx`, `BillBuilder.tsx`, `WorkersPage.tsx` | List bills / create kacha or pakka (`legacy` or `order_first`) |
| `POST` / `ALL` | `/api/v1/bills/kacha`, `/api/v1/bills/pakka` | JWT | External/legacy integrations | Type-forced creation routes; `405` on non-POST |
| `GET` / `PUT` / `DELETE` | `/api/v1/bills/:id` | JWT | `OrderDetailPage.tsx`, `BillManager.tsx` | Delete blocked if open assignments exist (`400`) |
| `POST` | `/api/v1/bills/:id/convert` | JWT | `BillManager.tsx`, `OrderDetailPage.tsx` | Convert `kacha` -> `pakka` (`PK-*`) |
| `POST` | `/api/v1/bills/:id/record-payment` | JWT | `BillManager.tsx`, `OrderDetailPage.tsx` | Record customer advance/settlement payment + ledger |
| `GET` | `/api/v1/bills/:id/profit-preview` | JWT | `OrderDetailPage.tsx` | Live COGS/wages/transport/misc/margin calculation |
| `POST` | `/api/v1/bills/:id/confirm-profit` | JWT | `OrderDetailPage.tsx` | Snapshots confirmed profit & transitions `shipped -> closed` |
| `POST` | `/api/v1/bills/:id/reopen-profit` | JWT | `OrderDetailPage.tsx` | Owner reopen (`closed -> shipped`) |
| `POST` | `/api/v1/bills/:id/transportation-cost`, `/misc-cost` | JWT | `OrderDetailPage.tsx` | Append cost entry atomically |
| `POST` | `/api/v1/bills/:id/shipments` | JWT | `OrderDetailPage.tsx` | Dispatch ready finished units, decrement finished inventory, log `shipment_out` |
| `GET` | `/api/v1/bills/:id/assignments` | JWT | `OrderDetailPage.tsx` | Assignments scoped to bill |
| `GET` | `/api/v1/bills/:id/pdf` | JWT | `BillManager.tsx`, `OrderDetailPage.tsx` | Streams `application/pdf` buffer |
| `POST` / `GET` | `/api/v1/bills/:id/share-whatsapp`, `/api/v1/bills/:id/whatsapp` | JWT | `BillManager.tsx` | Generate `wa.me` share URL or send WhatsApp document/notification |

### 1.6 Dashboard, AI, WhatsApp, Notebook, Approvals & Ledger

| Method | Path Prefix | Auth / Role | Frontend Consumers | Key Contract Invariants |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/dashboard/{overview,summary,rev-exp,profit-trends,workers,top-workers,export/:type}` | JWT | `DashboardPage.tsx` | All 7 routes preserved identically while Phase 2 reduces UI call fan-out to `/overview` |
| `GET` / `POST` | `/api/v1/ai/{config,command}` | JWT | `ChatPage.tsx` | Config & NL ERP assistant commands |
| `GET` / `POST` | `/api/v1/whatsapp/{connection,connect,disconnect,test-send,conversations,contacts,conversations/:id/messages,messages,media/:messageId}` | JWT | `WhatsAppSettingsPage.tsx`, `WhatsAppInboxPage.tsx` | Tenant WhatsApp channel & inbox; media byte proxy from GridFS/R2 |
| `GET` / `POST` | `/api/v1/webhooks/whatsapp` | Public (`verify_token` / Meta `X-Hub-Signature-256`) | Meta Cloud API | Fast webhook verification & idempotent ingestion |
| `GET` / `POST` | `/api/v1/business-notes`, `/:id`, `/:id/retry` | JWT | `AiNotebookPage.tsx` | Immediate durable note save + background AI interpretation |
| `GET` / `PATCH` / `POST` | `/api/v1/business-actions`, `/:id`, `/:id/approve`, `/:id/reject`, `/:id/audit` | JWT | `ApprovalsCenterPage.tsx`, `WhatsAppInboxPage.tsx` | Proposal review, edit, transactional execution & audit logs |
| `GET` / `POST` | `/api/v1/ledger/{entries,reconcile,groups/:groupId/reverse}` | JWT (`owner` for reverse) | Financial ledger API consumers | Balanced double-entry accounting & audit-safe reversals |
| `GET` | `/media/*` | Public/path-validated | Stored media preview | Safe storage key validation & byte streaming |

---

## 2. WebSocket Channel Contracts

| Channel URL Pattern | Consumers | Auth | Server Message Events |
| :--- | :--- | :--- | :--- |
| `/ws/dashboard/:companyId/` | `DashboardPage.tsx` (`DashboardWsClient`) | Subprotocol / Header / First-msg JWT + `companyId` match | Dashboard overview payload on connect and mutation events (`bill_created`, `bill_updated`, etc.) |
| `/ws/ai/:companyId/` | `ChatPage.tsx` (`AiWsClient`) | Subprotocol / Header / First-msg JWT + `companyId` match | `session_status`, `result`, `error`, `navigate`, `download` |
| `/ws/whatsapp/:companyId/` | `WhatsAppInboxPage.tsx`, `AiNotebookPage.tsx`, `ApprovalsCenterPage.tsx` | Subprotocol / Header / First-msg JWT + `companyId` match | `whatsapp_message`, `proposal_created`, `proposal_updated`, `note_processed` (Phase 2 adds targeted client handling) |

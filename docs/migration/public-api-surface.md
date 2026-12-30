# Public and Operational API Surface

This document catalogs registered Express API routes that are not directly invoked from the React SPA source files (`apps/web/src/`), along with the justification for their existence in the public/operational API surface.

## 1. Health & Telemetry Probes
| Method | Route | Classification | Justification |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Operational | Container / Load-Balancer Liveness Probe (HTTP 200). |
| `GET` | `/health/detailed` | Operational | Readiness probe verifying live connectivity to MongoDB and Redis. |
| `GET` | `/metrics` | Operational | Prometheus / OpenTelemetry metrics endpoint for node runtime & latency. |
| `GET` | `/api/v1/health/live` | Operational | Kubernetes-style liveness probe under API v1 prefix. |
| `GET` | `/api/v1/health/ready` | Operational | Kubernetes-style readiness probe under API v1 prefix. |
| `GET` | `/api/v1/health/detailed` | Operational | Scoped system health and memory diagnostics. |
| `GET` | `/api/v1/health/metrics` | Operational | Scoped Prometheus metrics. |
| `GET` | `/api/v1/metrics` | Operational | Alias for root metrics under API v1 mount. |

## 2. Media Asset & File Streaming
| Method | Route | Classification | Justification |
| :--- | :--- | :--- | :--- |
| `GET` | `/media/*` | Public Asset | GridFS / S3 file streaming endpoint for company logos, CSV exports, and attachments. |

## 3. Contact & Inbound Hooks
| Method | Route | Classification | Justification |
| :--- | :--- | :--- | :--- |
| `POST` | `/contact` | Public Inbound | Public landing page / external contact inquiry submission. |
| `ALL`  | `/contact` | Public Inbound | Method guard for public contact endpoint. |
| `POST` | `/api/v1/contact` | Public Inbound | API v1 scoped contact endpoint. |
| `ALL`  | `/api/v1/contact` | Public Inbound | Method guard for API v1 contact endpoint. |
| `GET`  | `/api/v1/webhooks/whatsapp` | Public Inbound | Meta WhatsApp Cloud API webhook hub verification endpoint. |
| `POST` | `/api/v1/webhooks/whatsapp` | Public Inbound | Meta WhatsApp Cloud API signed webhook event intake (HMAC-SHA256 verified). |

## 4. API-First & Reporting Endpoints
| Method | Route | Classification | Justification |
| :--- | :--- | :--- | :--- |
| `GET`  | `/api/v1/profile` | API Surface | RESTful profile retrieval for CLI, mobile, or external integrations. |
| `GET`  | `/api/v1/profile/settings` | API Surface | RESTful profile settings retrieval. |
| `GET`  | `/api/v1/inventory/warehouse-summary` | API Surface | Legacy route alias for `/api/v1/inventory/meta/warehouse-summary`. |
| `GET`  | `/api/v1/workers/:worker_id` | API Surface | RESTful individual worker detail fetch. |
| `POST` | `/api/v1/bills` | API Surface | Generic bill creation endpoint delegating to pakka/kacha. |
| `ALL`  | `/api/v1/bills/pakka` | API Surface | Method rejection guard for non-POST requests to pakka creation. |
| `ALL`  | `/api/v1/bills/kacha` | API Surface | Method rejection guard for non-POST requests to kacha creation. |
| `POST` | `/api/v1/bills/:id/reopen-profit` | API Surface | Admin/correction endpoint to reopen confirmed profit calculation. |
| `GET`  | `/api/v1/dashboard/overview` | API Surface | Consolidated dashboard overview payload for batch consumers. |
| `GET`  | `/api/v1/dashboard/summary` | API Surface | Legacy standalone KPI summary endpoint preserved for API consumers; SPA uses consolidated `/overview`. |
| `GET`  | `/api/v1/dashboard/rev-exp` | API Surface | Legacy standalone revenue-vs-expense endpoint preserved for API consumers; SPA uses consolidated `/overview`. |
| `GET`  | `/api/v1/dashboard/profit-trends` | API Surface | Legacy standalone profit-trend endpoint preserved for API consumers; SPA uses consolidated `/overview`. |
| `GET`  | `/api/v1/dashboard/workers` | API Surface | Legacy standalone worker-payments endpoint preserved for API consumers; SPA uses consolidated `/overview`. |
| `GET`  | `/api/v1/dashboard/top-workers` | API Surface | Legacy standalone top-workers endpoint preserved for API consumers; SPA uses consolidated `/overview`. |
| `GET`  | `/api/v1/dashboard/export/:type` | API Surface | CSV/Excel report streaming download endpoint for dashboard analytics. |
| `GET`  | `/api/v1/inventory/movements` | API Surface | Audit and ledger retrieval endpoint for stock movements (raw issues, returns, production, shipments). |
| `GET`  | `/api/v1/ai/config` | API Surface | Public capabilities and available model configuration for AI assistant. |
| `POST` | `/api/v1/ai/command` | API Surface | HTTP REST fallback for AI command execution (alongside WebSocket). |
| `POST` | `/api/v1/bills/:id/share-whatsapp` | API Surface | Backward-compatible bill PDF WhatsApp dispatch alias alongside `/api/v1/bills/:id/whatsapp`. |
| `GET`  | `/api/v1/whatsapp/contacts` | API Surface | Authenticated company-scoped WhatsApp contacts list. |
| `GET`  | `/api/v1/business-notes/:id` | API Surface | Individual immutable business note and linked proposals retrieval. |
| `GET`  | `/api/v1/business-actions/:id` | API Surface | Individual business action proposal detail and before/after snapshot retrieval. |
| `GET`  | `/api/v1/ledger/entries` | API Surface | Append-only financial journal entries list for accounting reconciliation. |
| `GET`  | `/api/v1/ledger/reconcile` | API Surface | Ledger-to-bill-payment and worker pay_record reconciliation report. |
| `POST` | `/api/v1/ledger/groups/:groupId/reverse` | API Surface | Owner/admin compensating reversal entry creation for a journal group. |
| `POST` | `/api/v1/auth/signup` | Compatibility Guard | Legacy public signup endpoint returning 403 `PUBLIC_SIGNUP_DISABLED` in private single-company mode. |
| `GET`  | `/api/v1/roles/permissions` | API Surface | RBAC permission matrix catalog endpoint used alongside `/roles/` management. |
| `ALL`  | `/api/v1/audit-logs*` | Append-Only Guard | Method guard enforcing `405 Method Not Allowed` on any mutation attempt against immutable audit logs. |

## 5. Deprecated Server-Rendered Django Shadow Routes (`NEEDS-TRAFFIC-EVIDENCE`)
These routes are registered in Express to monitor uncataloged legacy traffic. They set `X-InsightLoop-Shadow-Route: legacy-django-view` and respond with 404 JSON while logging access hits to Pino structured logs.
| Method | Route | Classification | Justification |
| :--- | :--- | :--- | :--- |
| `ALL`  | `/login` | Shadow Route | Django legacy server-rendered login view monitor. |
| `ALL`  | `/dashboard` | Shadow Route | Django legacy server-rendered dashboard HTML view monitor. |
| `ALL`  | `/dashboard/api/*` | Shadow Route | Django legacy session-based dashboard API endpoints. |
| `ALL`  | `/distribution/*` | Shadow Route | Django legacy pay/material distribution HTML views monitor. |
| `ALL`  | `/user/*` | Shadow Route | Django legacy user profile/billing/settings HTML views monitor. |
| `ALL`  | `/aiexport` | Shadow Route | Django legacy server-rendered AI assistant HTML view monitor. |
| `ALL`  | `/aiexport/*` | Shadow Route | Django legacy AI export HTML views monitor. |
| `ALL`  | `/auth/google/callback` | Shadow Route | Django legacy OAuth server-side callback monitor. |

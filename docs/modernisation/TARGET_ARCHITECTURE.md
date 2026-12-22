# InsightLoop: Target Architecture Specification

**Status:** IN PROGRESS (Phase 1 Implemented/Tested Locally; Phases 2–6 Planned/In Execution)  
**Target Stack:** React 19 + TanStack Query v5 | Node.js 22+ API & Dedicated Worker | Redis (Caching, Rate Limit, Locks, Pub/Sub, BullMQ) | Cloudflare R2 (`@aws-sdk/client-s3`) | PostgreSQL 17 + Drizzle ORM  

---

## 1. Hosting & Co-Location Strategy (Phase 1.1)

| Layer | Legacy Setup | Target Production Setup | Region / Co-Location Rationale |
| :--- | :--- | :--- | :--- |
| **API Web Service** | Render Free/Single service (`render-blueprint.yaml`) | Always-on paid compute (`plan: standard`, zero sleep-to-zero) in **Mumbai (`ap-south-1` / Railway/ECS Mumbai)** or closest Render region (**`singapore`**) | Historical `perf_live.txt` cold-start was 26.8s–43.2s. Always-on hosting in `ap-south-1` / `singapore` co-located with primary DB eliminates sleep-to-zero and cross-continent RTT. |
| **Background Worker** | In-memory `setImmediate` inside web process | Dedicated always-on Worker process running BullMQ consumers | Prevents WhatsApp media downloads, AI LLM calls, PDF/email tasks from competing with synchronous ERP API event loop or losing queued jobs on deploy restarts. |
| **Primary Database** | MongoDB Atlas (transitional replica set) | Managed PostgreSQL 17 (`ap-south-1`) with Drizzle ORM & Row-Level Security | Strong ACID foreign keys, `NUMERIC(14,2)` financial precision, SQL aggregations, zero mixed `ObjectId`/string references. |
| **Cache & Queue** | Unused `ioredis` stub | Managed Redis (`ap-south-1`) | Company-scoped read caching, sliding/distributed rate limiters, WS pub/sub fan-out, distributed locks, BullMQ broker. |
| **Object Storage** | MongoDB GridFS `app_media` | Cloudflare R2 via `@aws-sdk/client-s3` + presigned URLs (GridFS read fallback during migration) | Offloads binary assets from database storage and leverages R2 edge egress without Mongo document bloat. |
| **Frontend SPA** | Vercel (`vercel.json`) | Vercel Edge CDN + TanStack Query v5 client cache + targeted WS invalidation | Keeps layout/sidebar mounted permanently (`App.tsx`), eliminates redundant dashboard polling and full-page reloads. |

*(Production cloud plan/region moves and credential provisioning remain deployment actions requiring explicit human approval.)*

---

## 2. Backend & Data Architecture Targets

1. **Async Authentication (`apps/api/src/utils/crypto.ts`, `apps/api/src/modules/auth/`) — TESTED LOCALLY**:
   - New passwords & gradual login upgrades use async Argon2id (`argon2`, `m=19456, t=2, p=1`, configurable via `env.ts`), freeing the Node event loop.
   - Legacy Django/Node `pbkdf2_sha256$...` hashes verify asynchronously via `crypto.pbkdf2` + `timingSafeEqual` and transparently rehash on successful login when `REHASH_PASSWORDS_ON_LOGIN=true`.
   - Indexed exact lowercase email lookup replaces unindexed regex scans.
2. **ACID Transaction Propagation (`apps/api/src/db/transaction.ts`, `apps/api/src/db/mongo.ts`) — TESTED LOCALLY**:
   - Transitional Mongo phase propagates `ClientSession` automatically across `AsyncLocalStorage` into `getCollection()` proxies (`bills.service.ts`, `workers.service.ts`, `approvals.service.ts`, `auth.service.ts`).
   - Phase 4 target replaces Mongo sessions with PostgreSQL transactions (`db.transaction(...)`) and double-entry `NUMERIC(14,2)` checks (`Total Debits = Total Credits`).
3. **Resilience & Observability (`apps/api/src/server.ts`, `apps/api/src/db/mongo.ts`) — IMPLEMENTED**:
   - Explicit pool bounds (`MONGODB_MAX_POOL_SIZE=50`, `MONGODB_MIN_POOL_SIZE=5`), selection/socket timeouts, deduplicated parallel `ensureIndexes()`, and bounded HTTP `requestTimeout` / `headersTimeout` / `keepAliveTimeout`.
4. **Caching, Queues & Object Storage (Phase 3 — NOT_STARTED)**:
   - Redis-backed company-isolated cache + stampede guard, distributed rate limiters, distributed `withBillLineLock`, BullMQ webhook/AI/notebook/email queues, real S3/R2 storage driver.
5. **Frontend State & Performance Architecture (Phase 2 — NOT_STARTED)**:
   - TanStack Query v5 (`QueryClient` keyed by `(companyId, userId)`), single `/dashboard/overview` consumption + targeted WS invalidation/patching, persistent layout/sidebar outside nested `<Suspense>`, debounced searches, valid Tailwind palette tokens, and Inter webfont loading.

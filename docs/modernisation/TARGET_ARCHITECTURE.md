# InsightLoop: Target Architecture & Express vs Fastify v5 Evaluation

**Status:** TESTED Locally (API, Worker, Frontend, Redis, R2/GridFS, and PostgreSQL 17 Verified; Cloud Hosting Cutover Pending Human Approval)  
**Target Region:** Mumbai (`ap-south-1` / Render Mumbai / managed PostgreSQL 17 co-located with API & Redis)

---

## 1. High-Level System Topology

```mermaid
flowchart LR
  Web["apps/web (React 19, Vite 6, TanStack Query v5, RHF+Zod)"] -->|HTTPS JSON + JWT| API["apps/api (Hardened Express 4.21, Node 24)"]
  Web -->|Coalesced WS Hub /ws/dashboard & /ws/whatsapp| API
  API -->|Primary or Phased Cutover: DB_BACKEND| PG["PostgreSQL 17 (Drizzle ORM, 31 tables, FORCE RLS)"]
  API -->|Rollback Source / Pre-Cutover| Mongo["MongoDB (Replica Set rs0)"]
  API -->|Read Cache, Lua Locks, Sliding Rate Limit, WS Pub/Sub| Redis["Redis (ioredis + BullMQ)"]
  API -->|Enqueue Slow/Retryable Work| Worker["apps/api/src/worker.ts (BullMQ Worker Process)"]
  Worker -->|WhatsApp, AI Order/Note, SMTP| PG
  Worker -->|Media Fetch / Presigned URLs| R2["Cloudflare R2 (S3 SDK) + GridFS Fallback"]
  API -->|Media Uploads / PDF Streaming| R2
```

---

## 2. Backend Framework Evaluation: Retain Express vs Migrate to Fastify v5

Per Phase 5 architectural requirements, Fastify v5 was evaluated against the live Express 4.21 codebase (`apps/api/src/app.ts`) based on measured operational impact and migration risk:

### Findings from Code & Benchmark Analysis

1. **Surface Area & Middleware Coupling:**
   - `105` registered Express route endpoints across `14` modules rely on `Router` middleware stacks, `req.companyId` / `req.user` augmentations, `multer` streaming uploads (`apps/api/src/modules/profile/profile.routes.ts`), raw HTTP body signature capture (`verify` hook on `/api/v1/webhooks/whatsapp` in `apps/api/src/app.ts`), `helmet`, `compression`, `cors`, and WebSocket `upgrade` interception on Node `http.Server` (`apps/api/src/server.ts`).
   - All `71` backend integration test suites (`431` tests), static contract audits (`scripts/check_wiring.mjs`, `scripts/run_contract_suite.mjs`), and `@insightloop/shared` Zod middleware (`apps/api/src/middleware/validate.ts`) bind directly to Express `app`.
2. **Performance Reality vs Rewrite Risk:**
   - Measured cached `/api/v1/dashboard/overview` median latency on hardened Express + Redis is `1.81 ms` (Phase 3 measurement; full Phase 6 comparative benchmark suite covers both MongoDB and PostgreSQL 17).
   - Replacing Express with Fastify v5 would require rewriting `105` route definitions, `@fastify/multipart` upload handling, webhook raw body buffering, custom rate limiter/error handlers, and test harness adapters (`supertest`) primarily for synthetic framework serialization gains (~`0.05–0.15 ms` per request), while risking regressions across financial mutations, raw HMAC webhooks, and error envelopes (`errorHandler.ts`).

### Engineering Decision

- **Decision:** **Retain hardened Express (`4.21.2`)** with strict layered module separation (`routes -> controller -> service -> repository`), Zod schema validation (`packages/shared/src/schemas/` + `apps/api/src/middleware/validate.ts`), and clean `mongodb@^7.10.1` / `axios@^1.23.0` / `vite@^6.4.6` security upgrades (`0` high/critical `pnpm audit` vulnerabilities).
- **Re-evaluation Trigger:** Revisit Fastify v5 only if per-pod synthetic HTTP JSON serialization headroom becomes a measured CPU bottleneck after database queries, PDF rendering, and LLM calls are already horizontally scaled.

---

## 3. Target Data, Caching, Worker & Storage Layers

| Layer | Technology & Implementation | Key Operational Properties |
| :--- | :--- | :--- |
| **Database (Target)** | PostgreSQL 17 + Drizzle ORM (`apps/api/src/db/postgres.ts`, `apps/api/src/db/pg/router.ts`) | `31` normalized tables, `BigInt` minor-unit money math (`apps/api/src/utils/decimal.ts`), `AsyncLocalStorage<PgTx>` ACID transactions, `27`-table `FORCE ROW LEVEL SECURITY`, module-by-module routing via `DB_BACKEND` & `PG_MODULES` |
| **Caching & Coordination** | `ioredis` (`apps/api/src/db/redis.ts`, `apps/api/src/services/cache.service.ts`) | Tenant-scoped cache keys with single-flight stampede protection, atomic Lua sliding-window rate limits, distributed bill-line locks, cross-instance WS fanout pub/sub |
| **Async Workers** | BullMQ (`apps/api/src/queues/queue.config.ts`, `apps/api/src/worker.ts`) | Independent restartable worker daemon for WhatsApp webhooks/media (per-conversation distributed lock), AI extraction, AI Notebook (`INTERPRETING` -> WS event), SMTP email, and `dead_letter_jobs` tracking |
| **Object Storage** | Cloudflare R2 `@aws-sdk/client-s3` (`apps/api/src/modules/storage/storage.service.ts`) | Presigned GET/PUT URLs, SHA-256 verification, MIME/size guards, non-destructive `scripts/migrate_gridfs_to_r2.mjs` migration with GridFS dual-read fallback |
| **Frontend State** | React 19 + TanStack Query v5 + RHF (`apps/web/src/lib/queryClient.tsx`, `apps/web/src/lib/wsHub.ts`) | `(userId, companyId)` isolated query cache, single-flight `/dashboard/overview`, coalesced reference-counted WebSocket invalidation, persistent `DashboardLayout` shell |

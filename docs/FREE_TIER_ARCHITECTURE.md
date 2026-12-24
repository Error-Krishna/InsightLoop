# InsightLoop: Zero-Cost (₹0) Free-Tier Infrastructure Architecture

**Status:** DESIGNED & CODE-VERIFIED Locally (Cloud Account Provisioning & External Deployment Awaiting Human Approval)  
**Monthly Cost:** ₹0 (Zero billing, zero paid trials, zero payment-card-gated add-ons required)  
**Primary Runtime Database:** PostgreSQL 17 (`DB_BACKEND=postgres`)

---

## 1. Selected Service Stack, Limitations & Code Fallbacks

| Layer | Selected ₹0 Free-Tier Option | Alternatives Evaluated | Exact Free-Tier Limits & Caveats | Purpose in InsightLoop | Safe Fallback / Mitigation Implemented |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Frontend SPA** | **Cloudflare Pages Free** *(or **Vercel Hobby**)* | Netlify Free, Render Static | Cloudflare Pages: ₹0, unlimited bandwidth & requests, commercial use allowed. Vercel Hobby (`vercel.json`): ₹0, 100 GB/mo bandwidth, non-commercial ToS. | Serves React 19 + Vite static bundle (`apps/web/dist`) with SPA rewrite rules. | Standard static Vite build works identically on Cloudflare Pages or Vercel. |
| **API + WebSockets** | **Render Free Web Service** *(or **Koyeb Free**)* | Fly.io (requires billing card), Railway (trial expires) | Render Free (`plan: free`): 512 MB RAM, 0.1 shared CPU, 750 free hrs/mo, **spins down after 15 min idle** (~30–55s cold start), **ephemeral local disk** wiped on restart. No guaranteed SLA or always-on background worker. | Runs hardened Express 4.21 API + WebSocket gateway (`apps/api/dist/server.js`). | Extended client timeout in `apps/web/src/lib/api.ts`, persistent `STORAGE_DRIVER=postgres` (never writes user uploads to ephemeral disk), graceful `SIGTERM` drain, single-process mode (`PG_POOL_MAX=10`). |
| **PostgreSQL 17** | **Neon Free Tier** *(or **Supabase Free**)* | Render Free PG (**rejected**: expires & deletes after 30 days) | Neon Free: **0.5 GB storage**, 100 CU-hrs/mo compute, auto-suspends after 5 min idle (~500ms–2s wake), pooled connections via PgBouncer, zero credit card. Supabase Free pauses after 7 days inactivity (500 MB DB). | Single authoritative datastore (`32` tables including `storage_objects`), `FORCE ROW LEVEL SECURITY`, ACID financial ledger & sequences. | Built-in `prepare: false` (`apps/api/src/db/postgres.ts`) supports PgBouncer `-pooler` endpoints; `PG_POOL_MAX=10` avoids exhausting free pooler slots; 5 MB upload cap preserves the 0.5 GB cap. |
| **Redis / Caching** | **Optional / Disabled by Default (`REDIS_URL=""`)** *(or **Upstash Redis Free** later)* | Redis Cloud Free, Render Key-Value Free (25 MB ephemeral) | Upstash Free gives 256 MB / 500k cmds/mo (zero card), whereas skipping Redis removes an extra external failure point for early real-user launch. | Optional dashboard cache, cross-node WS pub/sub, BullMQ broker. | Built-in graceful fallback: `CacheService` queries PG directly, `rateLimiter.ts` uses bounded `Map` (10k entry cap), `distributedLock.ts` uses local async mutex inside PG TX, `QUEUE_ENABLED=false`. |
| **Background Workers** | **Disabled in Single-Process Mode (`QUEUE_ENABLED=false`)** | Render Background Worker (**paid $7/mo+** — excluded) | Free tiers generally do not provide persistent dedicated worker containers alongside web APIs. | Async AI Notebook & contact emails when Redis + worker are enabled. | `NotebookService` and `ContactService` automatically execute inline cleanly when `QUEUE_ENABLED=false` (returns immediate HTTP response cleanly). |
| **File & Image Storage** | **PostgreSQL `storage_objects` BYTEA (`STORAGE_DRIVER=postgres`)** | Cloudflare R2 (**requires payment card on setup** — excluded for strict zero-card rule), local disk (**ephemeral** — unsafe) | Shares Neon/Supabase **0.5 GB DB storage cap**. Not suitable for large multi-GB video libraries without object storage later. | Stores company logo, stamp, signature & inventory images durably across Render restarts & sleeps (`<= 5 MB` per file). | `STORAGE_DRIVER=s3` + `S3StorageDriver` remains intact for zero-code migration to Cloudflare R2 / Supabase S3 once object storage is provisioned. |
| **DNS & TLS** | **Provider Managed HTTPS (`*.pages.dev` / `*.onrender.com`)** or Cloudflare DNS Free | Custom paid DNS | Free subdomains automatically include managed TLS certificates; zero cost. | Encrypted HTTPS + `wss://` WebSockets between browser & API. | Custom domain can be layered later via CNAME in Cloudflare Free DNS at ₹0. |

---

## 2. Explicit Free-Tier Realities (No Overclaiming)

1. **Cold Starts:** On Render Free + Neon Free, the first request after 15 minutes of inactivity can take **30–55 seconds** while the container and DB compute wake up. Once awake, API latency matches steady-state benchmarks (`<10 ms` core DB routes).
2. **Storage Ceiling:** At `0.5 GB` (`512 MB`), a healthy ERP deployment storing ~10k invoices, ledger entries, and compressed logos/stamps (`<= 5 MB` upload limit, typically `50–200 KB` per PNG/SVG) uses <10–20% capacity. Heavy document archiving requires upgrading `STORAGE_DRIVER=s3` later.
3. **No Built-in Automated Snapshots on Free Compute:** Neon Free maintains short-window point-in-time history (limited hours on Free), so operators should run scheduled manual `pg_dump` exports before major upgrades.
4. **No Multi-Instance Horizontal Auto-Scaling on ₹0:** Without Redis, in-memory rate limiting and WebSocket pub/sub assume a single API container (matches Render Free's 1-instance limit). Adding Upstash Redis Free (`REDIS_URL`) immediately enables multi-instance coordination cleanly.

---

## 3. Simplicity & Single-Process Topology

```text
[Browser (Cloudflare Pages / Vercel Hobby)]
        │  HTTPS REST (/api/v1/*, /media/*) + WSS (/ws/*)
        ▼
[Render Free Web Service — Single Node 22 Process]
  ├── Express 4.21 API + WebSocket Gateway
  ├── PgStorageDriver (/media/* served from PG BYTEA)
  ├── Inline Notebook / Contact execution (QUEUE_ENABLED=false)
  └── Bounded In-Memory Rate Limiter & Cache Fallback (REDIS_URL="")
        │  TLS PostgreSQL Pool (PG_POOL_MAX=10, FORCE RLS)
        ▼
[Neon Free PostgreSQL 17 (32 Relational + Storage Tables)]
```

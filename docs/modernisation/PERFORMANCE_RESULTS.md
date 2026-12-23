# InsightLoop: Performance Benchmark Results

**Status:** IN PROGRESS — Phases 1–3 Verified & Measured; Final PostgreSQL Benchmarks Pending Phases 4–6  

---

## 1. Phase 1 vs Phase 0 Local Parity Benchmarks (`node scripts/measure_local_perf.mjs`)

**Test Conditions:** Production build (`NODE_ENV=production`), Node `v24.19.0`, local MongoDB `v8.2.5` single-node replica set (`rs0`), 10 sequential calls per endpoint (`apps/api/dist/server.js`).

| Endpoint | Phase 0 Min / Median / Max (ms) | Phase 1 Min / Median / Max (ms) | Delta (Median) | Root Optimizations Applied |
| :--- | :---: | :---: | :---: | :--- |
| `GET /health` | 0.87 / 2.47 / 5.70 | 1.60 / 1.92 / 2.05 | **-22.3%** | Non-blocking event loop + HTTP keep-alive/timeout tuning |
| `POST /api/v1/auth/signup` | 82.93 / 88.33 / 185.96 | 22.72 / 23.87 / 43.82 | **-73.0%** (~3.7x faster) | Async `argon2id` (`m=19456, t=2, p=1`) off event loop + exact email check |
| `POST /api/v1/auth/login` | 75.36 / 83.01 / 138.30 | 21.35 / 22.91 / 28.30 | **-72.4%** (~3.6x faster) | Exact indexed lowercase email lookup + async Argon2id verify |
| `GET /api/v1/dashboard/overview` | 4.38 / 4.83 / 66.86 | 3.75 / 4.04 / 60.30 | **-16.4%** | Combined `$facet` / single-pass summary & bill-count aggregations |
| `GET /api/v1/bills` | 2.27 / 2.47 / 6.37 | 2.30 / 2.45 / 3.93 | **-0.8%** | Reduced max tail + optional pagination support |
| `GET /api/v1/workers` | 2.41 / 2.79 / 4.72 | 1.20 / 2.51 / 3.63 | **-10.0%** | Single-roundtrip `findOneAndUpdate` + optional pagination |
| `GET /api/v1/inventory/finished` | 1.98 / 2.65 / 5.02 | 0.84 / 2.04 / 2.44 | **-23.0%** | Eliminated N+1 in semi-finished/warehouse summary & counter regex scan |
| `GET /api/v1/bills/:id/pdf` | 21.02 / 27.35 / 58.88 | 19.60 / 23.41 / 43.89 | **-14.4%** | Pool warmth + single-roundtrip counter sequence |

*Note: Production Render (`docs/migration/evidence/perf_live.txt`) warm baseline had `signup` at `1681.9ms` and `login` at `1590.9ms` largely due to single-core sync `pbkdf2Sync` (600,000 iterations) + Render Free cold sleeps (`26.8s–43.2s`). Phase 1 local measurements prove auth compute latency fell by >72% and moves password hashing completely off Node's event loop.*

---

## 2. Phase 2 Frontend Performance Results (`apps/web`)
- **Dashboard Initial Request Consolidation:** Reduced initial `/dashboard` REST fan-out from **6 concurrent requests** (`/summary/`, `/rev-exp/`, `/profit-trends/`, `/workers/`, `/top-workers/`, `/overview/`) down to **1 consolidated `/dashboard/overview/` query** with direct WebSocket cache hydration (`setQueryData`), verified by `test/pages/dashboard.test.tsx`.
- **WebSocket Deduplication:** Consolidated ad-hoc per-page WebSocket clients into reference-counted `useTenantWsEvent` (`apps/web/src/lib/wsHub.ts`) with `150ms` coalesced invalidation and filtering of `whatsapp.connected` handshake ACK frames (eliminating duplicate mount fetches and cross-tab reconnect storms).
- **Navigation Shell Persistence:** Eliminated full-shell `<Suspense>` unmount flashes by rendering `<DashboardLayout>` eagerly and scoping `<Suspense>` around `<Outlet />`.
- **Memory & Keystroke Latency:** Replaced per-keystroke `structuredClone` calls on `ApprovalsCenterPage` with shallow immutable updaters, added `useDebouncedValue` on server search queries, `useDeferredValue` on client table filters, and `TablePagination` (25 rows/page on large bills/workers lists, 24 cards/page on inventory).
- **Bundle & Verification:** `vite build` succeeded in `2.37s` (`useQuery` shared chunk `9.53 kB` / `3.41 kB` gzip; Inter font weights bundled cleanly via `@fontsource/inter`). `29/29` test suites (`136/136` tests) passed.

---

## 3. Phase 3 Redis Caching, BullMQ Workers & Cloudflare R2 (`apps/api`)
**Test Conditions:** Production build (`NODE_ENV=production`), `REDIS_URL=redis://127.0.0.1:6379`, `DASHBOARD_CACHE_TTL_SEC=30`, local MongoDB `v8.2.5` (`rs0`), `redis-server v8.8.0`, 10 sequential calls per endpoint (`node scripts/measure_local_perf.mjs`).

| Endpoint | Phase 1 Uncached Median (ms) | Phase 3 Redis Warm Median (ms) | Min / Median / Max (ms) | Improvement vs Phase 0 / Phase 1 |
| :--- | :---: | :---: | :---: | :--- |
| `GET /api/v1/dashboard/overview` | 4.04 | **1.81** | 1.75 / 1.81 / 42.95 | **-62.5% vs Phase 0**, **-55.2% vs Phase 1** |
| `GET /health` | 1.92 | **1.87** | 1.05 / 1.87 / 2.10 | Live Redis ping + Mongo ping verified |
| `GET /api/v1/inventory/finished` | 2.04 | **2.05** | 0.71 / 2.05 / 2.75 | Consistent fast read path |
| `GET /api/v1/workers` | 2.51 | **2.44** | 2.09 / 2.44 / 3.42 | Distributed Redis lock for bill allocations |
| `GET /api/v1/bills` | 2.45 | **2.47** | 1.38 / 2.47 / 3.59 | Non-blocking rate limiter (`consumeRedisWindow`) |

- **Async Offloading & Stampede Protection:** `CacheService` single-flight coalesces concurrent cold cache misses (`1` loader call per N concurrent requests on same `(companyId, namespace, key)`), `rateLimiter.ts` executes atomic Redis Lua `INCR`/`PEXPIRE` with bounded fallback maps (`MAX_FALLBACK_ENTRIES = 10_000`), and `queue.config.ts` / `worker.ts` offload AI Notebook interpretation (`INTERPRETING` status + WebSocket `'notebook.note_processed'`), WhatsApp media/message processing, and outbound email onto durable BullMQ queues with `dead_letter_jobs` archival.

## 4. Pending Measurements (Phases 4–6)
- **Phase 4–6 (`IN_PROGRESS` next)**: PostgreSQL 17 `p50`/`p95`/`p99` query latency, SQL query counts per endpoint, Redis hit/miss ratio under full mixed workload, CPU/RSS memory profile, and final comparative benchmarks.

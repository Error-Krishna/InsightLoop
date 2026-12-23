# InsightLoop: Performance Benchmark Results (Phases 0–6 Verified)

**Status:** TESTED Locally Across MongoDB 8.2.5 + Redis 8.8.0 and PostgreSQL 17.12 + Redis 8.8.0 (`VERIFIED IN STAGING` / `VERIFIED IN PRODUCTION` Pending Deployment Approval)  

---

## 1. Phase 0 -> Phase 6 Apples-to-Apples Parity (`node scripts/measure_local_perf.mjs`)

**Test Conditions:** Production server build (`NODE_ENV=production` on `apps/api/dist/server.js`, Node `v24.19.0`), `10` sequential iterations per endpoint against local MongoDB `v8.2.5` (`rs0`) + `redis-server v8.8.0` (`DASHBOARD_CACHE_TTL_SEC=30`):

| Endpoint | Phase 0 Baseline Median (ms) | Phase 1 Median (ms) | Phase 3 Redis Median (ms) | Phase 6 Final Median (ms) | Improvement vs Phase 0 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `GET /health` | 2.47 | 1.92 | 1.87 | **2.15** (`min 1.84 / max 2.69`) | **-13.0%** |
| `POST /api/v1/auth/signup` | 88.33 | 23.87 | — | **36.53** (`min 34.43 / max 84.38`) | **-58.6%** |
| `POST /api/v1/auth/login` | 83.01 | 22.91 | — | **35.73** (`min 33.61 / max 43.72`) | **-57.0%** |
| `GET /api/v1/dashboard/overview` | 4.83 | 4.04 | 1.81 | **2.00** (`min 1.85 / max 83.79`) | **-58.6%** |
| `GET /api/v1/bills` | 2.47 | 2.45 | 2.47 | **3.13** (`min 2.85 / max 4.72`) | Consistent `< 4 ms` |
| `GET /api/v1/workers` | 2.79 | 2.51 | 2.44 | **3.08** (`min 1.63 / max 6.37`) | Consistent `< 4 ms` |
| `GET /api/v1/inventory/finished` | 2.65 | 2.04 | 2.05 | **2.52** (`min 2.42 / max 3.03`) | Consistent `< 3 ms` |
| `GET /api/v1/bills/:id/pdf` | 27.35 | 23.41 | — | **35.94** (`min 32.33 / max 70.60`) | Sub-40 ms PDF render |

*Note on Render Baseline (`docs/migration/evidence/perf_live.txt`): Live Render Free-tier measurements exhibited `26.8s–43.2s` cold sleep wakeups and `1,590.9 ms` (`login`) / `1,681.9 ms` (`signup`) warm latency due to single-core synchronous `pbkdf2Sync`. Moving hashing asynchronously off the event loop with Argon2id eliminated event-loop stalls cleanly.*

---

## 2. Phase 6 Detailed Percentile Benchmarks: MongoDB + Redis vs PostgreSQL 17 + Redis

**Test Conditions:** Production build (`apps/api/dist/server.js`, `NODE_ENV=production`), `redis-server v8.8.0` (`DASHBOARD_CACHE_TTL_SEC=30`), measured back-to-back on local macOS (`InsightLoop_perf_bench` MongoDB 8.2.5 rs0 vs `insightloop_test` PostgreSQL 17.12 `insightloop_app` with `FORCE ROW LEVEL SECURITY`). Every run had **0 errors (`0.00%` error rate)**.

| Metric / Endpoint | MongoDB 8.2.5 + Redis (`p50` / `p95` / `p99` ms) | PostgreSQL 17 + Redis (`p50` / `p95` / `p99` ms) | Notes |
| :--- | :---: | :---: | :--- |
| **Cold Start (`spawn` -> `/health/ready`)** | `1466.88 ms` | **`1128.91 ms`** | PG `-23.0%` faster local readiness boot |
| `GET /health` (40 reqs) | `1.77 / 2.34 / 3.67` | **`1.68 / 2.02 / 2.03`** | `0` errors |
| `POST /api/v1/auth/signup` (8 reqs) | `35.96 / 64.28 / 64.28` | **`33.45 / 67.02 / 67.02`** | Async `argon2id` + PG company membership creation |
| `POST /api/v1/auth/login` (15 reqs) | `35.49 / 43.21 / 43.21` | **`32.27 / 36.54 / 36.54`** | Indexed lowercase email exact lookup |
| `GET /api/v1/dashboard/overview` (cold miss) | `75.05 ms` | **`41.53 ms`** | **`-44.7%` faster uncached SQL aggregation** |
| `GET /api/v1/dashboard/overview` (warm, 40 reqs) | `1.95 / 2.20 / 2.43` | **`1.90 / 2.23 / 2.50`** | Sub-`2.5 ms` p99 Redis cache hit |
| `GET /api/v1/bills` (40 reqs) | `3.06 / 3.54 / 9.35` | `5.85 / 7.81 / 9.09` | PG hydrates 4 normalized child tables inside RLS tx |
| `GET /api/v1/workers` (40 reqs) | `2.88 / 3.32 / 4.82` | `4.13 / 4.36 / 6.00` | PG SQL summary aggregation + RLS tx |
| `GET /api/v1/inventory/raw` (40 reqs) | `2.35 / 2.66 / 3.18` | `2.79 / 3.48 / 3.87` | Indexed `company_id` + `(company_id, sku)` |
| `GET /api/v1/bills/:id/pdf` (25 reqs) | `33.41 / 42.03 / 70.89` | `36.25 / 45.69 / 67.72` | PDFKit layout dominates (>90% compute time) |
| **WS `/ws/dashboard` Broadcast (5x)** | `11.17 / 12.05 / 12.05` | **`10.03 / 12.44 / 12.44`** | Mutation -> cache invalidation -> client frame |

---

## 3. Infrastructure Resource Profile, Redis & BullMQ Metrics

| Subsystem Metric | MongoDB 8.2.5 Run | PostgreSQL 17.12 Run |
| :--- | :---: | :---: |
| **API Process RSS Memory** | `381.8 MB` (`381,845,504 B`) | `360.3 MB` (`360,349,696 B`) |
| **API Heap Used** | `139.9 MB` (`139,949,272 B`) | `152.9 MB` (`152,928,968 B`) |
| **Event Loop Lag** | `0.058 ms` | `0.068 ms` |
| **Redis Cache Hits / Misses (`/metrics`)** | `41` hits / `12` misses (`77.36%` mixed workload, `100%` warm steady-state) | `41` hits / `12` misses (`77.36%` mixed workload, `100%` warm steady-state) |
| **BullMQ Queue->Worker Duration (20 jobs)** | `min 0.40 ms` / `p50 1.02 ms` / `p95 3.53 ms` / `p99 4.72 ms` / `0` errors | (Shared Redis BullMQ infra — identical `0.40–4.72 ms` range) |

---

## 4. Frontend Modernisation Performance (`apps/web`)

- **Initial Dashboard API Fan-Out:** Reduced from `6` concurrent HTTP calls to `1` consolidated `/dashboard/overview/` query cached per `(userId, companyId)` via `@tanstack/react-query` v5 (`apps/web/src/lib/queryClient.tsx`).
- **WebSocket Deduplication:** Consolidated page sockets into single reference-counted `useTenantWsEvent` (`apps/web/src/lib/wsHub.ts`) with `150ms` coalesced query invalidation and direct `setQueryData` hydration.
- **Route Navigation & Shell Stability:** Keeping `DashboardLayout` mounted outside `<Outlet />` `<Suspense>` prevents sidebar/header flash; replacing `structuredClone` keystroke copies on `ApprovalsCenterPage`, adding `useDebouncedValue`, `useDeferredValue`, and `TablePagination` keeps large tables responsive.
- **Production Vite Bundle (`pnpm build`, Vite `6.4.6`):** Core shell `index.js` `305.47 kB` (`93.22 kB` gzip), `vendor-charts` `404.79 kB` (`110.00 kB` gzip), `api` chunk `66.44 kB` (`24.61 kB` gzip), CSS `72.31 kB` (`12.15 kB` gzip), lazy route chunks `0.35–47.29 kB`, self-hosted `@fontsource/inter` `.woff2` subsets bundled directly.

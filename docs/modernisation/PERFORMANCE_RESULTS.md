# InsightLoop: Performance Benchmark Results

**Status:** IN PROGRESS — Phase 1 Local Parity Benchmarks Measured; Final Re-Benchmarks Pending Phases 2–6  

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

## 2. Pending Measurements (Phases 2–6)
- **Phase 2 (`NOT_STARTED`)**: Frontend navigation latency, dashboard initial request count (6 REST -> 1 `/overview`), WebSocket targeted invalidation latency.
- **Phase 3 (`NOT_STARTED`)**: Redis hit/miss ratio, cached dashboard latency, BullMQ webhook/AI throughput & job duration.
- **Phase 4–6 (`NOT_STARTED`)**: PostgreSQL 17 `p50`/`p95`/`p99` query latency, SQL query counts per endpoint, CPU/RSS memory profile, and full load comparison.

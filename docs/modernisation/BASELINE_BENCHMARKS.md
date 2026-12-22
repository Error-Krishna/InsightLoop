# InsightLoop: Baseline Benchmarks & Quality Gate Measurements (Phase 0)

**Measured Date:** 2026-12-22  
**Baseline Commit:** `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`  
**Local Runtime Environment:** macOS (arm64), Node `v24.19.0`, `pnpm 11.25.0`, local temporary MongoDB `v8.2.5` single-node replica set (`rs0` on `127.0.0.1:27017`)  

---

## 1. Historical Production / Staging Reference (`docs/migration/evidence/perf_live.txt`)

Recorded prior to modernisation against deployed Render + MongoDB Atlas environment:
- **Render Cold Start (`/health`)**: Run 1 `26.8s`, Run 2 `43.2s`
- **Warm `/health` median**: `197.8ms` (`p95`: `310.1ms`)
- **Warm `POST /api/v1/auth/signup` median**: `1681.9ms`
- **Warm `POST /api/v1/auth/login` median**: `1590.9ms`
- **Warm `GET /api/v1/dashboard/overview` median**: `256.8ms`
- **Warm `GET /api/v1/bills` median**: `215.2ms`
- **Warm `GET /api/v1/bills/:id/pdf` median**: `288.2ms`
- **Warm `GET /api/v1/inventory/finished` median**: `215.5ms`
- **Warm `GET /api/v1/workers` median**: `216.2ms`

*(Note: Production Render metrics reflect network + free/cold instance compute; post-modernisation comparisons will be benchmarked on both local parity harness and staging when approved.)*

---

## 2. Measured Local API Latency Baseline (`node scripts/measure_local_perf.mjs`)

Measured locally against production-built `apps/api/dist/server.js` (`NODE_ENV=production`) connected to local MongoDB `v8.2.5` (`rs0`, 10 iterations per endpoint):

| Endpoint | Min (ms) | Median (ms) | Max (ms) | Notes / Bottleneck Observed |
| :--- | ---: | ---: | ---: | :--- |
| `GET /health` | 0.87 | 2.47 | 5.70 | Baseline process responsiveness |
| `POST /api/v1/auth/signup` | 82.93 | 88.33 | 185.96 | Blocks main event loop via sync `pbkdf2Sync(600000)` + sequential inserts |
| `POST /api/v1/auth/login` | 75.36 | 83.01 | 138.30 | Blocks main event loop via sync `pbkdf2Sync(600000)` + regex email scan |
| `GET /api/v1/dashboard/overview` | 4.38 | 4.83 | 66.86 | Cold first call 66.86ms; duplicates queries & lacks Redis cache |
| `GET /api/v1/bills` | 2.27 | 2.47 | 6.37 | Empty/single-bill baseline without pagination limits |
| `GET /api/v1/workers` | 2.41 | 2.79 | 4.72 | Single-worker baseline |
| `GET /api/v1/inventory/finished` | 1.98 | 2.65 | 5.02 | Single-item baseline |
| `GET /api/v1/bills/:id/pdf` | 21.02 | 27.35 | 58.88 | Synchronous PDFKit stream assembly |

---

## 3. Frontend Production Bundle Baseline (`pnpm --filter @insightloop/web build`)

Built in `2.82s` (`2415` modules transformed):

| Bundle / Chunk | Raw Size | Gzip Size | Notes |
| :--- | ---: | ---: | :--- |
| `dist/index.html` | 0.56 kB | 0.33 kB | Missing Google Fonts / `@fontsource/inter` preload |
| `dist/assets/index-*.css` | 62.28 kB | 10.75 kB | Tailwind CSS v4 output (31 `-150` border classes ignored/unresolved) |
| `dist/assets/index-*.js` | 255.84 kB | 79.19 kB | App entry bundle |
| `dist/assets/vendor-charts-*.js` | 404.79 kB | 110.00 kB | Recharts chunk |
| `dist/assets/vendor-react-*.js` | 54.65 kB | 18.19 kB | React + React Router |
| `dist/assets/api-*.js` | 52.74 kB | 19.99 kB | Axios client |
| Largest route chunk (`OrderDetailPage`) | 46.45 kB | 9.83 kB | Followed by `BillManager` (35.44 kB) & `WorkersPage` (31.35 kB) |

---

## 4. Baseline Test & Verification Gate Results (Clean `ab5d234`)

### 4.1 Passing Verification Scripts
- `pnpm build` (5 packages), `pnpm typecheck`, `pnpm lint`: **PASS**
- `pnpm --filter @insightloop/shared test`: **PASS** (2 files, 9 tests, 1.19s; includes 100,036 rounding vectors)
- `pnpm --filter @insightloop/web test`: **PASS** (28 files, 129 tests, 10.15s)
- `pnpm --filter @insightloop/api run test:coverage`: **PASS** (67 test files passed, 406/406 tests passed, 131.18s against local replica set `rs0`)
- `node scripts/check_branch_coverage.mjs`: **PASS** (Total Branch Coverage: `89.3%`, `3947/4420` branches covered; all monitored files meet threshold)
- `node scripts/check_doc_shape.mjs`: **PASS** (9/9 Mongo collections validated)
- `node scripts/e2e_order_flow.mjs`: **PASS** (17/17 E2E steps including parallel concurrency & failure assertions)
- `node scripts/test_tenancy_security.mjs`: **PASS** (12/12 cross-tenant denial probes)
- `node scripts/test_chaos_resilience.mjs`: **PASS** (5/5 fault injection checks)
- `node scripts/check_wiring.mjs`: **PASS** (105 routes, 91 SPA calls, 100% WS reciprocity)
- `node scripts/check_silent_errors.mjs`: **PASS** (0 violations)
- `node scripts/check_citations.mjs`: **PASS** (1191 path citations across 47 `.md` files)
- `node scripts/check_no_python.mjs`: **PASS** (520 tracked files, 0 violations)
- `node scripts/check_render_env_parity.mjs`: **PASS** (55/55 keys aligned)
- `node scripts/check_routed_page_tests.mjs`: **PASS** (21 routed pages + `ErrorBoundary` all cover `[loading, empty, error, success]`)

### 4.2 Pre-Existing Baseline Issues Recorded (Before Any Code Changes)
1. `node scripts/check_web_env_vars.mjs`: **FAIL** — Throws `TypeError: Invalid URL` on `'https://<render-url>'` parsed from `docs/migration/PROGRESS.md` line 63 (`VITE_WS_BASE_URL` example `wss://<render-url>`).
2. `node scripts/check_dependencies_and_dead_code.mjs`: Unused deps / orphan file scan **PASS**, but `pnpm audit --audit-level=high` **FAILS** (`mongodb` `<6.22.0`/`<7.8.0`, `vite` `<6.4.6`, `parse5` `<8.1.1`).

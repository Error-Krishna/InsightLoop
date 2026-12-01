# InsightLoop: Test Execution Guide & Quality Automation Runbook

**Document ID:** `docs/testing/TEST_EXECUTION_GUIDE.md`  
**Date:** 2026-11-24  
**Author:** QA Automation Engineer & DevOps Specialist  
**Status:** Complete  

---

## 1. Prerequisites

Before running the full testing pipeline locally:
- **Node.js**: v22.x or v24.x (`node -v`)
- **pnpm**: v11.x (`pnpm -v`)
- **Docker Compose**: Running local MongoDB 7.0 and Redis containers:
  ```bash
  docker compose up -d
  ```

---

## 2. Quick Command Reference

| Test Scope | Command | Description | Expected Duration |
| :--- | :--- | :--- | :--- |
| **All Test Suites** | `pnpm test` | Runs shared, web, and API test suites concurrently | ~85 seconds |
| **Shared Math Engine** | `pnpm --filter @insightloop/shared test` | Runs 100,036 banker's rounding vector assertions | ~2 seconds |
| **Frontend Component Tests**| `pnpm --filter @insightloop/web test` | Runs 20 RTL page and component integration tests | ~5 seconds |
| **Backend API Integration** | `pnpm --filter @insightloop/api test` | Runs 67 API integration and branch coverage suites | ~80 seconds |
| **Backend Code Coverage** | `pnpm --filter @insightloop/api run test:coverage` | Generates Vitest c8/v8 branch and line coverage reports | ~90 seconds |
| **E2E Make-to-Order Flow** | `node scripts/e2e_order_flow.mjs` | Runs 17-step Make-to-Order lifecycle E2E verification | ~3 seconds |
| **Contract Characterization**| `pnpm test:contracts` | Asserts 70 golden API endpoint contract fixtures | ~4 seconds |
| **Tenancy Security Sweep** | `pnpm test:tenancy` | Executes 12 cross-tenant access and mutation probes | ~3 seconds |
| **Chaos Resilience Suite** | `pnpm test:chaos` | Injects malformed JSON, NoSQL injection, and oversize payloads | ~2 seconds |
| **Full Typecheck** | `pnpm typecheck` | Validates TypeScript types across all 5 workspace packages | ~4 seconds |
| **ESLint Quality Gate** | `pnpm lint` | Enforces linting, security rules, and import hygiene | ~8 seconds |
| **Wiring & Silent Error Gate**| `node scripts/check_wiring.mjs && node scripts/check_silent_errors.mjs` | Verifies route wiring, WS reciprocity, and zero silent failures | ~2 seconds |

---

## 3. Step-by-Step Test Execution Workflows

### 3.1 Running the Complete Continuous Integration Suite Locally
To replicate the full CI gate locally:
```bash
# 1. Typecheck and Lint
pnpm typecheck
pnpm lint

# 2. Architectural Integrity Gates
node scripts/check_no_python.mjs
node scripts/check_wiring.mjs
node scripts/check_silent_errors.mjs
node scripts/check_dependencies_and_dead_code.mjs

# 3. Unit and Integration Test Execution
pnpm test

# 4. Security, Tenancy, and Contract Gates
pnpm test:contracts
pnpm test:tenancy
pnpm test:chaos

# 5. Production Make-to-Order E2E Flow
node scripts/e2e_order_flow.mjs
```

### 3.2 Running Playwright Browser E2E Tests
```bash
# Build frontend and shared libraries
pnpm build

# Run Playwright headless browser tests
pnpm --filter @insightloop/web run test:e2e
```

### 3.3 Recording New Contract Fixtures
When intentional backward-compatible changes are introduced to API endpoints:
```bash
# Reseeds test database and updates golden endpoint JSON files
pnpm test:contracts:record
```

---

## 4. Troubleshooting Test Failures

1. **`MongoNetworkError: connect ECONNREFUSED 127.0.0.1:27017`**:
   - Cause: Local MongoDB container is not running.
   - Solution: Run `docker compose up -d` to spin up `insightloop-mongodb`.
2. **`StartupInvariantError: Schema migration version does not match`**:
   - Cause: Database schema version document is missing or outdated.
   - Solution: Re-seed test database:
     ```bash
     pnpm tsx scripts/seed.ts mongodb://localhost:27017/InsightLoop_test
     ```
3. **`Value mismatch at workers[0].month: expected "..."`**:
   - Cause: Fixtures recorded across calendar month boundary.
   - Solution: Run `pnpm test:contracts:record` to synchronize golden fixtures with current month.

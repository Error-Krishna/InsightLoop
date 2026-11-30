# InsightLoop: Comprehensive Automated Testing Strategy

**Document ID:** `docs/testing/TESTING_STRATEGY.md`  
**Date:** 2026-11-24  
**Author:** Staff QA Automation Engineer & Principal Systems Architect  
**Status:** Complete & Fully Implemented  

---

## 1. Testing Philosophy & Quality Engineering Pyramid

InsightLoop treats automated testing as a strict engineering gate: **no mock implementations of critical business rules, no untested customer journeys, and zero tolerance for flaky assertions**.

```mermaid
flowchart TD
    E2E["1. End-to-End User Journeys (Top Tier)<br/>- scripts/e2e_order_flow.mjs (17-step Make-to-Order lifecycle)<br/>- Playwright Browser Automation"]
    
    Contracts["2. Contract Parity & Security Gates<br/>- scripts/run_contract_suite.mjs (70 golden contract assertions)<br/>- scripts/test_tenancy_security.mjs (Multi-tenant isolation probes)<br/>- scripts/test_chaos_resilience.mjs (Fault injection & chaos attacks)"]
    
    Integration["3. Backend Integration & API Coverage<br/>- 67 Vitest suites in apps/api/test/<br/>- In-memory MongoDB replica sets<br/>- Schema parity, snapshot parity, PDF vector checks"]
    
    Frontend["4. Frontend Component RTL Integration<br/>- 20 Vitest suites in apps/web/test/pages/<br/>- 4 lifecycle states verified: [loading, empty, error, success]"]
    
    Unit["5. Mathematical Compatibility Engine (Foundation)<br/>- 100,036 golden banker's rounding vectors in packages/shared<br/>- Decimal.js high-precision financial algebra"]
    
    E2E --> Contracts
    Contracts --> Integration
    Integration --> Frontend
    Frontend --> Unit
```

---

## 2. Test Suite Taxonomy & Coverage Matrix

### 2.1 Foundation Layer: Isomorphic Mathematical Calculations
- **Location**: `packages/shared/test/math.test.ts`
- **Scope**:
  - Validates 100,036 golden test vectors comparing Python `round(x, 2)` (banker's round-half-to-even) with TypeScript Decimal.js `roundPy()`. Zero discrepancies tolerated.
  - Verifies exact bill grand totals, tax percentages, suggested profit margins, worker wage balances, and metric percentage changes.
  - 100% mutant kill rate under Stryker mutation testing.

### 2.2 Frontend Component & Lifecycle Layer
- **Location**: `apps/web/test/pages/` and `apps/web/test/components.test.tsx`
- **Scope**:
  - Tests all 19 routed pages plus `ErrorBoundary` across all 4 lifecycle states:
    1. **Loading state**: Verifies spinner/skeleton render without layout shifts.
    2. **Empty state**: Verifies meaningful placeholder text and call-to-action buttons.
    3. **Error state**: Verifies error toast notifications, graceful recovery, and absence of raw technical exceptions.
    4. **Success state**: Verifies data table rendering, metric cards, charts, and modal interactions.
  - Single-flight refresh token mutex verification (`apps/web/test/auth_mutex.test.ts`).
  - WebSocket backoff, reconnect, and auth error termination (`apps/web/src/lib/ws.test.ts`).

### 2.3 Backend Integration & API Layer
- **Location**: `apps/api/test/` (67 test files, 402 passing assertions)
- **Scope**:
  - **Auth**: PBKDF2 hashing, JWT access/refresh token derivation, Google OAuth2 audience verification, rate limiting.
  - **Bills**: Kacha/Pakka creation, atomic sequence counter drift (`b6_counter_drift.test.ts`), payment balance deduction, profit preview and confirmation.
  - **Workers**: Assignment lifecycle, raw material conditional deductions, batch outputs, piece-rate payouts.
  - **Inventory**: Raw material CRUD, finished stock derived visibility, stock movements ledger.
  - **Storage**: GridFS and local file saving, path traversal prevention (`b7_upload_rules.test.ts`).
  - **PDF & Communication**: Native PDFKit vector parity against Django WeasyPrint fixtures (`pdf_parity.test.ts`), WhatsApp template generation.
  - **Observability**: Metrics secret authentication, Pino log context, request ID propagation.

### 2.4 Multi-Tenancy Security & Contract Layer
- **Location**: `scripts/test_tenancy_security.mjs`, `apps/api/test/tenancy_sweep.test.ts`, `scripts/run_contract_suite.mjs`
- **Scope**:
  - 12 cross-tenant access probes ensuring Tenant B cannot view or modify Tenant A assets.
  - 70 golden contract characterization fixtures ensuring backward-compatible JSON response shapes.

### 2.5 End-to-End Production Workflow Layer
- **Location**: `scripts/e2e_order_flow.mjs`
- **Scope**:
  - 17 sequential transactional steps executing the complete Make-to-Order lifecycle from raw material stocking to audited profit closure and ledger conservation of mass.

---

## 3. Negative & Edge-Case Testing Protocols

Explicit negative tests run automatically during every quality gate:
- **NoSQL Operator Injection**: Probes injection payloads (`{ $gt: "" }`) in login credentials. Rejected with HTTP 400.
- **Malformed JSON Bodies**: Unfinished JSON strings in request bodies. Handled cleanly with HTTP 400 (never 500 crash).
- **Oversized Upload Payloads**: Payloads $> 10\text{ MB}$ rejected with HTTP 413.
- **Path Traversal & Zip Slip**: Filenames with `../`, `..\\`, or `\0` rejected with HTTP 400.
- **Duplicate Invoices**: Parallel requests attempting to claim the same invoice number are serialized atomically via MongoDB `counters`.
- **Wastage & Conservation of Mass**: Verifies:
  $$\text{Wastage} = \max\left(0, (\text{Raw Issued} - \text{Raw Returned}) - \text{Produced Units} \times \text{Raw Per Unit}\right)$$

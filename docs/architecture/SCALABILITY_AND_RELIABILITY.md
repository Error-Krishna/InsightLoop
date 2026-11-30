# InsightLoop: Scalability, Performance & Reliability Specification

**Document ID:** `docs/architecture/SCALABILITY_AND_RELIABILITY.md`  
**Date:** 2026-11-24  
**Author:** Principal Software Architect & Reliability Engineer  
**Status:** Complete & Production Ready  

---

## 1. Architectural Philosophy: The Modular Monolith

InsightLoop rejects premature microservices in favor of a clean, strictly decoupled **modular monolith**. 

### Architectural Boundaries
1. **No Logic in Routes**: Routes declare verbs, URL paths, middleware, and pass execution to controllers wrapped in `asyncHandler`.
2. **Lean Controllers**: Controllers deserialize HTTP request parameters, call domain services, and return HTTP status codes and JSON payloads.
3. **Pure Domain Services**: Business rules, calculations, and cross-entity workflows reside in `*.service.ts`.
4. **Isolated Repositories**: All MongoDB queries, projections, and updates reside in `*.repository.ts`.
5. **Shared Isomorphic Math**: Financial calculations (banker's rounding, percentage changes, grand totals) reside in `packages/shared`, guaranteeing exact mathematical symmetry between frontend previews and backend persistence.

---

## 2. Reliability & Resilience Architecture

```mermaid
flowchart TD
    Req["Incoming HTTP Request"] --> Timing["requestTimingMiddleware<br/>(Wall-clock timer)"]
    Timing --> ReqId["requestIdMiddleware<br/>(Injects UUID X-Request-ID)"]
    ReqId --> Rate["rateLimiter<br/>(Sliding Window Check)"]
    Rate --> Route["Express Route Handler"]
    Route --> Async["asyncHandler Adapter"]
    Async --> Service["Domain Service"]
    Service --> Mongo["MongoDB Connection Pool<br/>(monitoring & command metrics)"]
    
    Service -.->|Throws Error| ErrHandler["Centralized errorHandler<br/>(Domain mapping to 400/401/403/404/409/500)"]
    ErrHandler --> Log["Pino Structured Log Context<br/>{ requestId, error, latency }"]
    ErrHandler --> Res["Clean Standardized JSON Error"]
```

### 2.1 Graceful Shutdown Lifecycle (`apps/api/src/server.ts`)
When receiving termination signals (`SIGTERM`, `SIGINT`), the Node process executes an ordered shutdown:
1. **Mark Shutdown State**: `isShuttingDown = true` rejects new incoming connections.
2. **WebSocket Termination**: Broadcasts close frame `1001 (Going Away)` to all connected WebSocket clients.
3. **HTTP Server Drain**: `server.closeIdleConnections()` and drains in-flight requests.
4. **Database Connection Pool Draining**: Awaits `closeMongo()` to flush pending write buffers.
5. **Redis Connection Draining**: Closes active Redis clients.
6. **Hard Timeout Watchdog**: If shutdown operations take longer than 10 seconds, `setTimeout(..., 10000).unref()` forces `process.exit(1)` to prevent zombie containers.

### 2.2 Observability & Health Checks
- **Liveness Probe**: `GET /health` returns `{ status: "ok", service: "InsightLoop Node API" }` (HTTP 200).
- **Readiness Probe**: `GET /api/v1/health/ready` verifies MongoDB ping reachability.
- **Detailed Diagnostics**: `GET /health/detailed` (requires `METRICS_TOKEN`) reports process uptime, memory RSS/heap, Node version, and MongoDB connection round-trip latency.
- **Prometheus Metrics**: `GET /metrics` outputs standard Prometheus gauges for scraping.

---

## 3. Performance & Capacity Planning

### 3.1 Realistic Initial Capacity Assumptions
For the initial customer onboarding phase (first 10–50 manufacturing businesses):

| Parameter | Initial Baseline (Months 1–6) | Projected Growth (Months 6–12) |
| :--- | :--- | :--- |
| **Active Manufacturing Tenants** | 20 companies | 100 companies |
| **Concurrent Active Users** | 50–100 concurrent operators | 300–500 concurrent operators |
| **Bills Issued / Month** | 10,000 bills / month | 50,000 bills / month |
| **Production Batches / Month** | 25,000 batches / month | 150,000 batches / month |
| **Database Storage Growth** | ~500 MB / month | ~2.5 GB / month |
| **Peak API Throughput** | 25 requests / second | 100 requests / second |

### 3.2 Performance Optimizations Implemented
1. **N+1 Query Elimination**:
   - Bill summaries and worker performance utilize MongoDB `$group` aggregation pipelines instead of iterating over document IDs in application memory.
2. **Connection Pooling**:
   - MongoDB MongoClient maintains a shared pool (`minPoolSize: 5`, `maxPoolSize: 50`) reused across all HTTP requests.
3. **Cursor-Based & Indexed Pagination**:
   - Large list endpoints support indexed date and sequence sort keys, avoiding memory-intensive `$skip` operations.
4. **HTTP Response Compression**:
   - Express mounts `compression()` middleware using Gzip/Brotli, reducing JSON payload sizes across wire by up to 70%.

---

## 4. Scalability Bottlenecks & Practical Roadmap

```mermaid
graph TD
    Stage1["Stage 1: Current Architecture<br/>Single Web Service (Render Standard)<br/>MongoDB Atlas M10 Replica Set<br/>In-Memory Rate Limiting & WebSockets"]
    
    Stage2["Stage 2: Horizontal API Scaling (100+ Tenants)<br/>Multiple Render Web Service Replicas<br/>Redis Cluster for Pub/Sub & Shared Rate Limiting<br/>GridFS / S3 Media Offloading"]
    
    Stage3["Stage 3: Enterprise Scale (500+ Tenants)<br/>Dedicated Read-Replicas for Analytics<br/>Separate Worker Pod for PDF Generation & Exports<br/>Kafka / BullMQ Background Job Queue"]
    
    Stage1 --> Stage2
    Stage2 --> Stage3
```

### When to Transition to Stage 2
Transition from single-container Render service to multi-replica Redis-backed cluster when:
- Peak request rate exceeds 150 req/sec continuously.
- Concurrent WebSocket connections exceed 2,000 active sessions.
- Memory consumption exceeds 1.5 GB on the primary Node process.

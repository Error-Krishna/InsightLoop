# InsightLoop: Monitoring, Logging & Observability Runbook

**Document ID:** `docs/operations/MONITORING_AND_LOGGING.md`  
**Date:** 2026-11-24  
**Author:** Staff Site Reliability Engineer  
**Status:** Complete  

---

## 1. Structured Logging Architecture (Pino)

InsightLoop utilizes **Pino** (`apps/api/src/utils/logger.ts`) for zero-overhead JSON structured logging in production and colorized human-readable logs in development.

### 1.1 Injected Context Fields
Every log record emitted during HTTP request processing automatically includes:
- `requestId`: Unique tracing UUID (`X-Request-ID`) generated per request.
- `method` & `url`: HTTP verb and request path.
- `userId` & `companyId`: Tenant identity (if authenticated).
- `durationMs`: Wall-clock request execution time measured by `requestTimingMiddleware`.
- `mongoDurationMs`: Total MongoDB command execution time captured via AsyncLocalStorage command listeners (`apps/api/src/db/mongo.ts`).

### 1.2 Example Production Log Record
```json
{
  "level": 30,
  "time": "2026-11-24T16:45:00.123Z",
  "pid": 12345,
  "hostname": "srv-insightloop-api-0",
  "requestId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "method": "POST",
  "url": "/api/v1/bills/6b05c0c30eaff67d291d47dc/shipments",
  "companyId": "1484ee5b-17d6-45a8-817f-28ecb05ba22b",
  "durationMs": 42.1,
  "mongoDurationMs": 18.4,
  "msg": "Recorded shipment dispatch"
}
```

---

## 2. Observability & Health Endpoints

### 2.1 Public Liveness Check
- **Path**: `GET /health`
- **Authentication**: None.
- **Response**:
  ```json
  { "status": "ok", "service": "InsightLoop Node API" }
  ```

### 2.2 Authenticated Detailed Diagnostics
- **Path**: `GET /health/detailed`
- **Authentication**: Mandates header `Authorization: Bearer <METRICS_TOKEN>`.
- **Response**:
  ```json
  {
    "status": "ok",
    "uptimeSeconds": 86400,
    "timestamp": "2026-11-24T16:45:00.000Z",
    "memory": {
      "rss": "142 MB",
      "heapTotal": "78 MB",
      "heapUsed": "54 MB"
    },
    "mongo": {
      "connected": true,
      "latencyMs": 1.2
    },
    "nodeVersion": "v22.13.0"
  }
  ```

### 2.3 Prometheus Metrics
- **Path**: `GET /metrics`
- **Authentication**: Mandates header `Authorization: Bearer <METRICS_TOKEN>`.
- **Format**: Plaintext Prometheus exposition format for scraping by Prometheus, Datadog, or Grafana Agent.

---

## 3. Recommended Production Alerting Thresholds

| Metric | Warning Threshold | Critical Threshold | Mitigation Action |
| :--- | :--- | :--- | :--- |
| **API Error Rate (5xx)** | $> 1\%$ for 5 min | $> 5\%$ for 2 min | Inspect Render logs for unhandled exceptions; initiate rollback if needed. |
| **p95 Request Latency** | $> 300\text{ ms}$ | $> 1000\text{ ms}$ | Check MongoDB Atlas CPU/RAM and slow query profiler for missing indexes. |
| **Node RSS Memory** | $> 1.0\text{ GB}$ | $> 1.5\text{ GB}$ | Memory leak investigation; scale container or restart instance. |
| **MongoDB Atlas CPU** | $> 70\%$ | $> 85\%$ | Scale cluster tier from M10 to M20; review slow query logs. |
| **Disk Storage** | $> 80\%$ full | $> 90\%$ full | Trigger auto-expanding volume in Atlas; purge cold logs. |

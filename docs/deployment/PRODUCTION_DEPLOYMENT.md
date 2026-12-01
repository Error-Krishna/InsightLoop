# InsightLoop: Production Deployment & Infrastructure Specification

**Document ID:** `docs/deployment/PRODUCTION_DEPLOYMENT.md`  
**Date:** 2026-11-24  
**Author:** Principal DevOps Engineer & Cloud Architect  
**Status:** Live & Production Ready  

---

## 1. Live Production Topology & Endpoints

InsightLoop operates across a decoupled, edge-accelerated cloud infrastructure:

| Infrastructure Component | Hosting Provider | Live Production URL / Host | Purpose |
| :--- | :--- | :--- | :--- |
| **Frontend Web Client** | **Vercel** | [https://insightloop.vercel.app](https://insightloop.vercel.app) | React 19 Single Page Application edge delivery with global CDN caching. |
| **Backend API Service** | **Render** | [https://insightloop.onrender.com](https://insightloop.onrender.com) | Node.js Express REST API & WebSocket gateway. |
| **Database Cluster** | **MongoDB Atlas** | Managed Atlas Replica Set (ap-south-1) | Primary multi-tenant document store and GridFS binary media storage. |
| **Edge DNS & SSL** | Vercel & Cloudflare | Automatic Managed Let's Encrypt TLS | TLS 1.3 encryption across all public ingress points. |

```mermaid
flowchart LR
    subgraph Users ["End Users & Operators"]
        Browser["Desktop & Mobile Browsers"]
    end

    subgraph VercelCDN ["Vercel Edge Platform"]
        WebStatic["Static Assets & React SPA<br/>https://insightloop.vercel.app"]
    end

    subgraph RenderPlatform ["Render Web Service"]
        API["Node.js Express Server<br/>https://insightloop.onrender.com<br/>(render-blueprint.yaml)"]
    end

    subgraph DataCloud ["Data & Media Infrastructure"]
        Atlas[("MongoDB Atlas M10+<br/>Replica Set (ap-south-1)")]
        GridFS[("GridFS Bucket<br/>(fs.files / fs.chunks)")]
    end

    Browser -->|HTTPS| WebStatic
    Browser -->|API Requests: /api/v1/*| API
    Browser -->|WebSockets: /ws/*| API
    
    API --> Atlas
    API --> GridFS
```

---

## 2. Render Blueprint Specification (`render-blueprint.yaml`)

The backend API service is deployed declaratively using Render Infrastructure-as-Code:
- **Service Name**: `insightloop-api`
- **Environment**: `node` (Node.js 22 LTS)
- **Plan**: `standard`
- **Build Command**:
  ```bash
  pnpm install --frozen-lockfile && pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/api build
  ```
- **Start Command**:
  ```bash
  node apps/api/dist/server.js
  ```
- **Health Check Path**: `/health` (Monitors process liveness and triggers zero-downtime container replacement on failure).

---

## 3. Vercel Frontend Configuration (`vercel.json`)

The React SPA is deployed with client-side routing rewrites:
```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "installCommand": "pnpm install --frozen-lockfile",
  "buildCommand": "pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/web build",
  "outputDirectory": "apps/web/dist",
  "rewrites": [
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```

---

## 4. Production Smoke Testing Verification

After each production release, execute the automated smoke testing suite:
```bash
node scripts/smoke_test.mjs
```

### Manual Verification Checklist
1. **Liveness Check**:
   ```bash
   curl -i https://insightloop.onrender.com/health
   # HTTP/2 200 OK -> {"status":"ok","service":"InsightLoop Node API"}
   ```
2. **Metrics Authenticated Gate**:
   ```bash
   # Rejects unauthenticated request:
   curl -i https://insightloop.onrender.com/metrics
   # HTTP/2 401 Unauthorized

   # Accepts authenticated request:
   curl -i -H "Authorization: Bearer $METRICS_TOKEN" https://insightloop.onrender.com/metrics
   # HTTP/2 200 OK -> Prometheus gauge text
   ```
3. **Frontend Landing Page**:
   Load `https://insightloop.vercel.app` in an incognito window. Verify that hero, features, pricing, and login CTA render without JavaScript console errors.
4. **Authentication Roundtrip**:
   Log in with a verified production user. Verify redirection to `/dashboard` and that metric cards display populated data.

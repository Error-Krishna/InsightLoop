# InsightLoop: System Architecture & Technology Stack Specification

**Document ID:** `docs/architecture/SYSTEM_ARCHITECTURE.md`  
**Date:** 2026-11-24  
**Author:** Principal Software Architect  
**Status:** Complete  

---

## 1. Monorepo Structure & Package Boundaries

InsightLoop is organized as a Turborepo monorepo powered by pnpm workspaces:

```
insightloop/
├── apps/
│   ├── api/                 # Node.js Express REST & WebSocket API
│   │   ├── src/
│   │   │   ├── config/      # Environment variables & startup invariant assertions
│   │   │   ├── db/          # MongoDB client, index definitions, Redis client
│   │   │   ├── middleware/  # Auth, rate limiting, request ID, timing, errorHandler
│   │   │   ├── modules/     # Domain modules (auth, bills, inventory, workers, etc.)
│   │   │   ├── utils/       # JWT, crypto, timezone formatting, Pino logger
│   │   │   ├── ws/          # WebSocket gateway (/ws/dashboard, /ws/ai-assistant)
│   │   │   ├── app.ts       # Express application configuration
│   │   │   └── server.ts    # HTTP server, socket listener, graceful shutdown
│   │   └── test/            # Integration, unit, and branch coverage suites
│   └── web/                 # React 19 Single Page Application (Vite 6, Tailwind v4)
│       ├── src/
│       │   ├── features/    # Feature pages (dashboard, bills, inventory, etc.)
│       │   ├── components/  # Shared UI primitives (Card, MetricCard, ErrorBoundary)
│       │   ├── lib/         # Axios api client, auth session, WebSocket client
│       │   ├── App.tsx      # Route definitions and code splitting
│       │   └── main.tsx     # React DOM entrypoint
│       └── test/            # React Testing Library & Vitest component tests
├── packages/
│   ├── shared/              # Isomorphic math engine, Zod schemas, constants
│   ├── tsconfig/            # Shared TypeScript tsconfig base presets
│   └── eslint-config/       # Shared ESLint flat configuration presets
├── docs/                    # Architecture, audit, database, testing, product runbooks
└── scripts/                 # Automated validation gates, E2E runner, tenancy test
```

---

## 2. Technology Stack Matrix

| Layer | Technology | Version | Justification |
| :--- | :--- | :--- | :--- |
| **Monorepo Build** | Turborepo | 2.11+ | Intelligent task caching, dependency graph topological sorting. |
| **Package Manager**| pnpm | 11.25+ | Strict content-addressable storage, symlinked node_modules, zero phantom dependencies. |
| **Language Runtime**| Node.js | v22.x / v24.x | Native ES modules, high-throughput asynchronous event loop. |
| **Backend Framework**| Express | 4.21+ | Minimal, transparent HTTP routing with battle-tested middleware ecosystem. |
| **Database** | MongoDB | 7.0+ | Flexible document model for hierarchical manufacturing bills and ledger streams. |
| **Database Driver**| MongoDB Native Driver | 6.13+ | Zero-overhead native BSON serialization, direct command monitoring and pooling. |
| **Validation** | Zod | 4.6+ | Type-safe declarative schema validation and runtime data coercion. |
| **Structured Logs**| Pino | 9.6+ | Ultra-fast JSON structured logger with trace injection and child context. |
| **PDF Generation** | PDFKit | 0.20+ | Fast server-side vector drawing, custom TrueType fonts, precise print coordinates. |
| **Frontend Framework**| React | 19.0+ | Modern concurrent rendering, clean declarative UI hooks. |
| **Frontend Bundler**| Vite | 6.3+ | Lightning-fast Rollup-based production chunking and hot module replacement. |
| **Styling** | Tailwind CSS | 4.1+ | Atomic utility-first CSS engine with zero runtime overhead. |
| **Charts** | Recharts | 2.15+ | Responsive SVG data visualization for manufacturing financials and worker trends. |
| **Testing** | Vitest & Supertest| 3.2+ | Native ESM test execution with in-memory Mongo test servers and snapshot parity. |
| **E2E Testing** | Playwright & Node E2E| 1.64+ | Headless browser automation and standalone integration runners. |

---

## 3. Communication Protocols

1. **REST APIs (HTTP/1.1 & HTTP/2)**:
   - JSON request and response payloads.
   - Base URL: `/api/v1/`.
   - Idempotent GET, PUT, DELETE semantics; non-idempotent POST.
2. **WebSockets (WSS)**:
   - Heartbeat-enabled persistent full-duplex socket channels.
   - Paths:
     - `/ws/dashboard/:companyId/?token=...`: Pushes real-time metric updates on invoice creation, payments, and worker progress.
     - `/ws/ai-assistant/?token=...`: Interactive natural language operational chat with client action triggers.

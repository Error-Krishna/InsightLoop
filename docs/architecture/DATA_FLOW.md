# InsightLoop: Data Flow & Transactional Lifecycles

**Document ID:** `docs/architecture/DATA_FLOW.md`  
**Date:** 2026-11-24  
**Author:** Software Architect & Data Systems Engineer  
**Status:** Complete  

---

## 1. Authentication & Session Lifecycles

```mermaid
sequenceDiagram
    autonumber
    actor User as Operator / Admin
    participant Client as React 19 SPA
    participant API as Express Auth Router
    participant Mongo as MongoDB (user & company)

    User->>Client: Enters credentials (email & password)
    Client->>API: POST /api/v1/auth/login/
    API->>Mongo: findUserByEmail(email)
    Mongo-->>API: User Document (including PBKDF2 hash)
    API->>API: verifyPassword(password, hash) via timingSafeEqual
    API->>Mongo: updateLastLogin(user._id)
    API->>API: generateTokens({ user, company_id })
    API-->>Client: { tokens: { access, refresh }, user }
    Client->>Client: setSession() in localStorage

    Note over Client,API: During subsequent API calls:
    Client->>API: GET /api/v1/... (Header: Bearer <access_token>)
    API->>API: verifyToken(access) -> req.user, req.companyId
    API-->>Client: 200 OK Response

    Note over Client,API: On token expiration (HTTP 401):
    Client->>Client: doRefreshToken() via Single-Flight Mutex
    Client->>API: POST /api/v1/auth/refresh/ { refresh }
    API->>API: verifyToken(refresh) -> issue new access token
    API-->>Client: { access: newAccessToken }
    Client->>API: Replays original failed request
```

---

## 2. Make-to-Order Manufacturing & Stock Ledger Flow

```mermaid
flowchart TD
    subgraph RawState ["1. Raw Materials State"]
        RawItem["inventory_items (type: 'raw', quantity: 100)"]
    end

    subgraph OrderState ["2. Order State"]
        Bill["bills (workflow: 'order_first', order_status: 'confirmed')"]
    end

    subgraph WorkState ["3. Production Assignment"]
        Assign["material_assignments (status: 'open', target: 10)"]
        Ledger1["stock_movements (type: 'raw_issue', qty: 20)"]
    end

    subgraph BatchState ["4. Progressive Batch Output"]
        FinItem["inventory_items (type: 'finished', quantity: 6)"]
        Ledger2["stock_movements (type: 'production_in', qty: 6)"]
    end

    subgraph ShipState ["5. Dispatch & Shipment"]
        Ship["bill.shipments (shipped_at: now, qty: 4)"]
        Ledger3["stock_movements (type: 'shipment_out', qty: 4)"]
    end

    subgraph CompleteState ["6. Order Completion & Audited Profit"]
        ClosedBill["bills (order_status: 'closed', profit_confirmed: true)"]
        PayRec["pay_records (worker wage payout)"]
    end

    RawItem -->|POST /workers/:id/materials| Assign
    Assign --> Ledger1
    RawItem -.->|Decremented| Assign
    
    Assign -->|POST /workers/materials/:id/batches| FinItem
    FinItem --> Ledger2
    
    FinItem -->|POST /bills/:id/shipments| Ship
    Ship --> Ledger3
    
    Ship -->|All Delivered & Full Payment| CompleteState
    Assign -->|PUT /workers/materials/:id/complete| PayRec
```

---

## 3. PDF Invoicing & WhatsApp Delivery Flow

```mermaid
sequenceDiagram
    autonumber
    actor Operator
    participant Client as React SPA
    participant API as Bills Controller & Service
    participant PDF as PDFKit Vector Engine
    participant Meta as Meta WhatsApp Cloud API / OpenWA
    actor Customer as Buyer / Client

    Operator->>Client: Clicks "Download PDF"
    Client->>API: GET /api/v1/bills/:id/pdf/
    API->>API: Fetch Bill & Company Branding (logo, stamp, bank)
    API->>PDF: renderBillPdf(bill, companyContext)
    PDF-->>API: Binary PDF Buffer (application/pdf)
    API-->>Client: Stream binary bytes with Content-Disposition
    Client->>Client: Triggers native browser save as `<invoice_number>.pdf`

    Operator->>Client: Clicks "Share WhatsApp"
    Client->>API: POST /api/v1/bills/:id/share-whatsapp/
    API->>PDF: renderBillPdf(bill, companyContext)
    alt Meta Cloud API
        API->>Meta: Upload PDF document to Graph API /media
        Meta-->>API: { media_id: "..." }
        API->>Meta: Send template message with document header to buyer's phone
        Meta-->>API: { messages: [{ id: "..." }] }
    else OpenWA Gateway
        API->>Meta: Send base64 PDF via /messages/send-document
    end
    API-->>Client: 200 OK { detail: "Bill shared via WhatsApp successfully." }
    Customer->>Customer: Receives invoice PDF on WhatsApp
```

---

## 4. Historical Sales Ingestion & Financial Summary Aggregation

```mermaid
flowchart LR
    File["CSV Upload<br/>(10MB buffer, BOM removed)"] --> Parser["csv-parse/sync<br/>(Header whitelist check)"]
    Parser --> Insert["Insert into business_data<br/>(Tenant scoped)"]
    Insert --> Rollup["generateFinancialSummaries()<br/>(MongoDB aggregation by Year & Month)"]
    Rollup --> Summary["Overwrite financial_summaries<br/>(total_revenue, total_profit, expenses)"]
    Summary --> Dash["Dashboard & Analytics Feed<br/>(Instant historical KPIs)"]
```

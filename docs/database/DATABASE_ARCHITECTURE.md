# InsightLoop: Database Architecture & Data Integrity Specification

**Document ID:** `docs/database/DATABASE_ARCHITECTURE.md`  
**Date:** 2026-11-24  
**Author:** Database Architect & Staff Backend Engineer  
**Status:** Complete  

---

## 1. Database Tier Overview

InsightLoop relies on **MongoDB 7.0+** utilizing the native Node.js MongoDB driver (v6.x) with direct BSON serialization, replica set support, atomic updates, and GridFS binary asset storage.

### Core Architectural Invariants
1. **Multi-Tenant Scoping**: All business entity collections (`bills`, `inventory_items`, `workers`, `material_assignments`, `stock_movements`, `pay_records`, `warehouses`, `insights`, `business_data`) enforce compound indexes with `company_id: 1` as the leading key.
2. **Atomic State Mutations**: Concurrent operations (e.g. invoice numbering, raw material decrements, batch production additions, shipment dispatch) use single-document atomic update operators (`$inc`, `$set`, `$push`, `$pull`) with conditional query filters.
3. **Immutable Inventory Ledger**: Physical stock changes are recorded as append-only records in `stock_movements`.
4. **Schema Migrations**: Schema versioning is tracked in the `schema_migrations` collection and verified at server boot via startup invariant gates.

---

## 2. Entity-Relationship Diagram

```mermaid
erDiagram
    COMPANY ||--o{ USER : employs
    COMPANY ||--o{ WAREHOUSE : operates
    COMPANY ||--o{ INVENTORY_ITEM : stocks
    COMPANY ||--o{ WORKER : engages
    COMPANY ||--o{ BILL : issues
    COMPANY ||--o{ BUSINESS_DATA : records
    COMPANY ||--o{ INSIGHT : derives

    BILL ||--o{ STOCK_MOVEMENT : tracks
    BILL ||--o{ MATERIAL_ASSIGNMENT : directs
    
    WORKER ||--o{ MATERIAL_ASSIGNMENT : fulfills
    WORKER ||--o{ PAY_RECORD : receives
    
    INVENTORY_ITEM ||--o{ STOCK_MOVEMENT : changes
    INVENTORY_ITEM ||--o{ MATERIAL_ASSIGNMENT : consumes
    
    MATERIAL_ASSIGNMENT ||--o{ PAY_RECORD : generates

    COMPANY {
        ObjectId _id PK
        string company_id UK "UUID v4"
        string name
        string email
        string business_type
        object workspace_settings
        date created_at
    }

    USER {
        ObjectId _id PK
        ObjectId company FK
        string name
        string email UK
        string password "PBKDF2-SHA256"
        date last_login
    }

    WAREHOUSE {
        ObjectId _id PK
        string company_id FK
        string name
        string location
        number capacity
    }

    INVENTORY_ITEM {
        ObjectId _id PK
        string company_id FK
        string sku UK
        string name
        string type "raw | finished"
        number quantity
        number cost_price
        number selling_price
        string warehouse_id FK
    }

    WORKER {
        ObjectId _id PK
        string company_id FK
        string name
        string phone
        string role
        boolean is_active
        date joining_date
    }

    BILL {
        ObjectId _id PK
        string company_id FK
        string invoice_number UK
        string bill_type "kacha | pakka"
        string order_status "confirmed | in_production | partially_shipped | shipped | closed"
        array products
        array payments
        array shipments
        number grand_total
        number amount_received
        boolean profit_confirmed
        number profit_confirmed_amount
        date created_at
    }

    MATERIAL_ASSIGNMENT {
        ObjectId _id PK
        string company_id FK
        ObjectId worker FK
        ObjectId bill_id FK
        string material_name
        number quantity "Target Units"
        number produced_quantity
        number raw_issued
        number raw_returned
        string status "open | completed | cancelled"
        array batches
    }

    STOCK_MOVEMENT {
        ObjectId _id PK
        string company_id FK
        ObjectId bill_id FK
        ObjectId item_id FK
        string type "raw_issue | raw_return | production_in | shipment_out"
        number quantity
        number unit_cost
        date date
    }

    PAY_RECORD {
        ObjectId _id PK
        string company_id FK
        ObjectId worker FK
        string source_assignment_id FK
        string product_name
        number amount_paid
        boolean paid
        date date
    }

    BUSINESS_DATA {
        ObjectId _id PK
        string company_id FK
        date date
        string product
        number quantity
        number production_cost
        number selling_price
    }

    INSIGHT {
        ObjectId _id PK
        string company_id FK
        string title
        string description
        array labels
        array data_points
        date created_at
    }
```

---

## 3. Detailed Collection Schemas

### 3.1 `company`
- **Purpose**: Root multi-tenant boundary document.
- **Fields**:
  - `_id`: `ObjectId`
  - `company_id`: `string` (UUID v4, indexed unique)
  - `name`: `string` (Company legal or trading name)
  - `business_type`: `string`
  - `email`: `string` (Contact email)
  - `phone`: `string` (Contact phone)
  - `address`: `string` (Physical address)
  - `gst_number`: `string` (GSTIN format `\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}[Z]{1}[A-Z\d]{1}`)
  - `bank_name`, `ifsc_code`, `bank_account_number`, `branch_name`: Banking coordinates
  - `logo_url`, `stamp_url`, `signature_url`: Media paths
  - `workspace_settings`: Embedded configuration document
  - `created_at`, `updated_at`: `Date`

### 3.2 `user`
- **Purpose**: Authentication identity and profile.
- **Fields**:
  - `_id`: `ObjectId`
  - `company`: `ObjectId` (reference to `company._id`)
  - `name`: `string`
  - `email`: `string` (normalized lowercase, unique index)
  - `username`: `string`
  - `password`: `string` (PBKDF2-SHA256 legacy-compatible hash)
  - `subscription`: `string`
  - `notifications`: Embedded alert preferences
  - `created_at`, `last_login`: `Date`

### 3.3 `inventory_items`
- **Purpose**: Physical raw materials and finished goods inventory.
- **Fields**:
  - `_id`: `ObjectId`
  - `company_id`: `string` (UUID)
  - `sku`: `string` (Auto-generated or assigned, compound unique with `company_id`)
  - `name`: `string`
  - `type`: `string` (`'raw'` or `'finished'`)
  - `unit`: `string` (e.g. `'kg'`, `'m'`, `'pcs'`)
  - `quantity`: `number` (BSON double / integer)
  - `cost_price`: `number`
  - `selling_price`: `number`
  - `reorder_level`: `number`
  - `warehouse_id`: `string` | `ObjectId`
  - `created_at`, `updated_at`: `Date`

### 3.4 `bills`
- **Purpose**: Make-to-Order customer orders and invoices.
- **Fields**:
  - `_id`: `ObjectId`
  - `company_id`: `string` (UUID)
  - `invoice_number`: `string` (Compound unique with `company_id`)
  - `bill_type`: `string` (`'kacha'` or `'pakka'`)
  - `order_status`: `string` (`'confirmed'`, `'in_production'`, `'partially_shipped'`, `'shipped'`, `'closed'`)
  - `buyer`: Embedded buyer document (`name`, `address`, `phone`, `gst_number`)
  - `products`: Array of line items (`name`, `quantity`, `rate`, `unit`, `total`)
  - `subtotal`, `discount`, `gst_percentage`, `gst_amount`, `grand_total`: Exact calculated financials
  - `payments`: Array of recorded payments (`amount`, `date`, `notes`)
  - `shipments`: Array of dispatch records (`shipment_id`, `shipped_at`, `items`)
  - `profit_confirmed`: `boolean`
  - `profit_confirmed_amount`: `number`
  - `profit_confirmed_at`: `Date`
  - `created_at`, `updated_at`: `Date`

### 3.5 `stock_movements`
- **Purpose**: Immutable ledger recording all physical stock mutations.
- **Fields**:
  - `_id`: `ObjectId`
  - `company_id`: `string` (UUID)
  - `bill_id`: `ObjectId`
  - `item_id`: `ObjectId`
  - `item_name`: `string`
  - `type`: `string` (`'raw_issue'`, `'raw_return'`, `'production_in'`, `'shipment_out'`)
  - `quantity`: `number`
  - `unit_cost`: `number`
  - `notes`: `string`
  - `date`: `Date`

---

## 4. Index Catalog & Query Acceleration

The following indexes are built deterministically on database connection via `ensureIndexes()` (`apps/api/src/db/mongo.ts`):

| Collection | Index Specification | Properties | Business Purpose |
| :--- | :--- | :--- | :--- |
| `user` | `{ email: 1 }` | `unique: true` | Prevents duplicate user accounts across all tenants. |
| `company` | `{ company_id: 1 }` | `unique: true` | Fast tenant resolution by UUID. |
| `bills` | `{ company_id: 1, invoice_number: 1 }` | `unique: true` | Prevents duplicate invoice numbers within tenant. |
| `bills` | `{ company_id: 1, type: 1, date: -1 }` | Compound | Fast filtered billing list retrieval. |
| `bills` | `{ company_id: 1, profit_confirmed_at: 1 }` | Compound | Financial aggregation and profit audits. |
| `bills` | `{ company_id: 1, created_at: -1 }` | Compound | Chronological bill history pagination. |
| `bills` | `{ company_id: 1, bill_type: 1, created_at: -1 }`| Compound | Fast Kacha/Pakka tab switching. |
| `inventory_items` | `{ company_id: 1, sku: 1 }` | `unique: true` | Enforces unique SKU per tenant. |
| `inventory_items` | `{ company_id: 1, type: 1 }` | Compound | Fast segregation of raw vs finished inventory. |
| `inventory_items` | `{ company_id: 1, type: 1, updated_at: -1, _id: -1 }` | Compound | Stable cursor pagination for inventory cards. |
| `workers` | `{ company_id: 1, is_active: 1, created_at: -1 }` | Compound | Active workforce directory filtering. |
| `workers` | `{ company_id: 1, created_at: -1 }` | Compound | Chronological worker list pagination. |
| `warehouses` | `{ company_id: 1, name: 1 }` | Compound | Warehouse lookup by tenant and name. |
| `material_assignments`| `{ company_id: 1, worker: 1 }` | Compound | Worker assignment history queries. |
| `material_assignments`| `{ company_id: 1, bill_id: 1, status: 1 }` | Compound | Order production progress tracking. |
| `stock_movements` | `{ company_id: 1, bill_id: 1, date: -1 }` | Compound | Order ledger audit trail queries. |
| `pay_records` | `{ company_id: 1, worker: 1 }` | Compound | Worker payout history queries. |
| `pay_records` | `{ company_id: 1, date: -1 }` | Compound | Financial dashboard wage aggregation. |
| `business_data` | `{ company_id: 1, date: 1 }` | Compound | Time-series historical sales analysis. |
| `insights` | `{ company_id: 1, created_at: -1 }` | Compound | Insight notification delivery queries. |

---

## 5. Concurrency Controls & Anti-Drift Architecture

1. **Atomic Sequences (`counters` collection)**:
   ```javascript
   await db.collection('counters').findOneAndUpdate(
     { _id: `bill_${scope.companyId}_${billType}` },
     { $inc: { seq: 1 } },
     { upsert: true, returnDocument: 'after' }
   );
   ```
2. **Conditional Stock Deductions**:
   ```javascript
   const res = await db.collection('inventory_items').updateOne(
     { _id: rawItemId, company_id: scope.companyId, quantity: { $gte: issueQty } },
     { $inc: { quantity: -issueQty } }
   );
   if (res.matchedCount === 0) throw new BadRequestError('Insufficient raw material stock.');
   ```
3. **Batch Over-Production Prevention**:
   ```javascript
   const res = await db.collection('material_assignments').updateOne(
     { _id: assignmentId, company_id: scope.companyId, produced_quantity: { $lte: targetQty - batchQty } },
     { $inc: { produced_quantity: batchQty } }
   );
   if (res.matchedCount === 0) throw new BadRequestError('Delivered quantity exceeds target.');
   ```

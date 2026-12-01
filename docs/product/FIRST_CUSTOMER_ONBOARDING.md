# InsightLoop: First Customer Onboarding Manual & Readiness Guide

**Document ID:** `docs/product/FIRST_CUSTOMER_ONBOARDING.md`  
**Date:** 2026-11-24  
**Author:** Staff Product Reliability Engineer & Customer Success Architect  
**Status:** Complete  

---

## 1. First Customer Profile: Small-to-Medium Manufacturer

The target first customer for InsightLoop is a Make-to-Order manufacturer (e.g. textile fabrication, garment production, leather goods workshop, precision machine shop, or artisan handicraft producer).

### Characteristics
- Operates a make-to-order production line where finished goods are manufactured only after customer orders are confirmed.
- Employs piece-rate or task-based artisan workers.
- Issues both informal estimation bills (`kacha`) and formal GST-compliant tax invoices (`pakka`).
- Needs real-time tracking of raw material consumption, delivered batches, customer shipments, and audited profit margins.

---

## 2. Complete Step-by-Step Onboarding Journey

```mermaid
flowchart TD
    Step1["Step 1: Discover & Register<br/>Visit https://insightloop.vercel.app<br/>Create Company Workspace"] --> Step2["Step 2: Profile & Branding Setup<br/>Add Company GSTIN, Address & Bank Details<br/>Upload Logo & Authorized Signature"]
    Step2 --> Step3["Step 3: Define Workplaces & Warehouses<br/>Add Central Warehouse & Secondary Storage"]
    Step3 --> Step4["Step 4: Stock Upfront Raw Materials<br/>Add Fabric, Yarn, or Hardware<br/>Set Unit, Cost Price & Initial Quantity"]
    Step4 --> Step5["Step 5: Register Artisan Workforce<br/>Add Weavers, Tailors, or Fabricators"]
    Step5 --> Step6["Step 6: Create First Customer Order<br/>Generate Kacha or Pakka Bill<br/>Order status initializes to 'confirmed'"]
    Step6 --> Step7["Step 7: Issue Material & Assign Production<br/>Target units assigned to worker<br/>Raw material atomically decremented"]
    Step7 --> Step8["Step 8: Progressive Batch Output<br/>Worker delivers finished goods<br/>Stock ledger records 'production_in'"]
    Step8 --> Step9["Step 9: Dispatch & Record Shipment<br/>Ship partial or full consignment to buyer<br/>Bill transitions to 'shipped'"]
    Step9 --> Step10["Step 10: Record Payment & Confirm Profit<br/>Record bank/cash receipt from customer<br/>Audit actual raw cost + worker wages<br/>Confirm profit & close order"]
```

### Detailed Operational Walkthrough

#### Step 1: Account Creation & Workspace Initialization
1. Navigate to [https://insightloop.vercel.app/signup](https://insightloop.vercel.app/signup).
2. Enter your Name, Email, Company Name (e.g. `"Royal Textiles Ltd"`), and Password.
3. Click **Create Account**. InsightLoop immediately initializes an isolated multi-tenant database workspace and logs you in to `/dashboard`.

#### Step 2: Company Identity & Banking Setup
1. In the left navigation menu, click **Profile**.
2. Fill in your business coordinates:
   - **Contact Name** & **Company Name**
   - **Company Email** & **Company Phone**
   - **Company Address**
   - **GST Number** (GSTIN)
   - **Bank Name**, **IFSC Code**, **Bank Account Number**, and **Branch Name**
3. Upload your **Company Logo**, **Official Stamp**, and **Authorized Signature** (automatically embedded on generated PDF invoices).
4. Click **Save Changes**.

#### Step 3: Configure Storage Locations
1. Click **Inventory -> Warehouses**.
2. Click **Create Warehouse**.
3. Add your primary production facility (e.g. `"Sector 5 Main Warehouse"`, Location: `"Industrial Area"`).

#### Step 4: Stock Upfront Raw Materials
1. Click **Inventory -> Raw Materials**.
2. In the Make-to-Order manufacturing workflow, only raw materials are stocked upfront.
3. Fill in the item creation form:
   - **Name**: e.g. `"Pure Mulberry Silk 20/22D"`
   - **Unit**: `"kg"`
   - **Quantity**: `100`
   - **Cost Price**: `₹3,200`
   - **Selling Price**: `₹4,000`
   - **Reorder Level**: `15`
   - **Warehouse**: Select your newly created warehouse.
4. Click **Create Item**. The raw stock is now inventoried.

#### Step 5: Register Your Workforce
1. Click **Workers**.
2. Click **Add Worker**:
   - **Name**: `"Kailash Weaver"`
   - **Phone**: `"9876543210"`
   - **Role**: `"Master Weaver"`
3. Click **Save Worker**. The worker appears in the active artisan directory.

#### Step 6: Create Your First Customer Order (Bill)
1. Depending on compliance needs, click **Bills -> Kacha Bills** (or **Pakka Bills** for GST invoices).
2. Click **Create Bill**:
   - **Buyer Name**: `"Delhi Silk Emporium"`
   - **Phone**: `"9123456780"`
   - **Product Line**:
     - Product Name: `"Banarasi Silk Scarf (Red)"`
     - Quantity: `10`
     - Rate: `₹2,500`
     - Unit: `"pcs"`
3. Click **Generate Bill**.
   - Notice: The bill is created with `order_status = "confirmed"`.
   - In accordance with make-to-order manufacturing truth, **finished inventory remains 0** and raw inventory is untouched until production assignment.

#### Step 7: Assign Work & Issue Raw Materials
1. Click **View Order Details** (or click on the bill in the bills table).
2. Under **Worker Material Assignments**, click **Assign Work**:
   - Select Worker: `"Kailash Weaver"`
   - Material / Product Line: `"Banarasi Silk Scarf (Red)"`
   - Target Output Quantity: `10`
   - Select Raw Item to Issue: `"Pure Mulberry Silk 20/22D"`
   - Raw Material Per Unit: `2` kg/piece (Total issue: `20` kg)
   - Piece-Rate Wage: `₹600`
3. Click **Confirm Assignment**:
   - Available raw material stock is atomically decremented by 20 kg.
   - Bill order status transitions to `in_production`.
   - The stock movements ledger records a `raw_issue` entry.

#### Step 8: Receive Delivered Production Batches
1. As the worker completes finished scarves, click **Add Batch** on the assignment:
   - Delivered Quantity: `6`
2. Click **Save Batch**:
   - Finished inventory immediately increases by 6 pieces.
   - The stock movements ledger records `production_in`.
   - The order detail progress bar displays 6 / 10 pieces ready for dispatch.

#### Step 9: Dispatch Consignment to Customer
1. Click **Create Shipment** (or **Ship All**):
   - Ship Quantity: `6` pieces.
2. Click **Record Dispatch**:
   - Finished inventory is automatically deducted.
   - Bill order status transitions to `partially_shipped`.
   - Ledger records `shipment_out`.

#### Step 10: Complete Worker Assignment & Wage Payout
1. When production finishes, click **Complete Assignment**:
   - Enter returned unused raw material (e.g. `1` kg).
   - The returned 1 kg is restored to raw stock with a `raw_return` ledger entry.
   - A worker wage pay record of `₹600` is generated automatically.
2. Under **Workers -> Payments**, record the worker payout when disbursed.

#### Step 11: Collect Buyer Payment & Confirm Audited Profit
1. In the order detail view, record buyer payment receipts via **Record Payment**.
2. Once the order is fully delivered (`shipped`) and paid in full:
   - Click **Confirm Profit**.
   - Review the automated profit preview: Real raw material cost + Worker wages + Transportation/misc costs.
   - Click **Confirm & Close Order**.
   - The order status transitions to `closed`. Net margin is locked in the historical analytics dashboard.

---

## 3. Customer Success & First-Run Support Contacts

- **Live Support**: Submit inquiries via `/contact` or email `admin@insightloop.io`.
- **Response SLA**: $< 2$ hours during business hours (09:00 - 18:00 IST).
- **Documentation**: Provide the customer with [`docs/product/USER_GUIDE.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/product/USER_GUIDE.md) and [`docs/product/TROUBLESHOOTING.md`](file:///Users/krishnagoyal/Development/personal%20projects/Insightloop/docs/product/TROUBLESHOOTING.md).

# InsightLoop: Operator & User Manual

**Document ID:** `docs/product/USER_GUIDE.md`  
**Date:** 2026-11-24  
**Author:** Staff Product Reliability Engineer  
**Status:** Complete  

---

## 1. Navigating InsightLoop

The user interface is structured around an intuitive left-hand sidebar:
- **Dashboard**: High-level manufacturing KPIs, revenue trends, profit charts, and active worker counts.
- **Bills**:
  - **Kacha Bills**: Informal order memos and estimate invoices.
  - **Pakka Bills**: Legal GST tax invoices with tax breakdown (CGST/SGST/IGST).
  - **Order Detail**: Granular production tracking, material assignment, batch receipts, shipments, and audited profit confirmation.
- **Inventory**:
  - **Finished Goods**: Stock produced by workers ready for customer dispatch.
  - **Work in Progress**: Real-time view of materials issued to active workers.
  - **Raw Materials**: Basic materials stocked upfront for production.
  - **Warehouses**: Physical manufacturing facilities and storage sheds.
- **Workers**: Directory of artisan workers, assignment history, and wage payments.
- **Insights**: Automated statistical anomaly detection (e.g. sales spikes, margin changes).
- **Upload**: Ingestion of historical business records and CSV files.
- **AI Assistant**: Conversational operational assistant for quick exports, navigation, and questions.
- **Profile & Settings**: Business credentials, bank details, authorized branding, and system preferences.

---

## 2. Managing Bills & Orders

### 2.1 Kacha Bills vs. Pakka Bills
- **Kacha Bills**: Used for estimate orders, internal consignments, or informal transactions. No GST is calculated or levied.
- **Pakka Bills**: Used for formal commercial transactions. Automatically calculates 18% GST (or custom rate), generates sequential tax invoice numbers, and formats compliant PDF invoices with buyer GSTIN.

### 2.2 Order Lifecycle States
Every bill progresses through an immutable state machine:
1. `confirmed`: The customer placed an order. Order is recorded; zero inventory is deducted.
2. `in_production`: Raw material has been issued to a worker. Production is underway.
3. `partially_shipped`: Part of the order has been delivered and dispatched to the customer.
4. `shipped`: 100% of the ordered goods have been manufactured and dispatched.
5. `closed`: The order has been fully dispatched, full buyer payment has been received, and profit has been audited and confirmed.

---

## 3. Worker Material Assignments & Progressive Batches

### 3.1 Assigning Work
1. Open the Order Detail page for the target bill.
2. Click **Assign Work**.
3. Choose the artisan worker, the raw material to issue, the target output quantity, and the piece-rate wage.
4. The system validates that available raw material is sufficient before deducting stock.

### 3.2 Receiving Production Batches
1. When an artisan delivers completed items, click **Add Batch**.
2. Enter the delivered count.
3. Finished goods inventory immediately increases, and the delivered count appears as ready to ship.

### 3.3 Completing the Assignment
1. When the run finishes, click **Complete Assignment**.
2. Enter any raw material returned unused. Unused material is credited back to raw inventory.
3. The system automatically creates a wage payout record under **Workers -> Payments**.

---

## 4. Using the AI Assistant

Open **AI Assistant** from the navigation sidebar. You can type commands in plain English:
- *"Export business trends"* -> Generates a downloadable CSV report.
- *"Show inventory"* -> Automatically navigates to the inventory page.
- *"Top workers"* -> Summarizes the most productive artisan workers.
- *"What is our revenue this month?"* -> Queries live dashboard financials.

---

## 5. Downloading PDF Invoices & WhatsApp Sharing

On any Pakka or Kacha bill:
- **Download PDF**: Generates a print-ready vector PDF with company logo, stamp, authorized signature, and bank details.
- **Share WhatsApp**: Directly transmits the PDF invoice to the customer's WhatsApp mobile number using official Meta Cloud API or OpenWA gateway.

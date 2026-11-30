# InsightLoop: Customer Troubleshooting & Frequently Asked Questions

**Document ID:** `docs/product/TROUBLESHOOTING.md`  
**Date:** 2026-11-24  
**Author:** Customer Success & Support Engineering  
**Status:** Complete  

---

## 1. Frequently Encountered Issues & Resolutions

### Issue 1: "Insufficient raw material stock to issue assignment"
- **Symptom**: When attempting to assign work to an artisan, the form displays an error and rejects the assignment.
- **Cause**: InsightLoop enforces strict inventory truth. You requested to issue more raw material than is currently available in the raw inventory.
- **Resolution**:
  1. Navigate to **Inventory -> Raw Materials**.
  2. Locate the required raw material (e.g. Silk Yarn or Cotton Fabric).
  3. Verify current quantity on hand.
  4. If new stock has arrived, update or restock the raw material before creating the worker assignment.

---

### Issue 2: "Delivered batch quantity exceeds unproduced target"
- **Symptom**: Clicking **Save Batch** fails with HTTP 400.
- **Cause**: The batch quantity entered is greater than the remaining target units on that assignment ($\text{Target} - \text{Produced}$).
- **Resolution**: Check the assignment details on the Order page. Enter only the units completed in that batch. If the customer increased their order size, create a new worker assignment or adjust the bill line items.

---

### Issue 3: "WhatsApp sharing is not configured yet"
- **Symptom**: Clicking **Share WhatsApp** alerts that credentials are not configured.
- **Cause**: The server environment lacks Meta Cloud API credentials (`WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN`) or the self-hosted OpenWA gateway is not running.
- **Resolution**:
  - In the interim, click **Download PDF** to save the vector invoice and share it directly from your device.
  - Contact your workspace administrator to add Meta WhatsApp API credentials in Render environment settings.

---

### Issue 4: "No phone number on file for this bill's customer"
- **Symptom**: WhatsApp share fails immediately.
- **Cause**: The customer record on the bill has no phone number, or the phone number contains invalid characters.
- **Resolution**: Edit the bill and provide a valid 10-digit Indian mobile number (e.g. `9876543210`) or an international number with country code.

---

### Issue 5: "Session expired / Please sign in again"
- **Symptom**: The browser displays a session expiration notice and redirects to `/login`.
- **Cause**: The refresh token (valid for 7 days) has expired or was revoked.
- **Resolution**: Enter your email and password to re-authenticate. InsightLoop will return you directly to the screen you were working on.

---

### Issue 6: CSV Upload Rejection: "Missing required columns"
- **Symptom**: In **Upload -> CSV Upload**, the file is rejected with a list of missing columns.
- **Cause**: Historical sales CSV files must contain the exact column headers expected by the analytics engine:
  - `date`, `product`, `category`, `quantity`, `production_cost`, `selling_price`, `region`, `customer_type`.
- **Resolution**: Download the sample CSV template from the Upload screen, copy your data into the matching column headers, and upload again.

---

## 2. Escalation & Contact Support

If you encounter an issue not resolved above:
- **Email**: `admin@insightloop.io`
- **Contact Form**: Available on the public website at `/contact`.
- **Emergency On-Call**: Response within 30 minutes for billing or production disruption.

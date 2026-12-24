# InsightLoop: WhatsApp Feature Availability & In-Development Status

**Last Updated:** 2026-12-23  
**Runtime Default (`WHATSAPP_ENABLED`):** `false` (`feature_status: "in_development"`)  
**Policy:** Meta WhatsApp Cloud API integration code is preserved internally, while all user-facing WhatsApp triggers are visibly marked **"In Development"** and safely disabled until Meta Business Verification / App Review and production credentials are active.

---

## 1. Affected Feature, Route & Component Inventory

| Surface / Location | File Path | Previous Behavior | Current In-Development Behaviour |
| :--- | :--- | :--- | :--- |
| **API Connection Status** | `apps/api/src/modules/whatsapp/whatsapp.service.ts` | Returned `connected: false, status: 'NOT_CONNECTED'` with no release status indicator. | Includes `feature_status: env.WHATSAPP_ENABLED ? 'available' : 'in_development'`. |
| **WhatsApp Mutation & Send Endpoints** | `apps/api/src/modules/whatsapp/whatsapp.controller.ts`, `apps/api/src/modules/bills/bills.controller.ts` | Threw confusing low-level `OpenWANotConfigured` (`localhost:2785`) or raw Meta token errors when unconfigured. | `WhatsAppFoundationService.assertFeatureAvailable()` returns calm **HTTP `503`** (`code: 'WHATSAPP_IN_DEVELOPMENT'`, `"WhatsApp integration is currently in development and disabled. Please download invoice PDFs to share manually."`) outside automated tests. |
| **Sidebar Navigation** | `apps/web/src/features/dashboard/DashboardLayout.tsx` | Listed `WhatsApp Inbox` identically to active ERP pages. | Displays an amber **`In Dev`** pill next to `WhatsApp Inbox`. |
| **Shared Feature Hook & Banner** | `apps/web/src/components/WhatsAppStatusBanner.tsx` | None | Centralizes `useWhatsAppFeatureStatus()`, `<WhatsAppInDevBadge />`, and `<WhatsAppInDevBanner />` (defaults safely to `in_development` if unconfigured or unreachable). |
| **WhatsApp Integration Settings** | `apps/web/src/features/whatsapp/WhatsAppSettingsPage.tsx` | Allowed typing WABA credentials and attempting live Connect / Test Send. | Shows prominent `WhatsApp Business Integration — In Development` banner; disables onboarding mode, credential inputs, `Save Connection`, `Send Test Message`, and `Disconnect` actions. |
| **WhatsApp Inbox Page** | `apps/web/src/features/whatsapp/WhatsAppInboxPage.tsx` | Allowed composing & submitting replies directly. | Shows `WhatsApp Inbox — In Development` banner + badge; disables `Free-form Reply`, `Approved Template`, message input, and `Send Reply` button cleanly while keeping historical/sandbox views readable. |
| **Bills List Quick Share** | `apps/web/src/features/bills/BillManager.tsx` | Active green WhatsApp share icon button on every bill row. | Muted & disabled (`disabled`, tooltip `"WhatsApp sharing is in development — use Download PDF instead"`). PDF Download, Record Payment, Edit, Convert, and Profit workflows remain 100% active. |
| **Order Detail Page Modal** | `apps/web/src/features/bills/OrderDetailPage.tsx` | Green `WhatsApp` button allowing invoice send attempt. | Displays amber `In Dev` badge on button; opening modal shows `WhatsApp Sharing — In Development` notice and disables `Confirm & Send` + phone/template fields. |
| **Bill Creation Label** | `apps/web/src/features/bills/BillBuilder.tsx` | Labelled input `"Buyer Phone (for WhatsApp)"`. | Neutral label `"Buyer Phone"`. |
| **Settings Overview & Toggles** | `apps/web/src/features/settings/SettingsPage.tsx` | Emerald `"Configure"` CTA linking to WhatsApp setup. | Shows `In Development` badge, muted `"View Status"` link, and disabled `"WhatsApp Inbox & Invoice Share"` row. |
| **AI Notebook & Approvals Copy** | `AiNotebookPage.tsx`, `ApprovalsCenterPage.tsx` | Implied live `/note` WhatsApp command ingestion. | Updated helper copy clarifying website typed AI Notebook works normally while WhatsApp ingestion is in development. |

---

## 2. Preserved Internal Capability

- Internal Meta Cloud API adapter (`meta.adapter.ts`), webhook HMAC signature verifier (`verifyMetaWebhookSignature`), idempotent webhook ingestion, PostgreSQL `whatsapp_*` schema/RLS tables, Admin WhatsApp Assistant (`adminAssistant.service.ts`), Customer Two-Way Agent (`customerAgent.service.ts`), Non-Blocking Event Automations (`automation.service.ts`), Multimodal Media/Voice Processor (`mediaProcessor.service.ts`), Management Console (`management.service.ts`), and automated test suites (`whatsapp_foundation.test.ts`, `whatsapp_mock.test.ts`, `whatsapp_ai_notebook_e2e.test.ts`, `whatsapp_production_suite.test.ts`, `whatsapp_services_coverage.test.ts`) remain intact behind `WHATSAPP_ENABLED`.
- When external Meta credentials and app review are complete, setting `WHATSAPP_ENABLED=true` (or configuring `META_APP_ID`, `META_APP_SECRET`, and `META_TOKEN_ENCRYPTION_KEY`) re-enables the full UI, Embedded Signup, Coexistence, and customer/admin endpoints without code rewrites.

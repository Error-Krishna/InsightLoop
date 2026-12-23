# InsightLoop: Settings Page Product & UX Audit

**Audited Component:** `apps/web/src/features/settings/SettingsPage.tsx`  
**Supporting Backend:** `apps/api/src/modules/profile/` (`profile.routes.ts`, `profile.controller.ts`, `profile.service.ts`), `apps/api/src/modules/ai/ai.service.ts`  
**Status:** Implemented & Verified Locally (Unit Tests + RBAC Integration Tests Passed)

---

## 1. Per-Setting Audit Matrix

| Previous UI Element | Used by App? | Persists? | Business Value? | Decision | Notes |
| :--- | :---: | :---: | :---: | :--- | :--- |
| `Current Workspace` (`user.company_name`) | Yes | Read-only (edited via `/profile`) | High | **Retained & Linked** | Paired with direct `"Open Profile"` link to `/profile` for editing company details, GST, bank, logo, stamp, signature. |
| `Authenticated User` (`user.email`) | Yes | Read-only | High | **Retained** | Shows active signed-in identity. |
| *Missing:* `Access Role` | Partial | JWT claim | High | **Added** | Displays `owner` / `admin` / `member` decoded cleanly from JWT / user session and enforces read-only UI + API `403` for non-admin members. |
| `Frontend Stack` (`React 19 + TypeScript...`) | No | No | None (dev noise) | **Removed** | Developer stack telemetry removed from customer-facing settings. |
| `Backend Stack` (`Node Express + MongoDB...`) | No | No | Misleading/stale | **Removed** | Inaccurate after PostgreSQL migration and irrelevant to business users. |
| `WhatsApp Business Cloud API -> Configure` (green CTA) | Disabled | — | Misleading | **Replaced** | Replaced with muted `"WhatsApp Business Cloud API [In Development]"` status card linking to `"View Status"`. |
| `realtime_dashboard_refresh` toggle | **No** (unread) | Stored JSON only | Misleading | **Removed from UI** | Real-time updates operate automatically; unused boolean removed to prevent fake control UX. |
| `jwt_session_authentication` toggle | **No** (unread) | Stored JSON only | Dangerous/Fake | **Removed from UI** | JWT auth is mandatory security infrastructure, not user-toggleable. |
| `inventory_workspace_mode` toggle | **No** (unread) | Stored JSON only | Dead code | **Removed from UI** | Unused boolean with zero backend or frontend consumers. |
| `ai_assistant_enabled` toggle | **Previously unused -> Now Fixed** | Yes | High | **Retained & Wired** | Wired check in `AiService.processAiCommand` (`apps/api/src/modules/ai/ai.service.ts`) so toggling off disables assistant queries with clear guidance. |
| `ai_notebook_enabled` toggle | Yes (`notebook.service.ts`) | Yes | High | **Retained** | Controls `POST /api/v1/business-notes`; clear description added. |
| `ai_order_intelligence_enabled` toggle | Yes (`aiIntelligence.service.ts`) | Yes | Medium | **Retained** | Clarified label & description for automated order/payment extraction when channels are enabled. |
| `whatsapp_inbox_enabled` toggle | Channel In Dev | Yes | Confusing | **Marked In Development & Disabled** | Visible read-only checkbox disabled cleanly with `"In Development"` badge so users do not expect WhatsApp activation by flipping a toggle. |
| `Notifications` (`comments`, `weekly_summary`, `updates`) | **No** (no cron/comments) | Stored JSON only | Misleading | **Removed from UI** | No team comments, weekly email digest cron, or product newsletter currently executes on backend. (API schema preserves optional keys for API backwards compatibility.) |

---

## 2. Backend & UX Improvements Implemented

1. **Role-Based Access Control (RBAC):**
   - `PUT /api/v1/profile/settings` now enforces `requireRole(['owner', 'admin'])` in `apps/api/src/modules/profile/profile.routes.ts`.
   - `ProfileService.updateProfile` enforces owner/admin permission whenever company-wide fields (company name, GST, bank, logo/stamp/signature) are updated while letting regular members update personal user contact fields.
   - Frontend `SettingsPage.tsx` reads the user's JWT role via `getCurrentUser()` (`apps/web/src/lib/auth.ts`) and renders toggles & `Save` disabled with an explanatory lock notice for non-admin users.
2. **UI State Quality:**
   - Replaced empty checkboxes during fetch with animated loading skeleton (`aria-label="Loading workspace settings"`).
   - Added explicit inline error banner with `"Retry"` button (`settingsQuery.refetch()`).
   - Added dirty-state tracking so `Save` stays disabled until an actual toggle change is made.
   - Preserved clear error/success toasts (`sonner`) and mobile responsive grid layout (`lg:grid-cols-2`).

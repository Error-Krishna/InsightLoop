# InsightLoop — WhatsApp Integration, Coexistence & AI Operations Runbook

## 1. Environment Configuration (Server-Side Only)
Never expose any Meta token, app secret, encryption key, or LLM API key via `VITE_*` variables.

- `META_APP_ID`: Meta Developer App ID.
- `META_APP_SECRET`: Meta App Secret used for constant-time `X-Hub-Signature-256` verification against raw request bytes.
- `META_GRAPH_API_VERSION`: Centralized Meta Graph API version (default `v24.0`).
- `META_WEBHOOK_VERIFY_TOKEN`: Secret token checked on `GET /api/v1/webhooks/whatsapp`.
- `META_EMBEDDED_SIGNUP_CONFIG_ID`: Optional Embedded Signup configuration ID.
- `META_TOKEN_ENCRYPTION_KEY`: Managed 32-byte key/passphrase for AES-256-GCM encryption of per-company access tokens in `whatsapp_connections`.
- `WHATSAPP_MEDIA_MAX_MB`: Max inbound media download size in MB (default `10`).
- `WHATSAPP_RETENTION_DAYS`: Policy window for message/webhook/audit retention (default `180`).
- `AI_PROVIDER`: `none` | `gemini` | `openai` | `groq` (default `none`).
- `AI_API_KEY`: Server-side API key for the configured LLM provider.
- `AI_MODEL`: Model name (default `gemini-2.5-flash`).
- `AI_BASE_URL`: Optional custom endpoint override.

## 2. Meta Business App & Coexistence Onboarding Checklist
Before onboarding an existing WhatsApp Business App phone number (first customer business):
1. Start with a **Meta test number** in `PENDING_SETUP` / `manual_pilot` mode and prove signed webhooks (`GET` + `POST /api/v1/webhooks/whatsapp`), outbound bill PDFs (`POST /api/v1/bills/:id/whatsapp`), and inbound classification.
2. Verify current Meta Embedded Signup / Business App Coexistence eligibility for the customer's country, app version, and linked devices.
3. Document how the owner currently uses the Business App (linked devices, chat backup, catalog, labels, quick replies) and obtain explicit owner consent before linking.
4. Never deregister, delete, or silently migrate the existing number as an experiment.
5. Configure `/settings/integrations/whatsapp` and verify `CONNECTED` health (`last_webhook_at`, `last_send_at`, `last_receive_at`).
6. Enable company-scoped workspace flags in `/settings` (`whatsapp_inbox_enabled`, `ai_order_intelligence_enabled`, `ai_notebook_enabled`) first for the pilot tenant only.

## 3. Security, Approval & Ledger Guarantees
- **Tenant isolation:** Web APIs derive `company_id` exclusively from verified JWT claims; Meta webhooks resolve `company_id` from active `(provider, phone_number_id)` in `whatsapp_connections`. Unknown `phone_number_id` events are stored in quarantine (`quarantined_unknown_tenant`, `company_id: null`) without AI processing.
- **Role enforcement:** Only `owner` and `admin` roles may connect/disconnect WhatsApp, edit/approve/reject proposals, or post ledger reversals (`requireRole(['owner', 'admin'])`).
- **Private media:** Inbound WhatsApp media binaries are stored under private `whatsapp-media/<company_id>/...` keys; unauthenticated `GET /media/whatsapp-media/*` returns HTTP `403`, requiring `GET /api/v1/whatsapp/media/:messageId` with `Cache-Control: private, no-store`.
- **Approval idempotency:** Approvals use compare-and-set (`PENDING_APPROVAL` -> `EXECUTING`) on `(id, version)` plus unique `(company_id, proposal_id, action_id)` execution records.
- **Append-only ledger:** All ledger groups enforce balanced `Decimal`/`roundPy` debits == credits. Corrections use `/api/v1/ledger/groups/:groupId/reverse` rather than destructive edits.

## 4. Monitoring & Safe Rollback
- Prometheus metrics exposed on `/metrics` / `/api/v1/metrics` include webhook, outbound send, AI classification, proposal execution, and ledger reconciliation counters without PII or tokens.
- To halt new AI/WhatsApp activity immediately without losing history, toggle `whatsapp_inbox_enabled`, `ai_order_intelligence_enabled`, and `ai_notebook_enabled` to `false` in `/settings`, or use `POST /api/v1/whatsapp/disconnect` (which preserves historical messages, notes, proposals, and journal entries).

## 5. Local Development & Common Troubleshooting
- **Vite Proxy & `:4000` Port Ownership:** `apps/web/vite.config.js` proxies `/api/v1/*`, `/media/*`, and `/ws/*` to `http://127.0.0.1:4000`. If an older Docker `insightloop-api` container is bound to `:4000`, disable auto-restart (`docker update --restart=no insightloop-api && docker stop insightloop-api`) so local `pnpm dev` (`apps/api`) serves the latest routes.
- **Dev `.env` Loading:** `apps/api/src/config/env.ts` loads `.env` from `apps/api/` only when outside test mode (`!process.env.VITEST && process.env.NODE_ENV !== 'test'`). Keep local dev settings (`PORT=4000`, `NODE_ENV=development`, `MONGODB_URI=mongodb://localhost:27017/InsightLoop`, `MONGODB_DB_NAME=InsightLoop`, `AI_*`, `META_*`) in a gitignored `.env` inside `apps/api/` so tests stay isolated on `InsightLoop_test`.
- **Meta Temporary Token Expiry (`REAUTH_REQUIRED`):** Meta Developer Portal temporary access tokens expire after 24 hours (`OAuthException` code `190` / subcode `463`), automatically placing `whatsapp_connections` into `REAUTH_REQUIRED` and blocking outbound sends (`400`) until a fresh token (or permanent System User token) is saved in `/settings/integrations/whatsapp`.
- **Direct WhatsApp `/note` Commands:** Requires (1) a public HTTPS webhook URL pointing to `/api/v1/webhooks/whatsapp` with `META_APP_SECRET` and `META_WEBHOOK_VERIFY_TOKEN` configured in Meta Developer Portal, and (2) `company.phone` populated on the company profile (or sending from the connected Business App number with `/note `, `#note `, or `note: `).
- **Checkpoint Status & Next Steps:** See `docs/CHECKPOINT_WHATSAPP_AI_NOTEBOOK_REPORT.md` for full feature architecture and pre-publish remediation items.

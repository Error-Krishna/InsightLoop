# InsightLoop: Rollback Runbook

**Status:** ACTIVE  
**Baseline Recovery Commit:** `main` @ `ab5d2347dc865efddf489199ce6b9e3860b78470`  

---

## 1. Non-Destructive Guarantees
1. **Git**: `main` remains clean at `ab5d2347dc865efddf489199ce6b9e3860b78470`; all modernisation work lands incrementally on `feat/modernisation-postgres`.
2. **Passwords**: `apps/api/src/utils/crypto.ts` preserves backward-compatible verification of both Django/Node `pbkdf2_sha256$...` and `$argon2id$...` hashes; rolling back `REHASH_PASSWORDS_ON_LOGIN=false` immediately stops new PBKDF2-to-Argon2id upgrades. Any users already upgraded can still log in on any build containing `verifyPasswordAsync`, and rolling back prior to Argon2 support should only revert code after checking if users upgraded (avoid reverting below Argon2 support once prod logins have upgraded).
3. **Database**: MongoDB data and GridFS `app_media` remain untouched across Phases 1–4.
   - `scripts/apply_indexes_additive.mjs` adds indexes non-destructively (safe under rollback).
   - `apps/api/src/db/transaction.ts` includes automatic standalone/replica-set topology detection and non-transactional fallback outside replica sets.

---

## 2. Phase 1 Rollback Procedure
If any regression occurs in API stability, latency, or auth:
1. Toggle environment safeguards first (zero redeploy if configurable):
   - Set `REHASH_PASSWORDS_ON_LOGIN=false` if Argon2 parameters exceed container RAM limits (default `ARGON2_MEMORY_COST=19456` uses ~19 MiB per concurrent hash).
   - Tune `MONGODB_MAX_POOL_SIZE` / `MONGODB_MIN_POOL_SIZE` if Atlas connection limits tighten.
2. Code rollback (if needed):
   - Revert deployment container/commit on Render/Vercel to previous healthy release (`ab5d2347dc865efddf489199ce6b9e3860b78470` if no users have rehashed to Argon2id yet, or disable rehash & keep `verifyPasswordAsync`).

---

## 3. Phase 2, 3, and 4 Rollback Controls *(Template Ready — Activated Per Phase)*
- **Phase 2 (Frontend)**: Static SPA rollbacks on Vercel are instant atomic pointer switches to the previous build.
- **Phase 3 (Redis/R2/BullMQ)**: Redis health probe (`apps/api/src/modules/health/health.repository.ts`) degrades gracefully; `STORAGE_DRIVER=gridfs` immediately falls back to MongoDB GridFS (since GridFS binaries are never deleted during backfill).
- **Phase 4 (PostgreSQL)**: Prior to final cutover acceptance, module routing flags allow switching module reads/writes back to MongoDB; post-cutover Postgres-primary window uses PostgreSQL point-in-time recovery + reconciliation scripts rather than blind dual-writes.

# InsightLoop: Production Rollback Procedure & Emergency Runbook

**Document ID:** `docs/deployment/ROLLBACK_PROCEDURE.md`  
**Date:** 2026-11-24  
**Author:** Staff Site Reliability Engineer  
**Status:** Complete  

---

## 1. Overview & Triggers

A rollback is executed when a production deployment introduces critical regressions (P0/P1), persistent 5xx error spikes, database transaction failures, or authentication breakage.

### Rollback Decision Triggers
1. Consecutive health check failures exceeding 3 minutes.
2. Error rate on `/api/v1/*` exceeding 2% of total traffic.
3. Critical regression in Make-to-Order production lifecycle (e.g. inability to issue materials, deliver batches, or record shipments).
4. Tenant isolation breach or critical security vulnerability.

---

## 2. Frontend Rollback Procedure (Vercel)

Vercel maintains immutable build artifacts for every deployment, enabling instantaneous rollbacks:
1. Open the [Vercel Dashboard](https://vercel.com).
2. Navigate to project: **`insightloop` -> Deployments**.
3. Locate the previous verified production deployment (indicated by the green checkmark).
4. Click the three dots menu `...` on the deployment row and select **Instant Rollback**.
5. Confirm the action. The edge routing layer redirects all traffic to the selected deployment hash in $< 5\text{ seconds}$.
6. Purge edge cache if static assets were modified.

---

## 3. Backend Rollback Procedure (Render)

Render supports deterministic redeployment of previously verified git commits:

### Method A: Render Web Console
1. Open the [Render Dashboard](https://dashboard.render.com).
2. Select web service: **`insightloop-api`**.
3. Click the **Events** or **Deploys** tab.
4. Locate the last known good deployment.
5. Click **Rollback to this deploy**.
6. Render builds and restarts the container using zero-downtime rolling replacement (traffic shifts only after `/health` responds with HTTP 200).

### Method B: Git Branch Rollback (Permanent)
If the deployment failure is caused by code merged to `main`:
```bash
# Revert the faulty commit on main
git checkout main
git pull origin main
git revert HEAD --no-edit

# Run automated verification locally
pnpm test
pnpm test:contracts
pnpm test:tenancy

# Push revert to trigger automated deployment
git push origin main
```

---

## 4. Database Rollback Procedure (MongoDB Atlas)

If a migration corrupted data or produced schema incompatibility:
1. Access **MongoDB Atlas Console -> Clusters -> InsightLoop -> Backup**.
2. Select **Point-in-Time Restore**.
3. Choose the timestamp immediately prior to the deployment.
4. Restore to the existing cluster (or restore to a new cluster and point `MONGODB_URI` to the new target).

---

## 5. Post-Rollback Verification Checklist

Immediately following any rollback execution:
1. Verify API liveness:
   ```bash
   curl -i https://insightloop.onrender.com/health
   # Must return HTTP 200 OK
   ```
2. Run automated smoke tests:
   ```bash
   node scripts/smoke_test.mjs
   ```
3. Verify frontend loads cleanly in incognito mode.
4. Notify on-call team and initiate post-mortem analysis.

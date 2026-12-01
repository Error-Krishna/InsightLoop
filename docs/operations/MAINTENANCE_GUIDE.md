# InsightLoop: Scheduled Maintenance & Operations Guide

**Document ID:** `docs/operations/MAINTENANCE_GUIDE.md`  
**Date:** 2026-11-24  
**Author:** Staff DevOps Engineer & Database Administrator  
**Status:** Complete  

---

## 1. Routine Maintenance Schedule

| Maintenance Task | Cadence | Execution Procedure | Risk Level |
| :--- | :--- | :--- | :--- |
| **Dependency Security Audit** | Weekly | `pnpm audit` | Low |
| **Database Performance Review** | Bi-weekly | Inspect MongoDB Atlas Slow Query Profiler for unindexed scans | Low |
| **Cold Backup Restoration Drill** | Monthly | Restore latest S3 backup to staging replica and run tests | None (Isolated) |
| **Secret & Token Rotation** | Every 90 Days | Rotate `JWT_SECRET`, `METRICS_TOKEN`, and API keys | Medium |
| **Storage & Media Cleanup** | Monthly | Run `scripts/verify_storage_cleanup.mjs` | Low |
| **Stale User Token Purge** | Quarterly | Invalidate sessions inactive for $> 90\text{ days}$ | Low |

---

## 2. Dependency Upgrade & Patching Protocol

1. **Scan Vulnerabilities**:
   ```bash
   pnpm audit
   ```
2. **Review Outdated Dependencies**:
   ```bash
   pnpm outdated
   ```
3. **Apply Selective Security Overrides**:
   If a vulnerability exists in a transitive dependency, specify an explicit version constraint in `pnpm-workspace.yaml` under `overrides:`. Never blindly bump major versions across the workspace.
4. **Execute Full Automated Verification**:
   ```bash
   pnpm typecheck
   pnpm lint
   pnpm test
   pnpm test:contracts
   pnpm test:tenancy
   ```

---

## 3. Database Performance & Index Maintenance

1. **Slow Query Profiling**:
   - In MongoDB Atlas, inspect queries executing with execution time $> 100\text{ ms}$.
   - Ensure the query matches an existing compound index.
2. **Re-Indexing / Additive Indexes**:
   ```bash
   node scripts/apply_indexes_additive.mjs
   ```

---

## 4. Storage & Media Bucket Maintenance

To verify that unlinked or corrupted file uploads are purged cleanly from GridFS / S3 storage:
```bash
node scripts/verify_storage_cleanup.mjs
```
The script scans GridFS `fs.files` metadata, compares references against existing `bills`, `company`, and `user` profile documents, and reports unreferenced files.

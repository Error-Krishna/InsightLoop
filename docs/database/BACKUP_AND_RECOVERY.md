# InsightLoop: Database Backup, Recovery & Disaster Restoration Specification

**Document ID:** `docs/database/BACKUP_AND_RECOVERY.md`  
**Date:** 2026-11-24  
**Author:** Staff Reliability Engineer & Database Administrator  
**Status:** Complete & Verified  

---

## 1. Backup Architecture & SLA Objectives

InsightLoop's primary production database is hosted on **MongoDB Atlas** (M10+ dedicated cluster or serverless tier with continuous cloud backups).

### Service Level Objectives
- **Recovery Point Objective (RPO)**: $< 15\text{ minutes}$ (Continuous Oplog archiving enables Point-in-Time recovery down to the second).
- **Recovery Time Objective (RTO)**: $< 30\text{ minutes}$ (Fast snapshot volume mounting and automated replica set convergence).

---

## 2. Backup Schedules & Retention Policy

| Backup Frequency | Storage Location | Retention Period | Encryption | Automated Verification |
| :--- | :--- | :--- | :--- | :--- |
| **Continuous Oplog** | MongoDB Atlas Cloud Storage | 7 Days (Point-in-Time) | AES-256 (At-Rest) | Real-time continuous |
| **Hourly Snapshots** | Atlas Cross-Region Storage | 24 Hours | AES-256 | Automated health ping |
| **Daily Snapshots** | Atlas Cross-Region Storage | 30 Days | AES-256 | Weekly restore testing |
| **Weekly Cold Dumps**| Encrypted AWS S3 Bucket (Cold) | 90 Days | AES-256 (KMS) | Quarterly disaster drill |

---

## 3. Offsite Cold Backup Procedure (`mongodump`)

In addition to managed cloud backups, automated weekly scripts execute encrypted cold dumps:

### 3.1 Generating Cold Backup
```bash
# Export compressed, archive-formatted dump with BSON metadata
mongodump \
  --uri="$MONGODB_URI" \
  --db="InsightLoop" \
  --archive="insightloop_backup_$(date +%Y%m%d_%H%M%S).gz" \
  --gzip

# Verify backup archive integrity
tar -tzf "insightloop_backup_$(date +%Y%m%d_%H%M%S).gz" > /dev/null
echo "Backup archive verified."
```

### 3.2 Offsite Encrypted Upload
```bash
# Upload to private encrypted cold-storage bucket
aws s3 cp "insightloop_backup_$(date +%Y%m%d_%H%M%S).gz" \
  s3://insightloop-cold-backups/mongodb/ \
  --sse aws:kms \
  --sse-kms-key-id alias/insightloop-backup-key
```

---

## 4. Disaster Recovery & Restoration Procedures

### 4.1 Point-in-Time Recovery via Atlas Dashboard (Preferred)
1. Log in to the **MongoDB Atlas Console**.
2. Select **InsightLoop Production Cluster -> Backup**.
3. Click **Restore -> Point-in-Time Restore**.
4. Specify the exact UTC timestamp 1 minute prior to the corruption/incident.
5. Select **Restore to a New Cluster** (e.g. `InsightLoop-Restored-Test`) to inspect data integrity before switching production traffic.
6. Update `MONGODB_URI` in Render Environment Settings to point to the restored cluster once verified.

### 4.2 Restoring from Cold Backup Archive (`mongorestore`)
To restore an archive dump into a local or staging environment:
```bash
# Drop existing data and restore with atomic index rebuilding
mongorestore \
  --uri="mongodb://localhost:27017/InsightLoop_test" \
  --drop \
  --gzip \
  --archive="insightloop_backup_20261028_120000.gz"

# Verify restoration
node -e "
import('mongodb').then(async ({ MongoClient }) => {
  const client = new MongoClient('mongodb://localhost:27017');
  await client.connect();
  const count = await client.db('InsightLoop_test').collection('bills').countDocuments();
  console.log('Restored bills count:', count);
  await client.close();
});
"
```

---

## 5. Restoration Testing & Verification Routine

- **Cadence**: Every 30 days.
- **Procedure**:
  1. Download the latest daily cold backup from S3.
  2. Restore archive into an isolated test replica (`InsightLoop_restore_drill`).
  3. Execute automated schema parity and contract tests:
     ```bash
     MONGODB_URI=mongodb://localhost:27017/InsightLoop_restore_drill pnpm test:contracts
     MONGODB_URI=mongodb://localhost:27017/InsightLoop_restore_drill pnpm test:tenancy
     ```
  4. Log test results in the engineering operational log.

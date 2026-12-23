#!/usr/bin/env node
/**
 * Non-destructive GridFS -> Cloudflare R2 / S3 object backfill & checksum verification.
 * Reads files from MongoDB GridFS (`media.files`), computes SHA-256 checksums,
 * uploads objects into S3/R2 when missing or checksum-mismatched, verifies roundtrip
 * HeadObject/SHA-256 metadata, and NEVER deletes GridFS originals.
 */
import crypto from 'node:crypto';
import { MongoClient, GridFSBucket } from 'mongodb';
import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const args = new Set(process.argv.slice(2));
const isDryRun = args.has('--dry-run');
const batchArg = [...args].find((a) => a.startsWith('--batch='));
const batchSize = batchArg ? Math.max(1, parseInt(batchArg.split('=')[1], 10) || 50) : 50;

const mongoUri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB_NAME || 'InsightLoop';
const bucketName = process.env.S3_BUCKET_NAME;
const region = process.env.AWS_REGION || 'auto';
const endpoint = process.env.S3_ENDPOINT;
const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

if (!mongoUri) {
  console.error('Missing MONGODB_URI environment variable.');
  process.exit(1);
}
if (!bucketName || !accessKeyId || !secretAccessKey) {
  console.error('Missing S3/R2 credentials (S3_BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY).');
  process.exit(1);
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function run() {
  const mongo = new MongoClient(mongoUri);
  await mongo.connect();
  const db = mongo.db(dbName);
  const bucket = new GridFSBucket(db, { bucketName: 'media' });

  const s3 = new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || Boolean(endpoint),
    credentials: { accessKeyId, secretAccessKey },
  });

  const stats = {
    totalFiles: 0,
    uploaded: 0,
    skippedAlreadyVerified: 0,
    failed: 0,
    failures: [],
    dryRun: isDryRun,
  };

  try {
    const cursor = bucket.find({}).batchSize(batchSize);
    for await (const fileDoc of cursor) {
      stats.totalFiles += 1;
      const key = String(fileDoc.filename || '').replace(/^\/+/, '');
      if (!key) {
        stats.failed += 1;
        stats.failures.push({ id: String(fileDoc._id), error: 'Empty GridFS filename' });
        continue;
      }

      try {
        const buf = await streamToBuffer(bucket.openDownloadStream(fileDoc._id));
        const sha256Hex = crypto.createHash('sha256').update(buf).digest('hex');
        const sha256Base64 = crypto.createHash('sha256').update(buf).digest('base64');
        const contentType = fileDoc.metadata?.mimeType || 'application/octet-stream';

        let alreadySynced = false;
        try {
          const head = await s3.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
          if (head.Metadata?.sha256 === sha256Hex && Number(head.ContentLength) === buf.length) {
            alreadySynced = true;
          }
        } catch (headErr) {
          if (headErr?.$metadata?.httpStatusCode !== 404 && headErr?.name !== 'NotFound') {
            throw headErr;
          }
        }

        if (alreadySynced) {
          stats.skippedAlreadyVerified += 1;
          continue;
        }

        if (!isDryRun) {
          await s3.send(
            new PutObjectCommand({
              Bucket: bucketName,
              Key: key,
              Body: buf,
              ContentType: contentType,
              ChecksumSHA256: sha256Base64,
              Metadata: { sha256: sha256Hex },
            })
          );
          const verifiedHead = await s3.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
          if (verifiedHead.Metadata?.sha256 !== sha256Hex || Number(verifiedHead.ContentLength) !== buf.length) {
            throw new Error(`Checksum mismatch after upload for key=${key}`);
          }
        }

        stats.uploaded += 1;
      } catch (err) {
        stats.failed += 1;
        stats.failures.push({
          id: String(fileDoc._id),
          key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    await mongo.close();
  }

  console.log(JSON.stringify(stats, null, 2));
  if (stats.failed > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error('GridFS -> R2 backfill fatal error:', err);
  process.exit(1);
});

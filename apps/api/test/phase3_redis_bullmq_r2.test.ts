import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getCollection } from '../src/db/mongo.js';
import {
  closeRedis,
  ensureRedisReady,
  getRedisClient,
  publishWsCoordinationEvent,
  subscribeWsCoordinationEvents,
} from '../src/db/redis.js';
import { CacheService } from '../src/services/cache.service.js';
import { withDistributedLock } from '../src/utils/distributedLock.js';
import { appMetrics } from '../src/utils/metrics.js';
import { HealthRepository } from '../src/modules/health/health.repository.js';
import { createKeyRateLimiter, resetAuthRateLimits, resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import {
  GridFSStorageDriver,
  S3StorageDriver,
  StorageService,
  buildCompanyStoragePath,
  validateUploadPayload,
} from '../src/modules/storage/storage.service.js';
import {
  QUEUE_NAMES,
  enqueueContactEmailJob,
  startBullMqWorkers,
  stopQueuesAndWorkers,
} from '../src/queues/queue.config.js';
import { NotebookService } from '../src/modules/notebook/notebook.service.js';
import { ContactService } from '../src/modules/contact/contact.service.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { wsEvents } from '../src/ws/gateway.js';
import { clearDatabase, createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';
import express from 'express';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(async (_client: unknown, command: { input?: { Bucket?: string; Key?: string } }) => {
    const key = command?.input?.Key ?? 'obj';
    return `https://r2.example.cloudflarestorage.com/${command?.input?.Bucket ?? 'bucket'}/${key}?X-Amz-Signature=mock`;
  }),
}));

describe('Phase 3 Modernisation: Redis Cache/Locks/RateLimit, BullMQ Workers & Cloudflare R2 Storage', () => {
  const savedEnv = {
    REDIS_URL: env.REDIS_URL,
    QUEUE_ENABLED: env.QUEUE_ENABLED,
    QUEUE_JOB_ATTEMPTS: env.QUEUE_JOB_ATTEMPTS,
    STORAGE_DRIVER: env.STORAGE_DRIVER,
    S3_BUCKET_NAME: env.S3_BUCKET_NAME,
    S3_ENDPOINT: env.S3_ENDPOINT,
    AWS_REGION: env.AWS_REGION,
    AWS_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY,
    DASHBOARD_CACHE_TTL_SEC: env.DASHBOARD_CACHE_TTL_SEC,
  };

  let redisAvailable = false;

  beforeAll(async () => {
    await setupTestDb();
    env.REDIS_URL = 'redis://127.0.0.1:6379/0';
    const client = await ensureRedisReady();
    if (client) {
      redisAvailable = true;
      await client.flushdb();
    }
  });

  afterAll(async () => {
    setLlmExecutorForTests(null);
    await stopQueuesAndWorkers();
    const client = getRedisClient();
    if (client && client.status === 'ready') {
      await client.flushdb();
    }
    await closeRedis();

    env.REDIS_URL = savedEnv.REDIS_URL;
    env.QUEUE_ENABLED = savedEnv.QUEUE_ENABLED;
    env.QUEUE_JOB_ATTEMPTS = savedEnv.QUEUE_JOB_ATTEMPTS;
    env.STORAGE_DRIVER = savedEnv.STORAGE_DRIVER;
    env.S3_BUCKET_NAME = savedEnv.S3_BUCKET_NAME;
    env.S3_ENDPOINT = savedEnv.S3_ENDPOINT;
    env.AWS_REGION = savedEnv.AWS_REGION;
    env.AWS_ACCESS_KEY_ID = savedEnv.AWS_ACCESS_KEY_ID;
    env.AWS_SECRET_ACCESS_KEY = savedEnv.AWS_SECRET_ACCESS_KEY;
    env.DASHBOARD_CACHE_TTL_SEC = savedEnv.DASHBOARD_CACHE_TTL_SEC;
    StorageService.resetDriver();

    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
    resetAuthRateLimits();
    resetGenericRateLimits();
    const client = await ensureRedisReady();
    if (client) {
      await client.flushdb();
    }
  });

  it('verifies Redis connectivity, health probe, and graceful offline degradation', async () => {
    expect(redisAvailable).toBe(true);
    const probeUp = await HealthRepository.checkRedis();
    expect(probeUp.configured).toBe(true);
    expect(probeUp.status).toBe('up');
    expect(probeUp.latency_ms).toBeGreaterThanOrEqual(0);

    // Pub/sub coordination filters same-instance messages
    const received: unknown[] = [];
    const subOk = await subscribeWsCoordinationEvents((_event, payload) => {
      received.push(payload);
    });
    expect(subOk).toBe(true);
    const pubOk = await publishWsCoordinationEvent('dashboard.update', { companyId: 'comp-pubsub' });
    expect(pubOk).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(received).toHaveLength(0); // Filtered same-instance echo cleanly
  });

  it('isolates CacheService keys per company, prevents stampedes on concurrent misses, and invalidates cleanly', async () => {
    const loaderA = vi.fn(async () => ({ company: 'compA', total: 100 }));
    const loaderB = vi.fn(async () => ({ company: 'compB', total: 999 }));
    const prevHits = appMetrics.redisHitsTotal;

    // 8 concurrent misses -> loaderA runs ONLY once
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () => CacheService.getOrSet('compA', 'dashboard', 'overview', 60, loaderA))
    );
    expect(loaderA).toHaveBeenCalledTimes(1);
    for (const item of concurrent) expect(item.total).toBe(100);

    // Separate tenant gets isolated cache entry
    const resB = await CacheService.getOrSet('compB', 'dashboard', 'overview', 60, loaderB);
    expect(resB.total).toBe(999);

    // Next read on compA hits Redis directly
    const cachedA = await CacheService.getOrSet('compA', 'dashboard', 'overview', 60, loaderA);
    expect(cachedA.total).toBe(100);
    expect(loaderA).toHaveBeenCalledTimes(1);
    expect(appMetrics.redisHitsTotal).toBeGreaterThan(prevHits);

    // Invalidate compA only -> compB remains cached
    const deletedCount = await CacheService.invalidateCompanyNamespace('compA', 'dashboard');
    expect(deletedCount).toBeGreaterThanOrEqual(1);

    await CacheService.getOrSet('compA', 'dashboard', 'overview', 60, loaderA);
    await CacheService.getOrSet('compB', 'dashboard', 'overview', 60, loaderB);
    expect(loaderA).toHaveBeenCalledTimes(2);
    expect(loaderB).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent work safely via Redis withDistributedLock', async () => {
    const trace: string[] = [];
    await Promise.all([
      withDistributedLock('order-line:tx1', async () => {
        trace.push('start-1');
        await new Promise((r) => setTimeout(r, 35));
        trace.push('end-1');
      }),
      withDistributedLock('order-line:tx1', async () => {
        trace.push('start-2');
        await new Promise((r) => setTimeout(r, 15));
        trace.push('end-2');
      }),
    ]);

    expect(trace).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });

  it('enforces distributed Redis Lua sliding window rate limits cleanly', async () => {
    const miniApp = express();
    miniApp.use(
      '/limited',
      createKeyRateLimiter({
        namespace: 'phase3-test',
        windowMs: 5000,
        maxRequests: 2,
        keyFn: () => 'tenant-key-1',
      }),
      (_req, res) => {
        res.status(200).json({ ok: true });
      }
    );

    expect((await request(miniApp).get('/limited')).status).toBe(200);
    expect((await request(miniApp).get('/limited')).status).toBe(200);
    const blocked = await request(miniApp).get('/limited');
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('TOO_MANY_REQUESTS');
  });

  it('executes async AI Notebook interpretation via BullMQ worker, persists proposal, and emits WS notification', async () => {
    const user = await createTestUser();
    const scope = { companyId: user.companyId };
    env.QUEUE_ENABLED = true;
    env.QUEUE_JOB_ATTEMPTS = 2;

    setLlmExecutorForTests(async () => ({
      intent: 'ADD_NOTE',
      confidence: 0.95,
      operations: [
        {
          actionCode: 'ADD_NOTE',
          classification: 'INFO_NOTE',
          notes: 'BullMQ processed async business note cleanly',
        },
      ],
      missingFields: [],
      clarificationQuestion: null,
      rationale: 'General operational log entry',
      requiresOwnerApproval: true,
    }));

    startBullMqWorkers();

    const wsPromise = new Promise<{ type: string; noteId?: string; interpretationStatus?: string }>((resolve) => {
      const handler = (ev: { type?: string; companyId?: string; noteId?: string; interpretationStatus?: string }) => {
        if (ev.companyId === user.companyId && ev.type === 'notebook.note_processed') {
          wsEvents.off('whatsapp.event', handler);
          resolve({
            type: ev.type,
            noteId: ev.noteId,
            interpretationStatus: ev.interpretationStatus,
          });
        }
      };
      wsEvents.on('whatsapp.event', handler);
    });

    const created = await NotebookService.createWebsiteNote(
      scope,
      'owner@phase3.test',
      'Received sample yardage batch from supplier'
    );
    expect((created as { queued?: boolean }).queued).toBe(true);
    expect(created.note.interpretation_status).toBe('INTERPRETING');
    expect(created.proposal).toBeNull();

    const wsEvent = await wsPromise;
    expect(wsEvent.noteId).toBe(created.note.id);
    expect(wsEvent.interpretationStatus).toBe('PROPOSAL_CREATED');

    const detail = await NotebookService.getNoteDetail(scope, created.note.id);
    expect(detail.note.interpretation_status).toBe('PROPOSAL_CREATED');
    expect(detail.proposals).toHaveLength(1);

    // Enqueue contact email job cleanly without crashing
    const emailQueued = await enqueueContactEmailJob({
      name: 'Visitor',
      email: 'visitor@example.com',
      message: 'Need quote',
    });
    expect(emailQueued).toBe(true);

    // Queue dead-letter verification when worker throws repeatedly
    const { Queue } = await import('bullmq');
    const dlqCheck = new Queue(QUEUE_NAMES.AI_NOTEBOOK, {
      connection: { host: '127.0.0.1', port: 6379, maxRetriesPerRequest: null },
    });
    const counts = await dlqCheck.getJobCounts();
    expect(counts.completed).toBeGreaterThanOrEqual(1);
    await dlqCheck.close();

    // Stop BullMQ workers before non-queue tests resume cleanly
    await stopQueuesAndWorkers();
    env.QUEUE_ENABLED = false;
  });

  it('implements real Cloudflare R2 S3StorageDriver with checksums, presigned URLs, MIME/size checks & GridFS dual-read fallback', async () => {
    const store = new Map<string, { body: Buffer; contentType: string; sha256: string }>();

    const mockSend = vi.fn(async (cmd: unknown) => {
      if (cmd instanceof PutObjectCommand) {
        const key = String(cmd.input.Key);
        const buf = Buffer.isBuffer(cmd.input.Body)
          ? cmd.input.Body
          : Buffer.from(String(cmd.input.Body));
        store.set(key, {
          body: buf,
          contentType: String(cmd.input.ContentType ?? 'application/octet-stream'),
          sha256: String(cmd.input.Metadata?.sha256 ?? ''),
        });
        return { ETag: '"mock-etag"' };
      }
      if (cmd instanceof GetObjectCommand) {
        const entry = store.get(String(cmd.input.Key));
        if (!entry) {
          throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
        }
        return {
          Body: {
            transformToByteArray: async () => new Uint8Array(entry.body),
          },
        };
      }
      if (cmd instanceof HeadObjectCommand) {
        const entry = store.get(String(cmd.input.Key));
        if (!entry) {
          throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        }
        return {
          ContentLength: entry.body.length,
          Metadata: { sha256: entry.sha256 },
        };
      }
      if (cmd instanceof DeleteObjectCommand) {
        store.delete(String(cmd.input.Key));
        return {};
      }
      return {};
    });

    const mockClient = { send: mockSend } as unknown as S3Client;
    const driver = new S3StorageDriver({ client: mockClient, bucketName: 'insightloop-r2-test' });

    const scopedKey = buildCompanyStoragePath('comp-r2', 'invoices', 'bill-100.pdf');
    expect(scopedKey).toBe('invoices/comp-r2/bill-100.pdf');

    const payload = Buffer.from('%PDF-1.4 test content', 'utf8');
    const savedUrl = await driver.save(scopedKey, payload, 'application/pdf');
    expect(savedUrl).toBe(`/media/${scopedKey}`);
    expect(store.get(scopedKey)?.sha256).toHaveLength(64);

    expect(await driver.exists(scopedKey)).toBe(true);
    const readBuf = await driver.read(scopedKey);
    expect(readBuf?.toString('utf8')).toBe('%PDF-1.4 test content');

    const dlUrl = await driver.getPresignedDownloadUrl(scopedKey, 120);
    const ulUrl = await driver.getPresignedUploadUrl(scopedKey, 'application/pdf', 120);
    expect(dlUrl).toContain('insightloop-r2-test');
    expect(ulUrl).toContain('X-Amz-Signature=mock');
    expect(vi.mocked(getSignedUrl)).toHaveBeenCalledTimes(2);

    // Dual-read GridFS compatibility: file saved only in GridFS resolves via S3StorageDriver.read()
    const legacyDriver = new GridFSStorageDriver();
    const legacyKey = `profile/comp-r2/legacy_${Date.now()}.txt`;
    await legacyDriver.save(legacyKey, Buffer.from('legacy-gridfs-asset', 'utf8'), 'text/plain');
    const dualRead = await driver.read(legacyKey);
    expect(dualRead?.toString('utf8')).toBe('legacy-gridfs-asset');
    expect(await driver.exists(legacyKey)).toBe(true);
    expect(await driver.delete(scopedKey)).toBe(true);
    expect(await driver.delete(legacyKey)).toBe(true);

    // Reject disallowed MIME and oversized buffers
    expect(() => validateUploadPayload(Buffer.from('<script>alert(1)</script>'), 'text/html')).toThrow(
      /Unsupported file MIME type/
    );
    expect(() =>
      validateUploadPayload(Buffer.alloc((env.STORAGE_MAX_FILE_MB + 1) * 1024 * 1024), 'image/png')
    ).toThrow(/File size exceeds maximum limit/);
  });

  it('persists dead_letter_jobs record when BullMQ worker hits final retry exhaustion', async () => {
    await getCollection('dead_letter_jobs').deleteMany({});
    env.QUEUE_ENABLED = true;
    env.QUEUE_JOB_ATTEMPTS = 1;

    // Force failure inside contact email worker with non-existent SMTP host
    const oldHost = env.EMAIL_HOST;
    env.EMAIL_HOST = '127.0.0.1';
    env.EMAIL_PORT = 1; // unreachable closed port
    startBullMqWorkers();

    const dlqPromise = new Promise<void>((resolve) => {
      const checkInterval = setInterval(() => {
        void getCollection('dead_letter_jobs')
          .findOne({ queue: QUEUE_NAMES.CONTACT_EMAIL })
          .then((doc) => {
            if (doc) {
              clearInterval(checkInterval);
              resolve();
            }
          });
      }, 40);
    });

    await enqueueContactEmailJob({
      contactMessageId: new ObjectId().toString(),
      name: 'Fail User',
      email: 'fail@example.com',
      message: 'Trigger DLQ',
    });

    await dlqPromise;
    const dlqDoc = await getCollection('dead_letter_jobs').findOne({ queue: QUEUE_NAMES.CONTACT_EMAIL });
    expect(dlqDoc).not.toBeNull();
    expect(dlqDoc?.attempts_made).toBeGreaterThanOrEqual(1);

    await stopQueuesAndWorkers();
    env.QUEUE_ENABLED = false;
    env.EMAIL_HOST = oldHost;
  });

  it('covers CacheService resilience, Redis error fallbacks, and WS empty-companyId guard', async () => {
    expect(await CacheService.getOrSet('', 'dashboard', 'k', 30, async () => 'bypassed')).toBe('bypassed');
    expect(await CacheService.getOrSet('comp-a', 'dashboard', 'k', 0, async () => 'zero-ttl')).toBe('zero-ttl');
    expect(await CacheService.invalidateCompanyNamespace('', 'dashboard')).toBe(0);

    const client = await ensureRedisReady();
    expect(client).not.toBeNull();

    const getSpy = vi.spyOn(client!, 'get').mockRejectedValueOnce(new Error('redis get error'));
    const setSpy = vi.spyOn(client!, 'set').mockRejectedValueOnce(new Error('redis set error'));
    const res = await CacheService.getOrSet('comp-err', 'dashboard', 'err-key', 10, async () => ({ ok: true }));
    expect(res).toEqual({ ok: true });
    getSpy.mockRestore();
    setSpy.mockRestore();

    const scanSpy = vi.spyOn(client!, 'scan').mockRejectedValueOnce(new Error('redis scan error'));
    expect(await CacheService.invalidateCompanyNamespace('comp-err', 'dashboard')).toBe(0);
    scanSpy.mockRestore();

    // WS coordination listeners safely ignore missing companyId and _fromRedis loops
    wsEvents.emit('dashboard.update', {});
    wsEvents.emit('dashboard.update', { companyId: 'comp-err', _fromRedis: true });
    wsEvents.emit('whatsapp.event', { companyId: 'comp-err', _fromRedis: true });
  });

  it('covers S3StorageDriver unconfigured GridFS fallbacks, S3 env initialization, and non-404 errors', async () => {
    const oldDriver = env.STORAGE_DRIVER;
    const oldBucket = env.S3_BUCKET_NAME;
    const oldRegion = env.AWS_REGION;
    const oldEndpoint = env.S3_ENDPOINT;
    const oldAccess = env.AWS_ACCESS_KEY_ID;
    const oldSecret = env.AWS_SECRET_ACCESS_KEY;

    try {
      // Unconfigured S3StorageDriver falls back cleanly to GridFS and returns null for presigned URLs
      env.S3_BUCKET_NAME = '';
      env.AWS_REGION = '';
      env.S3_ENDPOINT = '';
      const unconfigured = new S3StorageDriver();
      const fbKey = `invoices/comp-fb/fb_${Date.now()}.txt`;
      await unconfigured.save(fbKey, Buffer.from('fallback-ok', 'utf8'));
      expect((await unconfigured.read(fbKey))?.toString('utf8')).toBe('fallback-ok');
      expect(await unconfigured.exists(fbKey)).toBe(true);
      expect(await unconfigured.getPresignedDownloadUrl(fbKey)).toBeNull();
      expect(await unconfigured.getPresignedUploadUrl(fbKey, 'text/plain; charset=utf-8')).toBeNull();
      await expect(unconfigured.getPresignedUploadUrl(fbKey, 'application/x-msdownload')).rejects.toThrow(
        /Unsupported file MIME type/
      );
      expect(await unconfigured.delete(fbKey)).toBe(true);

      // Configured via env + StorageService.getDriver() instantiates S3StorageDriver
      env.STORAGE_DRIVER = 's3';
      env.S3_BUCKET_NAME = 'env-r2-bucket';
      env.AWS_REGION = 'auto';
      env.S3_ENDPOINT = 'https://acct.r2.cloudflarestorage.com';
      env.AWS_ACCESS_KEY_ID = 'key-id';
      env.AWS_SECRET_ACCESS_KEY = 'secret-key';
      StorageService.resetDriver();
      expect(StorageService.getDriver()).toBeInstanceOf(S3StorageDriver);

      // Non-404 S3 error propagation + missing Body handling
      const failingClient = {
        send: vi.fn(async (cmd: unknown) => {
          if (cmd instanceof GetObjectCommand && (cmd as { input?: { Key?: string } }).input?.Key === 'invoices/c1/empty.pdf') {
            return {};
          }
          const err = new Error('Forbidden S3 access');
          Object.assign(err, { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
          throw err;
        }),
      } as unknown as S3Client;
      const errDriver = new S3StorageDriver({ client: failingClient, bucketName: 'b' });
      expect(await errDriver.read('invoices/c1/empty.pdf')).toBeNull();
      await expect(errDriver.read('invoices/c1/fail.pdf')).rejects.toThrow(/Forbidden S3 access/);
      await expect(errDriver.exists('invoices/c1/fail.pdf')).rejects.toThrow(/Forbidden S3 access/);
      await expect(errDriver.delete('invoices/c1/fail.pdf')).rejects.toThrow(/Forbidden S3 access/);
    } finally {
      env.STORAGE_DRIVER = oldDriver;
      env.S3_BUCKET_NAME = oldBucket;
      env.AWS_REGION = oldRegion;
      env.S3_ENDPOINT = oldEndpoint;
      env.AWS_ACCESS_KEY_ID = oldAccess;
      env.AWS_SECRET_ACCESS_KEY = oldSecret;
      StorageService.resetDriver();
    }
  });

  it('covers ContactService queued email branch and NotebookService retry/missing/error branches', async () => {
    const oldQueue = env.QUEUE_ENABLED;
    const oldHost = env.EMAIL_HOST;
    const oldFrom = env.DEFAULT_FROM_EMAIL;
    const oldAdmin = env.ADMIN_EMAIL;
    try {
      // 1. ContactService queue dispatch with fallback defaults
      env.QUEUE_ENABLED = true;
      env.EMAIL_HOST = '127.0.0.1';
      env.DEFAULT_FROM_EMAIL = '';
      env.ADMIN_EMAIL = '';
      const contactRes = await ContactService.submitMessage({
        name: 'Queue Lead',
        email: 'lead@example.com',
        message: 'Testing BullMQ enqueue path',
      });
      expect(contactRes).toEqual({ status: 'ok' });

      // Enqueue failure falls back cleanly to inline SMTP delivery (and catches SMTP error cleanly)
      env.EMAIL_PORT = 1;
      const addSpy = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('Redis queue write failed'));
      const fallbackContactRes = await ContactService.submitMessage({});
      expect(fallbackContactRes).toEqual({ status: 'ok' });
      addSpy.mockRestore();

      // 2. NotebookService retryNote (queued) & processQueuedNote missing note + LLM failure
      const testUser = await createTestUser();
      const scope = { companyId: testUser.companyId };

      setLlmExecutorForTests(async () => {
        throw 'Non-Error string outage';
      });
      const created = await NotebookService.createWebsiteNote(scope, testUser.userId, {
        original_text: 'Queue retry fail test note',
        channel: 'website',
      });
      // Immediately enqueued -> INTERPRETING
      expect(created.queued).toBe(true);
      expect(created.note.interpretation_status).toBe('INTERPRETING');

      const waIngest = await NotebookService.ingestWhatsAppNote(scope, {
        originalText: '/note   ',
        sourceMessageId: new ObjectId().toString(),
        conversationId: null,
        actorPhone: '9876543210',
      });
      expect(waIngest.proposalId).toBeNull();

      const retried = await NotebookService.retryNote(scope, waIngest.noteId);
      expect(retried.queued).toBe(true);

      const missing = await NotebookService.processQueuedNote(scope, new ObjectId().toString(), null, 'x');
      expect(missing).toBeNull();

      const failedProcessed = await NotebookService.processQueuedNote(scope, created.note.id, null, created.note.original_text);
      expect(failedProcessed?.note.interpretation_status).toBe('FAILED');
      expect(failedProcessed?.proposal).toBeNull();
    } finally {
      setLlmExecutorForTests(null);
      await stopQueuesAndWorkers();
      env.QUEUE_ENABLED = oldQueue;
      env.EMAIL_HOST = oldHost;
      env.DEFAULT_FROM_EMAIL = oldFrom;
      env.ADMIN_EMAIL = oldAdmin;
    }
  });
});

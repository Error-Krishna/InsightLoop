import crypto from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { getClient, getCollection } from '../db/mongo.js';
import { isPgConfigured, withSystemBypassRls } from '../db/postgres.js';
import { deadLetterJobs } from '../db/schema/index.js';
import { resolveCompanyPgUuid } from '../db/migration/idMap.js';
import { createBullMqConnection } from '../db/redis.js';
import type { TenantScope } from '../types/tenant.js';
import { withDistributedLock } from '../utils/distributedLock.js';
import { logger } from '../utils/logger.js';
import { appMetrics } from '../utils/metrics.js';
import { AiIntelligenceService } from '../modules/ai-intelligence/aiIntelligence.service.js';
import { NotebookService } from '../modules/notebook/notebook.service.js';
import { WhatsAppInboxService } from '../modules/whatsapp/inbox.service.js';
import { WhatsAppInboxRepository } from '../modules/whatsapp/inbox.repository.js';
import {
  WhatsAppAutomationService,
  registerWhatsAppOutboxQueueHook,
} from '../modules/whatsapp/automation.service.js';
import { type MetaCredentials } from '../types/whatsapp.js';
import { sendMailSmtp } from '../modules/contact/contact.service.js';

export const QUEUE_NAMES = {
  WHATSAPP_MEDIA: 'whatsapp-media',
  WHATSAPP_MESSAGE: 'whatsapp-message',
  WHATSAPP_OUTBOX: 'whatsapp-outbox',
  AI_NOTEBOOK: 'ai-notebook',
  CONTACT_EMAIL: 'contact-email',
} as const;

export interface WhatsAppMediaJobData {
  companyId: string;
  messageId: string;
  creds: MetaCredentials;
}

export interface WhatsAppMessageJobData {
  companyId: string;
  messageId: string;
  conversationId: string | null;
  connectionDisplayNumber: string;
}

export interface WhatsAppOutboxJobData {
  companyId: string;
  outboxJobId: string;
}

export interface AiNotebookJobData {
  companyId: string;
  noteId: string;
  conversationId: string | null;
  cleanText: string;
}

export interface ContactEmailJobData {
  contactMessageId?: string;
  name: string;
  email: string;
  message: string;
}

const queues = new Map<string, Queue>();
const workers: Worker[] = [];
const bullConnections: Redis[] = [];

export function isQueueSystemEnabled(): boolean {
  return Boolean(env.QUEUE_ENABLED && env.REDIS_URL?.trim());
}

function getOrCreateQueue(name: string): Queue | null {
  if (!isQueueSystemEnabled()) return null;
  let q = queues.get(name);
  if (!q) {
    const connection = createBullMqConnection();
    if (!connection) return null;
    bullConnections.push(connection);
    q = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: env.QUEUE_JOB_ATTEMPTS || 4,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 500,
        removeOnFail: false,
      },
    });
    queues.set(name, q);
  }
  return q;
}

async function recordDeadLetterJob(queueName: string, job: Job | undefined, err: Error): Promise<void> {
  if (!job) return;
  const maxAttempts = job.opts.attempts ?? (env.QUEUE_JOB_ATTEMPTS || 4);
  if (job.attemptsMade < maxAttempts) return;

  appMetrics.queueJobsFailedTotal += 1;
  try {
    const data = job.data as { companyId?: string };
    if (env.DB_BACKEND === 'postgres' || (isPgConfigured() && !getClient())) {
      const companyUuid =
        data.companyId && data.companyId !== 'global'
          ? await resolveCompanyPgUuid(data.companyId).catch(() => null)
          : null;
      await withSystemBypassRls(async (tx) => {
        await tx.insert(deadLetterJobs).values({
          companyId: companyUuid,
          queue: queueName,
          jobId: String(job.id ?? ''),
          payload: (job.data ?? null) as Record<string, unknown> | null,
          failedReason: err.message,
          attemptsMade: job.attemptsMade,
          createdAt: new Date(),
        });
      });
    } else {
      await getCollection('dead_letter_jobs').insertOne({
        queue: queueName,
        job_id: String(job.id ?? ''),
        company_id: data.companyId ?? 'global',
        payload: job.data,
        error_message: err.message,
        attempts_made: job.attemptsMade,
        failed_at: new Date(),
      });
    }
  } catch (persistErr: unknown) {
    logger.error({ persistErr, queueName, jobId: job.id }, 'Failed to persist dead-letter queue record');
  }
}

export async function enqueueWhatsAppMediaJob(data: WhatsAppMediaJobData): Promise<boolean> {
  const queue = getOrCreateQueue(QUEUE_NAMES.WHATSAPP_MEDIA);
  if (!queue) return false;
  await queue.add('download-media', data, {
    jobId: `wa-media-${data.companyId}-${data.messageId}`,
  });
  appMetrics.queueJobsEnqueuedTotal += 1;
  return true;
}

export async function enqueueWhatsAppMessageJob(data: WhatsAppMessageJobData): Promise<boolean> {
  const queue = getOrCreateQueue(QUEUE_NAMES.WHATSAPP_MESSAGE);
  if (!queue) return false;
  await queue.add('process-message', data, {
    jobId: `wa-msg-${data.companyId}-${data.messageId}`,
  });
  appMetrics.queueJobsEnqueuedTotal += 1;
  return true;
}

export async function enqueueWhatsAppOutboxJob(data: WhatsAppOutboxJobData): Promise<boolean> {
  const queue = getOrCreateQueue(QUEUE_NAMES.WHATSAPP_OUTBOX);
  if (!queue) return false;
  await queue.add('dispatch-outbox', data, {
    jobId: `wa-outbox-${data.companyId}-${data.outboxJobId}`,
  });
  appMetrics.queueJobsEnqueuedTotal += 1;
  return true;
}

registerWhatsAppOutboxQueueHook(async (companyId, outboxJobId) => {
  return enqueueWhatsAppOutboxJob({ companyId, outboxJobId });
});

export async function enqueueAiNotebookJob(data: AiNotebookJobData, version = 0): Promise<boolean> {
  const queue = getOrCreateQueue(QUEUE_NAMES.AI_NOTEBOOK);
  if (!queue) return false;
  const nonce = version > 0 ? `v${version}-${Date.now()}` : crypto.randomUUID();
  await queue.add('interpret-note', data, {
    jobId: `note-${data.companyId}-${data.noteId}-${nonce}`,
  });
  appMetrics.queueJobsEnqueuedTotal += 1;
  return true;
}

export async function enqueueContactEmailJob(data: ContactEmailJobData): Promise<boolean> {
  const queue = getOrCreateQueue(QUEUE_NAMES.CONTACT_EMAIL);
  if (!queue) return false;
  await queue.add('send-contact-email', data);
  appMetrics.queueJobsEnqueuedTotal += 1;
  return true;
}

function registerWorkerEvents(worker: Worker, queueName: string): void {
  worker.on('completed', () => {
    appMetrics.queueJobsCompletedTotal += 1;
  });
  worker.on('failed', (job, err) => {
    logger.warn({ queueName, jobId: job?.id, err: err.message }, 'BullMQ background job failed');
    void recordDeadLetterJob(queueName, job, err);
  });
}

export function startBullMqWorkers(): Worker[] {
  if (!isQueueSystemEnabled() || workers.length > 0) {
    return workers;
  }

  const makeWorkerConn = (): Redis => {
    const conn = createBullMqConnection();
    if (!conn) throw new Error('REDIS_URL is required to start BullMQ workers');
    bullConnections.push(conn);
    return conn;
  };

  const mediaWorker = new Worker<WhatsAppMediaJobData>(
    QUEUE_NAMES.WHATSAPP_MEDIA,
    async (job) => {
      const scope: TenantScope = { companyId: job.data.companyId };
      const msg = await WhatsAppInboxRepository.findMessageById(scope, job.data.messageId);
      if (!msg) return;
      await WhatsAppInboxService.downloadAndStoreInboundMedia(scope, job.data.creds, msg);
    },
    { connection: makeWorkerConn(), concurrency: 4 }
  );
  registerWorkerEvents(mediaWorker, QUEUE_NAMES.WHATSAPP_MEDIA);

  const messageWorker = new Worker<WhatsAppMessageJobData>(
    QUEUE_NAMES.WHATSAPP_MESSAGE,
    async (job) => {
      const scope: TenantScope = { companyId: job.data.companyId };
      const lockKey = `wa-conv:${scope.companyId}:${job.data.conversationId || job.data.messageId}`;
      await withDistributedLock(lockKey, async () => {
        const msg = await WhatsAppInboxRepository.findMessageById(scope, job.data.messageId);
        if (!msg) return;
        await AiIntelligenceService.processWhatsAppMessage(
          scope,
          msg,
          job.data.connectionDisplayNumber
        );
      });
    },
    { connection: makeWorkerConn(), concurrency: 5 }
  );
  registerWorkerEvents(messageWorker, QUEUE_NAMES.WHATSAPP_MESSAGE);

  const notebookWorker = new Worker<AiNotebookJobData>(
    QUEUE_NAMES.AI_NOTEBOOK,
    async (job) => {
      const scope: TenantScope = { companyId: job.data.companyId };
      await NotebookService.processQueuedNote(
        scope,
        job.data.noteId,
        job.data.conversationId,
        job.data.cleanText
      );
    },
    { connection: makeWorkerConn(), concurrency: 4 }
  );
  registerWorkerEvents(notebookWorker, QUEUE_NAMES.AI_NOTEBOOK);

  const contactWorker = new Worker<ContactEmailJobData>(
    QUEUE_NAMES.CONTACT_EMAIL,
    async (job) => {
      if (!env.EMAIL_HOST) return;
      const defaultFrom = env.DEFAULT_FROM_EMAIL || 'noreply@insightloop.io';
      const adminEmail = env.ADMIN_EMAIL || defaultFrom;
      await sendMailSmtp({
        host: env.EMAIL_HOST,
        port: env.EMAIL_PORT,
        useTls: env.EMAIL_USE_TLS,
        user: env.EMAIL_HOST_USER,
        pass: env.EMAIL_HOST_PASSWORD,
        from: defaultFrom,
        to: adminEmail,
        replyTo: job.data.email,
        subject: 'New Contact Message',
        body: `Name: ${job.data.name}\nEmail: ${job.data.email}\n\nMessage:\n${job.data.message}`,
      });
    },
    { connection: makeWorkerConn(), concurrency: 3 }
  );
  registerWorkerEvents(contactWorker, QUEUE_NAMES.CONTACT_EMAIL);

  const outboxWorker = new Worker<WhatsAppOutboxJobData>(
    QUEUE_NAMES.WHATSAPP_OUTBOX,
    async (job) => {
      const scope: TenantScope = { companyId: job.data.companyId };
      await WhatsAppAutomationService.executeOutboxJob(scope, job.data.outboxJobId);
    },
    { connection: makeWorkerConn(), concurrency: 4 }
  );
  registerWorkerEvents(outboxWorker, QUEUE_NAMES.WHATSAPP_OUTBOX);

  workers.push(mediaWorker, messageWorker, outboxWorker, notebookWorker, contactWorker);
  logger.info({ workerCount: workers.length }, 'BullMQ background workers started cleanly');
  return workers;
}

export async function stopQueuesAndWorkers(): Promise<void> {
  for (const w of workers.splice(0, workers.length)) {
    await w.close();
  }
  for (const q of queues.values()) {
    await q.close();
  }
  queues.clear();
  for (const conn of bullConnections.splice(0, bullConnections.length)) {
    try {
      await conn.quit();
    } catch {
      // SILENT-FALLBACK-REASON: Force disconnect on shutdown timeout
      conn.disconnect();
    }
  }
}

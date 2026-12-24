import { AsyncLocalStorage } from 'node:async_hooks';
import { Collection, Db, MongoClient, type ClientSession, type Document } from 'mongodb';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { getActiveTransactionSession, resetTransactionSupportCache } from './transaction.js';

export interface RequestMetricsContext {
  mongoDurationMs: number;
}

export const requestMetricsStorage = new AsyncLocalStorage<RequestMetricsContext>();
const commandStoreMap = new Map<number, RequestMetricsContext>();
const indexedDatabases = new WeakSet<Db>();
const inFlightIndexEnsures = new WeakMap<Db, Promise<void>>();

const ONE_ARG_OPTS_METHODS = new Set<string>([
  'insertOne',
  'insertMany',
  'findOne',
  'find',
  'countDocuments',
  'aggregate',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
]);

const TWO_ARG_OPTS_METHODS = new Set<string>([
  'updateOne',
  'updateMany',
  'replaceOne',
  'findOneAndUpdate',
  'findOneAndReplace',
]);

let client: MongoClient | null = null;
let db: Db | null = null;

function attachSessionToArgs(methodName: string, args: unknown[], session: ClientSession): unknown[] {
  const next = [...args];
  if (ONE_ARG_OPTS_METHODS.has(methodName)) {
    if (next.length === 0) {
      next.push(methodName === 'aggregate' ? [] : {});
    }
    const existingOpts = next[1];
    if (existingOpts && typeof existingOpts === 'object' && 'session' in existingOpts) {
      return next;
    }
    next[1] = {
      ...(typeof existingOpts === 'object' && existingOpts !== null ? existingOpts : {}),
      session,
    };
    return next;
  }

  if (TWO_ARG_OPTS_METHODS.has(methodName)) {
    while (next.length < 2) {
      next.push({});
    }
    const existingOpts = next[2];
    if (existingOpts && typeof existingOpts === 'object' && 'session' in existingOpts) {
      return next;
    }
    next[2] = {
      ...(typeof existingOpts === 'object' && existingOpts !== null ? existingOpts : {}),
      session,
    };
    return next;
  }

  return next;
}

function wrapCollectionWithSession<T extends Document>(collection: Collection<T>): Collection<T> {
  return new Proxy(collection, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (
        typeof prop === 'string' &&
        typeof value === 'function' &&
        (ONE_ARG_OPTS_METHODS.has(prop) || TWO_ARG_OPTS_METHODS.has(prop))
      ) {
        return (...args: unknown[]) => {
          const activeSession = getActiveTransactionSession();
          const finalArgs = activeSession ? attachSessionToArgs(prop, args, activeSession) : args;
          return (value as (...fnArgs: unknown[]) => unknown).apply(target, finalArgs);
        };
      }
      if (typeof value === 'function') {
        return (...args: unknown[]) => (value as (...fnArgs: unknown[]) => unknown).apply(target, args);
      }
      return value;
    },
  });
}

export async function connectMongo(customUri?: string, customDbName?: string): Promise<Db> {
  if (db && client) return db;

  const uri = customUri ?? env.MONGODB_URI;
  const dbName = customDbName ?? env.MONGODB_DB_NAME;

  // Runtime safety guard (Rule 3)
  if (env.NODE_ENV === 'test' || dbName.endsWith('_test')) {
    if (!dbName.endsWith('_test')) {
      throw new Error(`REFUSING: DB name must end in '_test'. Got: ${dbName}`);
    }
    if (!uri.includes('localhost') && !uri.includes('127.0.0.1')) {
      throw new Error(`REFUSING: Host must be local. Got: ${uri}`);
    }
  }

  const maxPoolSize = env.MONGODB_MAX_POOL_SIZE;
  const minPoolSize = Math.min(env.MONGODB_MIN_POOL_SIZE, maxPoolSize);

  client = new MongoClient(uri, {
    monitorCommands: true,
    maxPoolSize,
    minPoolSize,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    socketTimeoutMS: env.MONGODB_SOCKET_TIMEOUT_MS,
    maxIdleTimeMS: 60000,
    retryWrites: true,
    retryReads: true,
  });

  client.on('commandStarted', (event) => {
    const store = requestMetricsStorage.getStore();
    if (store) {
      commandStoreMap.set(event.requestId, store);
    }
  });

  client.on('commandSucceeded', (event) => {
    const store = commandStoreMap.get(event.requestId);
    if (store) {
      commandStoreMap.delete(event.requestId);
      store.mongoDurationMs += event.duration;
    }
  });

  client.on('commandFailed', (event) => {
    const store = commandStoreMap.get(event.requestId);
    if (store) {
      commandStoreMap.delete(event.requestId);
      store.mongoDurationMs += event.duration;
    }
  });

  client.on('serverHeartbeatFailed', (event) => {
    logger.warn({ duration: event.duration, connectionId: event.connectionId }, 'MongoDB heartbeat failed');
  });

  client.on('error', (err) => {
    logger.error({ err }, 'MongoDB client error');
  });

  await client.connect();
  db = client.db(dbName);
  await ensureIndexes(db);

  // Measure MongoDB round-trip latency at startup (Section 1.3)
  let pingMs = 0;
  let findOneMs = 0;
  try {
    const pingStart = performance.now();
    await db.command({ ping: 1 });
    pingMs = Math.round((performance.now() - pingStart) * 100) / 100;

    const findStart = performance.now();
    await db.collection('schema_migrations').findOne({});
    findOneMs = Math.round((performance.now() - findStart) * 100) / 100;
  } catch {
    // SILENT-FALLBACK-REASON: Non-fatal if schema_migrations does not exist yet
  }

  let sanitizedHost = 'localhost';
  try {
    const match = /@([^/?#]+)/.exec(uri);
    if (match) {
      sanitizedHost = match[1];
    } else {
      const parsed = new URL(uri.replace(/^mongodb(\+srv)?:\/\//, 'http://'));
      sanitizedHost = parsed.host;
    }
  } catch {
    // SILENT-FALLBACK-REASON: Fallback to localhost if URI host parsing fails
  }

  logger.info(
    { dbName, host: sanitizedHost, pingMs, findOneMs, maxPoolSize, minPoolSize },
    'Connected to MongoDB & verified round-trip latency'
  );
  return db;
}

export async function ensureIndexes(database: Db): Promise<void> {
  if (indexedDatabases.has(database)) {
    return;
  }

  const existingPromise = inFlightIndexEnsures.get(database);
  if (existingPromise) {
    return existingPromise;
  }

  const work = (async () => {
    await Promise.all([
      database.collection('user').createIndex({ email: 1 }, { unique: true }),
      database.collection('company').createIndex({ company_id: 1 }, { unique: true }),
      database.collection('bills').createIndex({ company_id: 1, invoice_number: 1 }, { unique: true }),
      database.collection('bills').createIndex({ company_id: 1, type: 1, date: -1 }),
      database.collection('bills').createIndex({ company_id: 1, profit_confirmed_at: 1 }),
      database.collection('bills').createIndex({ company_id: 1, created_at: -1 }),
      database.collection('bills').createIndex({ company_id: 1, bill_type: 1, created_at: -1 }),
      database.collection('bills').createIndex({ company_id: 1, profit_confirmed: 1, profit_confirmed_at: 1 }),
      database.collection('inventory_items').createIndex({ company_id: 1, sku: 1 }, { unique: true }),
      database.collection('inventory_items').createIndex({ company_id: 1, type: 1 }),
      database.collection('inventory_items').createIndex({ company_id: 1, type: 1, updated_at: -1, _id: -1 }),
      database.collection('inventory_items').createIndex({ company_id: 1, warehouse_id: 1 }),
      database.collection('warehouses').createIndex({ company_id: 1, name: 1 }),
      database.collection('workers').createIndex({ company_id: 1, is_active: 1, created_at: -1 }),
      database.collection('workers').createIndex({ company_id: 1, created_at: -1 }),
      database.collection('material_assignments').createIndex({ company_id: 1, worker: 1 }),
      database.collection('material_assignments').createIndex({ company_id: 1, worker_id: 1 }),
      database.collection('material_assignments').createIndex({ company_id: 1, bill_id: 1, status: 1 }),
      database.collection('material_assignments').createIndex({ company_id: 1, bill_id: 1 }),
      database.collection('material_assignments').createIndex({ company_id: 1, status: 1, assignment_date: -1 }),
      database.collection('stock_movements').createIndex({ company_id: 1, bill_id: 1, date: -1 }),
      database.collection('pay_records').createIndex({ company_id: 1, worker: 1 }),
      database.collection('pay_records').createIndex({ company_id: 1, worker_id: 1 }),
      database.collection('pay_records').createIndex({ company_id: 1, date: 1 }),
      database.collection('pay_records').createIndex({ company_id: 1, date: -1 }),
      // Additive WhatsApp Foundation indexes (Milestone M1)
      database.collection('whatsapp_connections').createIndex({ company_id: 1 }, { unique: true }),
      database.collection('whatsapp_connections').createIndex(
        { provider: 1, phone_number_id: 1 },
        {
          unique: true,
          partialFilterExpression: {
            status: { $in: ['CONNECTED', 'PENDING_SETUP', 'DEGRADED', 'REAUTH_REQUIRED'] },
          },
        }
      ),
      database.collection('whatsapp_webhook_events').createIndex({ event_key: 1 }, { unique: true }),
      database.collection('whatsapp_webhook_events').createIndex({ company_id: 1, received_at: -1 }),
      database.collection('whatsapp_messages').createIndex(
        { company_id: 1, provider: 1, provider_message_id: 1 },
        {
          unique: true,
          partialFilterExpression: { provider_message_id: { $type: 'string' } },
        }
      ),
      database.collection('whatsapp_messages').createIndex({ company_id: 1, bill_id: 1, created_at: -1 }),
      database.collection('whatsapp_messages').createIndex({ company_id: 1, created_at: -1 }),
      database.collection('whatsapp_messages').createIndex({ company_id: 1, conversation_id: 1, timestamp: 1 }),
      // Additive WhatsApp Inbox, Processing Queue, Notebook, Approvals & Ledger indexes (Milestones M2-M6)
      database.collection('whatsapp_contacts').createIndex({ company_id: 1, normalized_phone: 1 }, { unique: true }),
      database.collection('whatsapp_contacts').createIndex({ company_id: 1, updated_at: -1 }),
      database.collection('whatsapp_conversations').createIndex({ company_id: 1, normalized_phone: 1 }, { unique: true }),
      database.collection('whatsapp_conversations').createIndex({ company_id: 1, last_message_at: -1 }),
      database.collection('whatsapp_conversations').createIndex({ company_id: 1, unread_count: 1 }),
      database.collection('whatsapp_processing_jobs').createIndex({ status: 1, next_attempt_at: 1 }),
      database.collection('whatsapp_processing_jobs').createIndex({ company_id: 1, created_at: -1 }),
      database.collection('business_notes').createIndex({ company_id: 1, created_at: -1 }),
      database.collection('business_notes').createIndex({ company_id: 1, source_message_id: 1 }),
      database.collection('business_action_proposals').createIndex({ company_id: 1, status: 1, created_at: -1 }),
      database.collection('business_action_proposals').createIndex({ company_id: 1, source_type: 1, source_id: 1 }),
      database.collection('business_action_executions').createIndex(
        { company_id: 1, proposal_id: 1, action_id: 1 },
        { unique: true }
      ),
      database.collection('business_action_logs').createIndex({ company_id: 1, proposal_id: 1, timestamp: 1 }),
      database.collection('business_action_logs').createIndex({ company_id: 1, timestamp: -1 }),
      database.collection('financial_journal_entries').createIndex({ company_id: 1, journal_group_id: 1 }),
      database.collection('financial_journal_entries').createIndex({ company_id: 1, event_date: -1 }),
      database.collection('financial_journal_entries').createIndex({ company_id: 1, source_type: 1, source_id: 1 }),
      database.collection('financial_journal_entries').createIndex(
        { company_id: 1, idempotency_key: 1 },
        {
          unique: true,
          partialFilterExpression: { idempotency_key: { $type: 'string' } },
        }
      ),
    ]);
    indexedDatabases.add(database);
  })();

  inFlightIndexEnsures.set(database, work);
  try {
    await work;
  } finally {
    inFlightIndexEnsures.delete(database);
  }
}

export function getDb(): Db {
  if (!db) {
    throw new Error('Database not connected. Call connectMongo() first.');
  }
  return db;
}

export function getClient(): MongoClient | null {
  return client;
}

export function getCollection<T extends Document = Document>(name: string): Collection<T> {
  return wrapCollectionWithSession(getDb().collection<T>(name));
}

export async function closeMongo(force = false): Promise<void> {
  resetTransactionSupportCache();
  if (client) {
    const c = client;
    client = null;
    db = null;
    try {
      await c.close(force);
    } catch {
      // SILENT-FALLBACK-REASON: Pool connection interruptions during shutdown are safely swallowed
    }
  }
}

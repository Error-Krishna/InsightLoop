import { AsyncLocalStorage } from 'node:async_hooks';
import type { ClientSession } from 'mongodb';
import { getClient, getDb } from './mongo.js';
import { isPgConfigured, withPgTransaction } from './postgres.js';
import { env } from '../config/env.js';

let cachedSupportsTransactions: boolean | null = null;
const transactionSessionStorage = new AsyncLocalStorage<ClientSession>();

export function resetTransactionSupportCache(): void {
  cachedSupportsTransactions = null;
}

/**
 * Returns the active MongoDB transaction session propagated via AsyncLocalStorage
 * for the current async execution context, or undefined if not in a transaction.
 */
export function getActiveTransactionSession(): ClientSession | undefined {
  return transactionSessionStorage.getStore();
}

/**
 * Runs a callback outside of any inherited transaction session (e.g. for
 * non-transactional audit/compensating writes on failure).
 */
export function runOutsideTransaction<T>(fn: () => T): T {
  return transactionSessionStorage.exit(fn);
}

/**
 * Inspects the active MongoDB deployment topology once per connection lifecycle.
 * Multi-document ACID transactions succeed only on replica sets or mongos routers.
 */
export async function supportsMongoTransactions(): Promise<boolean> {
  if (cachedSupportsTransactions !== null) {
    return cachedSupportsTransactions;
  }
  try {
    const hello = await getDb().admin().command({ hello: 1 });
    cachedSupportsTransactions = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
  } catch {
    // SILENT-FALLBACK-REASON: Standalone/restricted topologies default to durable saga mode
    cachedSupportsTransactions = false;
  }
  return cachedSupportsTransactions;
}

/**
 * Runs an atomic unit of work inside a MongoDB transaction when replica-set
 * support is verified, propagating the active ClientSession through AsyncLocalStorage
 * to every repository operation via getCollection().
 */
export async function withOptionalTransaction<T>(fn: () => Promise<T>): Promise<{
  result: T;
  usedTransaction: boolean;
}> {
  const usePgTx = isPgConfigured() && (env.DB_BACKEND === 'postgres' || Boolean((env.PG_MODULES || '').trim()));
  const execWithOptionalPg = async (): Promise<T> => (usePgTx ? withPgTransaction(() => fn()) : fn());

  // When PostgreSQL is the primary runtime database, execute solely inside ACID PG transaction
  if (env.DB_BACKEND === 'postgres' && isPgConfigured()) {
    return { result: await withPgTransaction(() => fn()), usedTransaction: true };
  }

  const existingSession = transactionSessionStorage.getStore();
  if (existingSession) {
    return { result: await fn(), usedTransaction: true };
  }

  const client = getClient();
  const useTx = Boolean(client) && (await supportsMongoTransactions());
  if (!useTx || !client) {
    return { result: await execWithOptionalPg(), usedTransaction: usePgTx };
  }

  const session = client.startSession();
  try {
    let output!: T;
    await session.withTransaction(async () => {
      output = await transactionSessionStorage.run(session, execWithOptionalPg);
    });
    return { result: output, usedTransaction: true };
  } finally {
    await session.endSession();
  }
}

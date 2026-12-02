import { getClient, getDb } from '../db/mongo.js';

let cachedSupportsTransactions: boolean | null = null;

export function resetTransactionSupportCache(): void {
  cachedSupportsTransactions = null;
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
 * support is verified; otherwise executes sequentially inside the caller's
 * durable saga lock without throwing standalone transaction errors.
 */
export async function withOptionalTransaction<T>(fn: () => Promise<T>): Promise<{
  result: T;
  usedTransaction: boolean;
}> {
  const client = getClient();
  const useTx = Boolean(client) && (await supportsMongoTransactions());
  if (!useTx || !client) {
    return { result: await fn(), usedTransaction: false };
  }

  const session = client.startSession();
  try {
    let output!: T;
    await session.withTransaction(async () => {
      output = await fn();
    });
    return { result: output, usedTransaction: true };
  } finally {
    await session.endSession();
  }
}

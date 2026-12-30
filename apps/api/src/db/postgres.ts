import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import * as schema from './schema/index.js';

export type PgDatabase = PostgresJsDatabase<typeof schema>;
export type PgTx = Parameters<Parameters<PgDatabase['transaction']>[0]>[0];
export type PgDbOrTx = PgDatabase | PgTx;

const pgTxStorage = new AsyncLocalStorage<PgTx>();

let pgSqlClient: ReturnType<typeof postgres> | null = null;
let drizzleDb: PgDatabase | null = null;
let lastPgUrl = '';

export function isPgConfigured(): boolean {
  return Boolean((env.DATABASE_URL || '').trim());
}

/**
 * Checks whether PostgreSQL is the authoritative datastore for the named module.
 * Controlled cleanly via DB_BACKEND ('mongo' | 'dual_shadow' | 'postgres') and PG_MODULES.
 */
export function isPgEnabledForModule(moduleName: string): boolean {
  if (!isPgConfigured()) return false;
  if (env.DB_BACKEND === 'postgres') return true;
  const rawList = (env.PG_MODULES || '')
    .split(',')
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
  if (rawList.includes('*') || rawList.includes('all')) return true;
  return rawList.includes(moduleName.trim().toLowerCase());
}

export function isShadowReadEnabled(): boolean {
  return isPgConfigured() && env.DB_BACKEND === 'dual_shadow';
}

export function getPgClient(): ReturnType<typeof postgres> | null {
  const url = (env.DATABASE_URL || '').trim();
  if (!url) return null;

  if (pgSqlClient && lastPgUrl !== url) {
    void pgSqlClient.end({ timeout: 2 }).catch(() => {
      // SILENT-FALLBACK-REASON: Reconfiguring PostgreSQL connection closes stale client cleanly
    });
    pgSqlClient = null;
    drizzleDb = null;
  }

  if (!pgSqlClient) {
    lastPgUrl = url;
    pgSqlClient = postgres(url, {
      max: env.PG_POOL_MAX || 20,
      idle_timeout: 20,
      max_lifetime: 1800,
      connect_timeout: 10,
      prepare: false,
    });
    drizzleDb = drizzle(pgSqlClient, { schema });
  }
  return pgSqlClient;
}

export function getPgDb(): PgDbOrTx {
  const activeTx = pgTxStorage.getStore();
  if (activeTx) return activeTx;

  getPgClient();
  if (!drizzleDb) {
    throw new Error('PostgreSQL database not configured. Set DATABASE_URL first.');
  }
  return drizzleDb;
}

export function getRootPgDb(): PgDatabase {
  getPgClient();
  if (!drizzleDb) {
    throw new Error('PostgreSQL database not configured. Set DATABASE_URL first.');
  }
  return drizzleDb;
}

export async function connectPostgres(): Promise<PgDatabase | null> {
  if (!isPgConfigured()) return null;
  const rootDb = getRootPgDb();
  await rootDb.execute(sql`SELECT 1`);
  logger.info({ maxPool: env.PG_POOL_MAX || 20 }, 'Connected to PostgreSQL 17 pool cleanly');
  return rootDb;
}

export async function closePostgres(): Promise<void> {
  if (pgSqlClient) {
    await pgSqlClient.end({ timeout: 5 });
    pgSqlClient = null;
    drizzleDb = null;
    lastPgUrl = '';
  }
}

export async function withPgTransaction<T>(fn: (tx: PgTx) => Promise<T>): Promise<T> {
  const existingTx = pgTxStorage.getStore();
  if (existingTx) {
    return fn(existingTx);
  }
  const rootDb = getRootPgDb();
  return rootDb.transaction(async (tx) => pgTxStorage.run(tx, () => fn(tx)));
}

/**
 * Runs work inside a PostgreSQL transaction with transaction-local Row-Level Security
 * GUC `app.current_company_id` bound to the resolved company UUID.
 */
export async function withTenantPgSession<T>(
  companyUuid: string,
  fn: (tx: PgTx) => Promise<T>
): Promise<T> {
  return withPgTransaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.bypass_rls', 'off', true), set_config('app.current_company_id', ${companyUuid}, true)`
    );
    return fn(tx);
  });
}

/**
 * Runs cross-tenant system/auth lookups (e.g. login by email, ETL reconciliation) inside
 * an explicit transaction-local RLS bypass scope that never leaks across pooled connections.
 */
export async function withSystemBypassRls<T>(fn: (tx: PgTx) => Promise<T>): Promise<T> {
  return withPgTransaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.bypass_rls', 'on', true)`);
    return fn(tx);
  });
}

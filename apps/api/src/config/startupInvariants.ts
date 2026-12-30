import type { Db } from 'mongodb';
import { sql } from 'drizzle-orm';
import { env, validateEnv } from './env.js';
import { ensureIndexes } from '../db/mongo.js';
import { getRootPgDb, isPgConfigured } from '../db/postgres.js';

export const EXPECTED_SCHEMA_VERSION = 1;

export class StartupInvariantError extends Error {
  constructor(message: string) {
    super(`STARTUP INVARIANT FAILURE: ${message}`);
    this.name = 'StartupInvariantError';
  }
}

const KNOWN_INSECURE_SECRETS = new Set([
  'test-secret-key-must-be-long-enough-32-chars',
  'dev-secret-change-me',
  'changeme',
  'secret',
]);

const REQUIRED_PG_TABLES = [
  'companies',
  'users',
  'roles',
  'user_roles',
  'user_sessions',
  'system_settings',
  'audit_logs',
  'approval_rules',
  'bills',
  'inventory_items',
  'storage_objects',
] as const;

export function validateStartupEnvAndJwt(options?: {
  jwtSecret?: string;
  nodeEnv?: string;
  rawEnv?: NodeJS.ProcessEnv;
}): ReturnType<typeof validateEnv> {
  const currentEnv = options?.nodeEnv ?? env.NODE_ENV;
  const currentSecret = options?.jwtSecret ?? env.JWT_SECRET;

  let parsed: ReturnType<typeof validateEnv>;
  try {
    parsed = validateEnv(options?.rawEnv ?? process.env);
  } catch (err) {
    throw new StartupInvariantError(`Required environment variables are invalid or missing: ${(err as Error).message}`);
  }

  if (!currentSecret || currentSecret.length < 32) {
    throw new StartupInvariantError('JWT secret is default or <32 chars. Minimum 32 characters required.');
  }
  if (currentEnv === 'production' && KNOWN_INSECURE_SECRETS.has(currentSecret)) {
    throw new StartupInvariantError('JWT secret is default or insecure in production.');
  }

  return parsed;
}

export async function assertPostgresStartupInvariants(options?: {
  jwtSecret?: string;
  nodeEnv?: string;
  rawEnv?: NodeJS.ProcessEnv;
  skipSchemaCheck?: boolean;
}): Promise<void> {
  validateStartupEnvAndJwt(options);

  if (!isPgConfigured()) {
    throw new StartupInvariantError('DATABASE_URL is required when PostgreSQL is the primary runtime database.');
  }

  const rootDb = getRootPgDb();
  try {
    await rootDb.execute(sql`SELECT 1`);
  } catch (err) {
    throw new StartupInvariantError(`PostgreSQL cannot be reached: ${(err as Error).message}`);
  }

  if (!options?.skipSchemaCheck) {
    for (const table of REQUIRED_PG_TABLES) {
      const check = await rootDb.execute<{ reg: string | null }>(
        sql`SELECT to_regclass(${`public.${table}`}) AS reg`
      );
      if (!check[0]?.reg) {
        throw new StartupInvariantError(
          `Required PostgreSQL table "${table}" is missing. Run "pnpm --filter @insightloop/api drizzle:migrate" before starting the API.`
        );
      }
    }
  }
}

export async function assertStartupInvariants(
  database: Db,
  options?: {
    jwtSecret?: string;
    nodeEnv?: string;
    expectedVersion?: number;
    skipIndexVerification?: boolean;
    rawEnv?: NodeJS.ProcessEnv;
  }
): Promise<void> {
  const expectedVer = options?.expectedVersion ?? EXPECTED_SCHEMA_VERSION;
  validateStartupEnvAndJwt(options);

  // 3. Verify MongoDB Reachability
  try {
    await database.command({ ping: 1 });
  } catch (err) {
    throw new StartupInvariantError(`MongoDB cannot be reached: ${(err as Error).message}`);
  }

  // 4. Build and verify MongoDB Indexes
  if (!options?.skipIndexVerification) {
    try {
      await ensureIndexes(database);
      // Verify an essential index actually exists
      const userIndexes = await database.collection('user').indexes();
      const hasEmailIndex = userIndexes.some((idx) => idx.key && 'email' in idx.key);
      if (!hasEmailIndex) {
        throw new Error('user email index verification failed');
      }
    } catch (err) {
      throw new StartupInvariantError(`Mongo indexes cannot be built/verified: ${(err as Error).message}`);
    }
  }

  // 5. Verify Schema Migration Version
  const migrationColl = database.collection('schema_migrations');
  const migrationDoc = await migrationColl.findOne({ name: 'current_version' });
  if (migrationDoc) {
    if (migrationDoc.version !== expectedVer) {
      throw new StartupInvariantError(
        `Schema migration version does not match. Expected version ${expectedVer}, found ${migrationDoc.version}.`
      );
    }
  } else {
    // Initialize current migration version on fresh database
    await migrationColl.updateOne(
      { name: 'current_version' },
      { $set: { version: expectedVer, applied_at: new Date() } },
      { upsert: true }
    );
  }
}

export async function assertRuntimeStartupInvariants(mongoDb: Db | null): Promise<void> {
  const backend = env.DB_BACKEND;
  if (backend === 'postgres') {
    await assertPostgresStartupInvariants();
    return;
  }
  if (!mongoDb) {
    throw new StartupInvariantError(`MongoDB connection is required for DB_BACKEND=${backend}.`);
  }
  await assertStartupInvariants(mongoDb);
  if (isPgConfigured()) {
    await assertPostgresStartupInvariants({ skipSchemaCheck: backend !== 'dual_shadow' });
  }
}

import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: path.resolve(import.meta.dirname, '../../.env') });
  dotenv.config();
}

const KNOWN_INSECURE_SECRETS = new Set([
  'test-secret-key-must-be-long-enough-32-chars',
  'dev-secret-change-me',
  'changeme',
  'secret',
]);

export function parseEnvBool(value: unknown, defaultValue = false): boolean {
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  const str = String(value).trim().toLowerCase();
  return str === '1' || str === 'true' || str === 'yes' || str === 'on';
}

export function envBoolSchema(defaultValue = false) {
  return z.preprocess((val) => parseEnvBool(val, defaultValue), z.boolean());
}

export function getEnvSchema(
  isProduction: boolean,
  effectiveBackend: 'mongo' | 'dual_shadow' | 'postgres' = 'postgres'
) {
  const requiresMongo = effectiveBackend === 'mongo' || effectiveBackend === 'dual_shadow';
  const requiresPostgres = effectiveBackend === 'postgres' || effectiveBackend === 'dual_shadow';

  return z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(4000),
    HOST: z.string().default('0.0.0.0'),
    MONGODB_URI:
      isProduction && requiresMongo
        ? z.string({ message: 'MONGODB_URI is required when DB_BACKEND uses MongoDB.' }).min(1, 'MONGODB_URI is required when DB_BACKEND uses MongoDB.')
        : z.string().default(requiresMongo ? 'mongodb://localhost:27017/InsightLoop_test' : ''),
    MONGODB_DB_NAME:
      isProduction && requiresMongo
        ? z.string({ message: 'MONGODB_DB_NAME is required when DB_BACKEND uses MongoDB.' }).min(1, 'MONGODB_DB_NAME is required when DB_BACKEND uses MongoDB.')
        : z.string().default(requiresMongo ? 'InsightLoop_test' : ''),
    JWT_SECRET: isProduction
      ? z.string({ message: 'JWT_SECRET is required in production.' }).min(1, 'JWT_SECRET is required in production.')
      : z.string().default('test-secret-key-must-be-long-enough-32-chars'),
    JWT_ACCESS_EXPIRES_IN: z.string().default('1h'),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
    REDIS_URL: z.string().optional().default(''),
    DATABASE_URL:
      isProduction && requiresPostgres
        ? z.string({ message: 'DATABASE_URL is required in production when DB_BACKEND=postgres.' }).min(1, 'DATABASE_URL is required in production when DB_BACKEND=postgres.')
        : z.string().optional().default(''),
    PG_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
    DB_BACKEND: z.enum(['mongo', 'dual_shadow', 'postgres']).default(effectiveBackend),
    PG_MODULES: z.string().optional().default(''),
    DASHBOARD_CACHE_TTL_SEC: z.coerce.number().int().min(0).max(3600).default(30),
    QUEUE_ENABLED: envBoolSchema(false),
    RUN_EMBEDDED_WORKERS: envBoolSchema(false),
    QUEUE_JOB_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
    CORS_ORIGIN: isProduction
      ? z.string({ message: 'CORS_ORIGIN is required in production.' }).min(1, 'CORS_ORIGIN is required in production.')
      : z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
    WHATSAPP_ENABLED: envBoolSchema(false),
    WHATSAPP_PROVIDER: z.enum(['meta', 'openwa']).default('meta'),
    // Allow custom Argon2id / Mongo / HTTP timeout parameters
    MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    MONGODB_MIN_POOL_SIZE: z.coerce.number().int().min(0).max(100).default(5),
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(500).default(5000),
    MONGODB_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),
    HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),
    ARGON2_MEMORY_COST: z.coerce.number().int().min(4096).default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).default(1),
    REHASH_PASSWORDS_ON_LOGIN: envBoolSchema(true),
    GOOGLE_CLIENT_ID: isProduction
      ? z.string().optional().default('')
      : z.string().optional().default('mock-google-client-id'),
    AUTH_ALLOW_GOOGLE_LOGIN: envBoolSchema(false),
    BOOTSTRAP_SETUP_TOKEN: z.string().optional().default(''),
    AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
    AUTH_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    APP_TIME_ZONE: z.string().default('Asia/Kolkata'),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(15 * 60 * 1000),
    AUTH_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().default(10),
    TRUST_PROXY: z.string().default('1'),
    STORAGE_DRIVER: z.enum(['postgres', 's3', 'gridfs', 'local']).default(effectiveBackend === 'postgres' ? 'postgres' : 'gridfs'),
    S3_BUCKET_NAME: z.string().optional().default(''),
    S3_ENDPOINT: z.string().optional().default(''),
    S3_FORCE_PATH_STYLE: envBoolSchema(false),
    STORAGE_MAX_FILE_MB: z.coerce.number().int().min(1).max(100).default(5),
    AWS_REGION: z.string().optional().default(''),
    AWS_ACCESS_KEY_ID: z.string().optional().default(''),
    AWS_SECRET_ACCESS_KEY: z.string().optional().default(''),
    OPENWA_API_KEY: z.string().optional().default(''),
    OPENWA_BASE_URL: z.string().default('http://localhost:2785'),
    WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
    WHATSAPP_ACCESS_TOKEN: z.string().optional().default(''),
    WHATSAPP_BUSINESS_ACCOUNT_ID: z.string().optional().default(''),
    WHATSAPP_API_VERSION: z.string().default('v21.0'),
    WHATSAPP_BILL_TEMPLATE_NAME: z.string().default('bill_share'),
    WHATSAPP_BILL_TEMPLATE_LANGUAGE: z.string().default('en_US'),
    WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR: envBoolSchema(false),
    META_APP_ID: z.string().optional().default(''),
    META_APP_SECRET: z.string().optional().default(''),
    META_GRAPH_API_VERSION: z.string().default('v24.0'),
    META_WEBHOOK_VERIFY_TOKEN: z.string().optional().default(''),
    META_EMBEDDED_SIGNUP_CONFIG_ID: z.string().optional().default(''),
    META_TOKEN_ENCRYPTION_KEY: z.string().optional().default(''),
    AI_PROVIDER: z.enum(['none', 'gemini', 'openai', 'groq']).default('none'),
    AI_API_KEY: z.string().optional().default(''),
    AI_MODEL: z.string().default('gemini-2.5-flash'),
    AI_BASE_URL: z.string().optional().default(''),
    WHATSAPP_MEDIA_MAX_MB: z.coerce.number().default(10),
    WHATSAPP_RETENTION_DAYS: z.coerce.number().default(180),
    GOOGLE_TOKENINFO_URL: z.string().default('https://oauth2.googleapis.com/tokeninfo'),
    SERVE_STATIC: z.string().optional().default('false'),
    EMAIL_HOST: z.string().default('smtp.gmail.com'),
    EMAIL_PORT: z.coerce.number().default(587),
    EMAIL_USE_TLS: envBoolSchema(true),
    EMAIL_HOST_USER: z.string().optional().default(''),
    EMAIL_HOST_PASSWORD: z.string().optional().default(''),
    DEFAULT_FROM_EMAIL: z.string().default('noreply@insightloop.io'),
    ADMIN_EMAIL: z.string().default('admin@insightloop.io'),
    FRONTEND_ORIGIN: z.string().optional().default(''),
    METRICS_TOKEN: z.string().optional().default(''),
  });
}

const WHATSAPP_PLACEHOLDER_VALUES = new Set([
  '',
  'REPLACE_WITH_PHONE_NUMBER_ID',
  'REPLACE_WITH_ACCESS_TOKEN',
  'REPLACE_WITH_BUSINESS_ACCOUNT_ID',
]);

export function validateEnv(raw: NodeJS.ProcessEnv = process.env) {
  const isProd = raw.NODE_ENV === 'production';
  const isTest = raw.NODE_ENV === 'test' || Boolean(raw.VITEST);
  const rawBackend = typeof raw.DB_BACKEND === 'string' ? raw.DB_BACKEND.trim() : '';

  let effectiveBackend: 'mongo' | 'dual_shadow' | 'postgres' = 'postgres';
  if (rawBackend === 'mongo' || rawBackend === 'dual_shadow' || rawBackend === 'postgres') {
    effectiveBackend = rawBackend;
  } else if (isTest && !(raw.DATABASE_URL || '').trim()) {
    // Preserve Vitest MongoMemoryReplSet unit suite compatibility when DATABASE_URL is absent
    effectiveBackend = 'mongo';
  } else if ((raw.MONGODB_URI || '').trim() && !(raw.DATABASE_URL || '').trim()) {
    effectiveBackend = 'mongo';
  }

  const mappedRaw: Record<string, unknown> = {
    ...raw,
    DB_BACKEND: effectiveBackend,
  };

  // WhatsApp provider and enabled status configuration
  const phoneId = (raw.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const token = (raw.WHATSAPP_ACCESS_TOKEN || '').trim();
  const metaAppId = (raw.META_APP_ID || '').trim();
  const metaAppSecret = (raw.META_APP_SECRET || '').trim();
  const metaEncKey = (raw.META_TOKEN_ENCRYPTION_KEY || '').trim();
  const isPlatformConfigured = Boolean(metaAppId && metaAppSecret && metaEncKey.length >= 16);
  const isMetaConfigured =
    (!WHATSAPP_PLACEHOLDER_VALUES.has(phoneId) && !WHATSAPP_PLACEHOLDER_VALUES.has(token)) ||
    isPlatformConfigured;

  if (raw.WHATSAPP_ENABLED === undefined || raw.WHATSAPP_ENABLED === '' || raw.WHATSAPP_ENABLED === 'undefined') {
    mappedRaw.WHATSAPP_ENABLED = isMetaConfigured;
  }
  if (!raw.WHATSAPP_PROVIDER || (typeof raw.WHATSAPP_PROVIDER === 'string' && (raw.WHATSAPP_PROVIDER.trim() === '' || raw.WHATSAPP_PROVIDER === 'undefined'))) {
    mappedRaw.WHATSAPP_PROVIDER = isMetaConfigured ? 'meta' : 'openwa';
  }

  const schema = getEnvSchema(isProd, effectiveBackend);
  const parsed = schema.parse(mappedRaw);

  if (isProd) {
    if (KNOWN_INSECURE_SECRETS.has(parsed.JWT_SECRET)) {
      throw new Error(
        `CRITICAL SECURITY VIOLATION: Refusing to boot in production with default/insecure JWT_SECRET.`
      );
    }
    if (parsed.MONGODB_DB_NAME?.endsWith('_test')) {
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Production database name cannot end with '_test'. Got: ${parsed.MONGODB_DB_NAME}`
      );
    }
    if (parsed.DATABASE_URL) {
      let pgDbName: string;
      try {
        pgDbName = new URL(parsed.DATABASE_URL).pathname.replace(/^\/+/, '');
      } catch {
        // SILENT-FALLBACK-REASON: Fallback string split handles non-standard connection URI formats cleanly
        pgDbName = parsed.DATABASE_URL.split('/').pop()?.split('?')[0] ?? '';
      }
      if (pgDbName.endsWith('_test')) {
        throw new Error(
          `CRITICAL SAFETY VIOLATION: Production database name cannot end with '_test'. Got: ${pgDbName}`
        );
      }
    }
    if (!parsed.CORS_ORIGIN) {
      throw new Error('CRITICAL CONFIGURATION ERROR: CORS_ORIGIN is required in production.');
    }
    if (parsed.AUTH_ALLOW_GOOGLE_LOGIN && !parsed.GOOGLE_CLIENT_ID) {
      throw new Error('CRITICAL CONFIGURATION ERROR: GOOGLE_CLIENT_ID is required in production when AUTH_ALLOW_GOOGLE_LOGIN=true.');
    }
    if (!parsed.METRICS_TOKEN) {
      throw new Error('CRITICAL CONFIGURATION ERROR: METRICS_TOKEN is required in production.');
    }
  }

  // Runtime safety guards enforcing Non-Negotiable Rule 3 in test mode
  if (isTest) {
    if ((effectiveBackend === 'mongo' || effectiveBackend === 'dual_shadow') && parsed.MONGODB_DB_NAME && !parsed.MONGODB_DB_NAME.endsWith('_test')) {
      /* v8 ignore start */
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Test database name must end with '_test'. Got: ${parsed.MONGODB_DB_NAME}`
      );
      /* v8 ignore stop */
    }
    if (
      (effectiveBackend === 'mongo' || effectiveBackend === 'dual_shadow') &&
      parsed.MONGODB_URI &&
      !parsed.MONGODB_URI.includes('localhost') &&
      !parsed.MONGODB_URI.includes('127.0.0.1') &&
      !parsed.MONGODB_URI.includes('host.docker.internal')
    ) {
      /* v8 ignore start */
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Test database host must be local. Got: ${parsed.MONGODB_URI}`
      );
      /* v8 ignore stop */
    }
    if (parsed.DATABASE_URL) {
      const pgUrl = parsed.DATABASE_URL;
      if (!pgUrl.endsWith('_test') && !pgUrl.includes('_test?')) {
        /* v8 ignore start */
        throw new Error(
          `CRITICAL SAFETY VIOLATION: Test PostgreSQL database name must end with '_test'. Got: ${pgUrl}`
        );
        /* v8 ignore stop */
      }
      if (!pgUrl.includes('localhost') && !pgUrl.includes('127.0.0.1') && !pgUrl.includes('host.docker.internal')) {
        /* v8 ignore start */
        throw new Error(
          `CRITICAL SAFETY VIOLATION: Test PostgreSQL host must be local. Got: ${pgUrl}`
        );
        /* v8 ignore stop */
      }
    }
  }

  return parsed;
}

let cachedProdEnv: ReturnType<typeof validateEnv> | null = null;
if (process.env.NODE_ENV === 'production' && !process.env.VITEST) {
  cachedProdEnv = validateEnv(process.env);
}

export const env = new Proxy({} as ReturnType<typeof validateEnv>, {
  get(_target, prop: string | symbol) {
    const target = cachedProdEnv ?? validateEnv(process.env);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- proxy dynamic property access
    return Reflect.get(target, prop);
  },
  set(_target, prop: string | symbol, value: unknown) {
    if (typeof prop === 'string') {
      if (value === undefined || value === null) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- dynamic env property deletion
        delete process.env[prop];
      } else {
        process.env[prop] = typeof value === 'string' ? value : String(value);
      }
    }
    if (cachedProdEnv && typeof prop === 'string') {
      Reflect.set(cachedProdEnv, prop, value);
    }
    return true;
  },
  deleteProperty(_target, prop: string | symbol) {
    if (typeof prop === 'string') {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- dynamic env property deletion
      delete process.env[prop];
    }
    if (cachedProdEnv && typeof prop === 'string') {
      Reflect.deleteProperty(cachedProdEnv, prop);
    }
    return true;
  },
  has(_target, prop: string | symbol) {
    const target = cachedProdEnv ?? validateEnv(process.env);
    return Reflect.has(target, prop);
  },
  ownKeys(_target) {
    const target = cachedProdEnv ?? validateEnv(process.env);
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(_target, prop) {
    const target = cachedProdEnv ?? validateEnv(process.env);
    const descriptor = Object.getOwnPropertyDescriptor(target, prop);
    if (descriptor) {
      return { ...descriptor, writable: true, configurable: true };
    }
    return {
      configurable: true,
      enumerable: true,
      writable: true,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- descriptor dynamic property value assignment
      value: Reflect.get(target, prop),
    };
  },
});

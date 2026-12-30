import os from 'node:os';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { app } from '../src/app.js';
import { env, validateEnv } from '../src/config/env.js';
import { assertPostgresStartupInvariants, assertRuntimeStartupInvariants, StartupInvariantError } from '../src/config/startupInvariants.js';
import { closeMongo } from '../src/db/mongo.js';
import { closePostgres, connectPostgres, withSystemBypassRls } from '../src/db/postgres.js';
import { withOptionalTransaction } from '../src/db/transaction.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { AiService } from '../src/modules/ai/ai.service.js';
import { BillsService } from '../src/modules/bills/bills.service.js';
import { HealthService } from '../src/modules/health/health.service.js';
import { StorageService, PgStorageDriver, S3StorageDriver } from '../src/modules/storage/storage.service.js';
import { generateTokens } from '../src/utils/jwt.js';
import { WhatsAppFoundationService } from '../src/modules/whatsapp/whatsapp.service.js';

const PG_TEST_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

async function cleanPg(): Promise<void> {
  const adminCandidates = [
    process.env.TEST_PG_ADMIN_URL,
    `postgresql://${os.userInfo().username}@127.0.0.1:5432/insightloop_test`,
    'postgresql://postgres:postgres@127.0.0.1:5432/insightloop_test',
  ].filter(Boolean) as string[];
  for (const url of adminCandidates) {
    const adminSql = postgres(url, { max: 1 });
    try {
      await adminSql.unsafe('TRUNCATE TABLE audit_logs CASCADE');
      break;
    } catch {
      // try next admin candidate
    } finally {
      await adminSql.end({ timeout: 2 });
    }
  }
  await withSystemBypassRls(async (tx) => {
    await tx.execute(sql`DELETE FROM approval_rules`);
    await tx.execute(sql`DELETE FROM login_history`);
    await tx.execute(sql`DELETE FROM password_reset_tokens`);
    await tx.execute(sql`DELETE FROM user_sessions`);
    await tx.execute(sql`DELETE FROM user_roles`);
    await tx.execute(sql`DELETE FROM roles`);
    await tx.execute(sql`DELETE FROM system_settings`);
    await tx.execute(sql`DELETE FROM whatsapp_assistant_logs`);
    await tx.execute(sql`DELETE FROM whatsapp_outbox_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_admin_users`);
    await tx.execute(sql`DELETE FROM whatsapp_automation_rules`);
    await tx.execute(sql`DELETE FROM whatsapp_templates`);
    await tx.execute(sql`DELETE FROM whatsapp_processing_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_webhook_events`);
    await tx.execute(sql`DELETE FROM whatsapp_messages`);
    await tx.execute(sql`DELETE FROM whatsapp_conversations`);
    await tx.execute(sql`DELETE FROM whatsapp_contacts`);
    await tx.execute(sql`DELETE FROM whatsapp_connections`);
    await tx.execute(sql`DELETE FROM storage_objects`);
    await tx.execute(sql`DELETE FROM migration_id_mappings`);
    await tx.execute(sql`DELETE FROM contact_messages`);
    await tx.execute(sql`DELETE FROM pay_records`);
    await tx.execute(sql`DELETE FROM stock_movements`);
    await tx.execute(sql`DELETE FROM material_assignments`);
    await tx.execute(sql`DELETE FROM bill_shipments`);
    await tx.execute(sql`DELETE FROM bill_costs`);
    await tx.execute(sql`DELETE FROM bill_payments`);
    await tx.execute(sql`DELETE FROM bill_line_items`);
    await tx.execute(sql`DELETE FROM bills`);
    await tx.execute(sql`DELETE FROM inventory_items`);
    await tx.execute(sql`DELETE FROM warehouses`);
    await tx.execute(sql`DELETE FROM workers`);
    await tx.execute(sql`DELETE FROM company_sequences`);
    await tx.execute(sql`DELETE FROM company_memberships`);
    await tx.execute(sql`DELETE FROM users`);
    await tx.execute(sql`DELETE FROM companies`);
  });
}

describe('Phase 1 Launch Readiness: PostgreSQL as Primary & Only Runtime Database', () => {
  const prevEnv = {
    DATABASE_URL: env.DATABASE_URL,
    DB_BACKEND: env.DB_BACKEND,
    PG_MODULES: env.PG_MODULES,
    STORAGE_DRIVER: env.STORAGE_DRIVER,
    MONGODB_URI: env.MONGODB_URI,
    MONGODB_DB_NAME: env.MONGODB_DB_NAME,
    METRICS_TOKEN: env.METRICS_TOKEN,
  };

  beforeAll(async () => {
    await closeMongo(true);
    env.DATABASE_URL = PG_TEST_URL;
    env.DB_BACKEND = 'postgres';
    env.STORAGE_DRIVER = 'postgres';
    env.MONGODB_URI = '';
    env.MONGODB_DB_NAME = '';
    StorageService.resetDriver();
    await connectPostgres();
  });

  afterAll(async () => {
    await cleanPg();
    await closePostgres();
    env.DATABASE_URL = prevEnv.DATABASE_URL;
    env.DB_BACKEND = prevEnv.DB_BACKEND;
    env.PG_MODULES = prevEnv.PG_MODULES;
    env.STORAGE_DRIVER = prevEnv.STORAGE_DRIVER;
    env.MONGODB_URI = prevEnv.MONGODB_URI;
    env.MONGODB_DB_NAME = prevEnv.MONGODB_DB_NAME;
    env.METRICS_TOKEN = prevEnv.METRICS_TOKEN;
    StorageService.resetDriver();
  });

  beforeEach(async () => {
    await cleanPg();
  });

  it('defaults production env to postgres & PG storage without requiring MONGODB_URI', () => {
    const parsed = validateEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@ep-cool-pooler.neon.tech/insightloop_prod?sslmode=require',
      JWT_SECRET: 'super-secure-production-random-secret-key-99',
      CORS_ORIGIN: 'https://app.insightloop.vercel.app',
      GOOGLE_CLIENT_ID: 'prod-client.apps.googleusercontent.com',
      METRICS_TOKEN: 'prod-metrics-secret-32-characters-minimum',
    });

    expect(parsed.DB_BACKEND).toBe('postgres');
    expect(parsed.STORAGE_DRIVER).toBe('postgres');
    expect(parsed.MONGODB_URI).toBe('');

    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DB_BACKEND: 'postgres',
        JWT_SECRET: 'super-secure-production-random-secret-key-99',
        CORS_ORIGIN: 'https://app.insightloop.vercel.app',
        GOOGLE_CLIENT_ID: 'prod-client.apps.googleusercontent.com',
        METRICS_TOKEN: 'prod-metrics-secret-32-characters-minimum',
      })
    ).toThrow(/DATABASE_URL is required in production/);

    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@ep-cool.neon.tech/insightloop_test?sslmode=require',
        JWT_SECRET: 'super-secure-production-random-secret-key-99',
        CORS_ORIGIN: 'https://app.insightloop.vercel.app',
        GOOGLE_CLIENT_ID: 'prod-client.apps.googleusercontent.com',
        METRICS_TOKEN: 'prod-metrics-secret-32-characters-minimum',
      })
    ).toThrow(/cannot end with '_test'/);
  });

  it('validates PostgreSQL startup invariants cleanly and skips MongoDB in postgres mode', async () => {
    await expect(assertPostgresStartupInvariants()).resolves.toBeUndefined();
    await expect(assertRuntimeStartupInvariants(null)).resolves.toBeUndefined();

    const savedUrl = env.DATABASE_URL;
    try {
      env.DATABASE_URL = '';
      await expect(assertPostgresStartupInvariants()).rejects.toThrow(StartupInvariantError);
    } finally {
      env.DATABASE_URL = savedUrl;
    }
  });

  it('reports healthy PG-only readiness and disabled MongoDB cleanly in health & metrics', async () => {
    const ready = await HealthService.getReadiness();
    expect(ready.ready).toBe(true);
    expect(ready.status).toBe('ready');
    expect(ready.checks.postgresql).toBe('up');
    expect(ready.checks.mongodb).toBe('disabled');

    const detailed = await HealthService.getDetailedHealth();
    expect(detailed.status).toBe('healthy');
    expect(detailed.checks.mongodb.status).toBe('disabled');

    const prom = await HealthService.getPrometheusMetrics();
    expect(prom).toContain('postgres_up 1');
    expect(prom).toContain('mongodb_up -1');
  });

  it('stores, serves over HTTP /media/*, exists, and deletes binary assets in PostgreSQL without MongoDB', async () => {
    expect(StorageService.getDriver()).toBeInstanceOf(PgStorageDriver);

    const signup = await AuthService.bootstrap({
      owner_name: 'PG Storage Owner',
      owner_email: 'pgstorage@insightloop.io',
      password: 'Password123!',
      company_name: 'PG Binary Co',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });

    const key = `profile/${signup.user.company_id}/logo_${Date.now()}.png`;
    const payload = Buffer.from('FAKE_PNG_BYTES_FOR_PG_STORAGE_VERIFY', 'utf8');

    const savedUrl = await StorageService.save(key, payload, 'image/png');
    expect(savedUrl).toBe(`/media/${key}`);
    expect(await StorageService.exists(key)).toBe(true);

    const httpRes = await request(app).get(savedUrl);
    expect(httpRes.status).toBe(200);
    expect(httpRes.headers['content-type']).toContain('image/png');
    expect(Buffer.from(httpRes.body).toString('utf8')).toBe('FAKE_PNG_BYTES_FOR_PG_STORAGE_VERIFY');

    // Unconfigured S3StorageDriver also falls back to PostgreSQL cleanly (zero GridFS calls)
    const oldBucket = env.S3_BUCKET_NAME;
    env.S3_BUCKET_NAME = '';
    try {
      const s3Fallback = new S3StorageDriver();
      const s3Key = `profile/${signup.user.company_id}/stamp_${Date.now()}.png`;
      await s3Fallback.save(s3Key, Buffer.from('PG_S3_FALLBACK', 'utf8'), 'image/png');
      expect((await s3Fallback.read(s3Key))?.toString('utf8')).toBe('PG_S3_FALLBACK');
      expect(await s3Fallback.delete(s3Key)).toBe(true);
    } finally {
      env.S3_BUCKET_NAME = oldBucket;
    }

    expect(await StorageService.delete(key)).toBe(true);
    expect(await StorageService.exists(key)).toBe(false);
  });

  it('executes transactional workflows atomically in PostgreSQL with zero MongoDB connection', async () => {
    const { PgAuthRepository } = await import('../src/db/pg/tenants.pg.js');
    const compId = crypto.randomUUID();
    const compOid = await PgAuthRepository.createCompany({
      company_id: compId,
      name: 'PG Only Factory',
      email: 'pgonly@insightloop.io',
    });
    const scope = { companyId: compOid.toString() };

    const txRes = await withOptionalTransaction(async () => {
      const bill = await BillsService.createBill(scope, 'kacha', {
        buyer_name: 'Vikram Textiles',
        buyer_phone: '9876543210',
        products: [{ name: 'Steel Frame', quantity: 5, rate: 250, unit: 'pcs' }],
      });
      return bill;
    });

    expect(txRes.usedTransaction).toBe(true);
    expect(txRes.result.grand_total).toBe(1250);

    const bills = await BillsService.listBills(scope, 'kacha');
    expect(bills).toHaveLength(1);
    expect(bills[0].invoice_number).toBe(txRes.result.invoice_number);
  });

  it('enforces owner/admin role on workspace settings, honors ai_assistant_enabled toggle, and reports WhatsApp in_development status', async () => {
    const { PgAuthRepository } = await import('../src/db/pg/tenants.pg.js');
    const compId = crypto.randomUUID();
    const compOid = await PgAuthRepository.createCompany({
      company_id: compId,
      name: 'Settings Factory',
      email: 'settingsowner@insightloop.io',
    });
    const ownerOid = await PgAuthRepository.createUser({
      name: 'Settings Owner',
      email: 'settingsowner@insightloop.io',
      company: compOid,
      company_id: compOid.toString(),
      role: 'owner',
    });
    const ownerToken = generateTokens(
      { _id: ownerOid, email: 'settingsowner@insightloop.io', name: 'Settings Owner', role: 'owner' },
      compOid.toString()
    ).access;

    const memberOid = await PgAuthRepository.createUser({
      name: 'Worker Member',
      email: 'settingsmember@insightloop.io',
      company: compOid,
      company_id: compOid.toString(),
      role: 'worker',
    });
    const memberToken = generateTokens(
      { _id: memberOid, email: 'settingsmember@insightloop.io', name: 'Worker Member', role: 'worker' },
      compOid.toString()
    ).access;

    // Non-admin member cannot mutate workspace settings (403)
    const memberPutRes = await request(app)
      .put('/api/v1/profile/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ ai_assistant_enabled: false });
    expect(memberPutRes.status).toBe(403);

    // Owner disables AI Analytics Assistant via settings endpoint
    const ownerPutRes = await request(app)
      .put('/api/v1/profile/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ai_assistant_enabled: false });
    expect(ownerPutRes.status).toBe(200);
    expect(ownerPutRes.body.workspace_settings.ai_assistant_enabled).toBe(false);

    const scope = { companyId: compOid.toString() };
    const aiDisabledRes = await AiService.processAiCommand(scope, 'settingsowner@insightloop.io', 'Show revenue trends');
    expect(aiDisabledRes.action).toBe('error');
    expect(String(aiDisabledRes.content)).toMatch(/AI Analytics Assistant is disabled/i);

    // WhatsApp status explicitly reports in_development when WHATSAPP_ENABLED is false
    const oldWaEnabled = env.WHATSAPP_ENABLED;
    env.WHATSAPP_ENABLED = false;
    try {
      const waStatus = await WhatsAppFoundationService.getConnectionStatus(scope);
      expect(waStatus.feature_status).toBe('in_development');
      expect(waStatus.connected).toBe(false);
    } finally {
      env.WHATSAPP_ENABLED = oldWaEnabled;
    }
  });
});

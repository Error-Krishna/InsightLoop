import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getDb, getCollection } from '../src/db/mongo.js';
import {
  closePostgres,
  connectPostgres,
  withSystemBypassRls,
  withTenantPgSession,
} from '../src/db/postgres.js';
import { bills } from '../src/db/schema/index.js';
import { buildIdMatchFilter, idToString, isPgErrorCode, toIdLike } from '../src/db/pg/compat.js';
import { PgBillsRepository } from '../src/db/pg/bills.pg.js';
import { PgDashboardRepository } from '../src/db/pg/dashboardAndAi.pg.js';
import { PgEntityResolverRepository } from '../src/db/pg/notebookAndWhatsapp.pg.js';
import { PgInventoryRepository } from '../src/db/pg/inventory.pg.js';
import { PgAuthRepository, PgProfileRepository } from '../src/db/pg/tenants.pg.js';
import { PgWorkersRepository } from '../src/db/pg/workers.pg.js';
import { runMongoToPgBackfill, reconcileMongoVsPostgres } from '../src/db/migration/etl.js';
import { resolveCompanyPgUuid } from '../src/db/migration/idMap.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { ContactRepository } from '../src/modules/contact/contact.repository.js';
import { HealthRepository } from '../src/modules/health/health.repository.js';
import { HealthService } from '../src/modules/health/health.service.js';
import { resetAuthRateLimits, resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { hashPasswordAsync } from '../src/utils/crypto.js';
import { generateTokens } from '../src/utils/jwt.js';
import { createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';

const PG_TEST_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

function signMetaPayload(rawBody: string, secret: string): string {
  const hex = crypto.createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return `sha256=${hex}`;
}

function buildWebhookPayload(params: {
  phoneNumberId: string;
  wabaId?: string;
  messages?: Record<string, unknown>[];
  statuses?: Record<string, unknown>[];
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: params.wabaId ?? 'waba-pg-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                phone_number_id: params.phoneNumberId,
                display_phone_number: '911122334455',
              },
              contacts: [{ profile: { name: 'Riya Textiles' }, wa_id: '919876543210' }],
              ...(params.messages ? { messages: params.messages } : {}),
              ...(params.statuses ? { statuses: params.statuses } : {}),
            },
          },
        ],
      },
    ],
  };
}

async function cleanPgDatabase(): Promise<void> {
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
    await tx.execute(sql`DELETE FROM migration_id_mappings`);
    await tx.execute(sql`DELETE FROM media_assets`);
    await tx.execute(sql`DELETE FROM dead_letter_jobs`);
    await tx.execute(sql`DELETE FROM contact_messages`);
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
    await tx.execute(sql`DELETE FROM business_notes`);
    await tx.execute(sql`DELETE FROM business_action_logs`);
    await tx.execute(sql`DELETE FROM business_action_executions`);
    await tx.execute(sql`DELETE FROM business_action_proposals`);
    await tx.execute(sql`DELETE FROM financial_journal_lines`);
    await tx.execute(sql`DELETE FROM financial_journal_entries`);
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

describe('Phase 4 Complete Module Parity on PostgreSQL 17 & Full 22-Collection ETL', () => {
  const originalFetch = globalThis.fetch;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevEnvDbUrl = env.DATABASE_URL;
  const prevBackend = env.DB_BACKEND;
  const prevModules = env.PG_MODULES;
  const prevGoogleClient = env.GOOGLE_CLIENT_ID;
  const prevGoogleUrl = env.GOOGLE_TOKENINFO_URL;
  const prevMetaSecret = process.env.META_APP_SECRET;
  const prevMetaVerify = process.env.META_WEBHOOK_VERIFY_TOKEN;
  const prevMetaKey = process.env.META_TOKEN_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.DATABASE_URL = PG_TEST_URL;
    env.DATABASE_URL = PG_TEST_URL;
    await setupTestDb();
    await connectPostgres();
  });

  beforeEach(async () => {
    resetAuthRateLimits();
    resetGenericRateLimits();
    await cleanPgDatabase();
    const db = getDb();
    const cols = await db.listCollections().toArray();
    for (const col of cols) {
      await db.collection(col.name).deleteMany({});
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setLlmExecutorForTests(null);
    env.DB_BACKEND = prevBackend;
    env.PG_MODULES = prevModules;
    env.GOOGLE_CLIENT_ID = prevGoogleClient;
    env.GOOGLE_TOKENINFO_URL = prevGoogleUrl;
    delete process.env.AUTH_ALLOW_GOOGLE_LOGIN;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevMetaSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = prevMetaSecret;
    if (prevMetaVerify === undefined) delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    else process.env.META_WEBHOOK_VERIFY_TOKEN = prevMetaVerify;
    if (prevMetaKey === undefined) delete process.env.META_TOKEN_ENCRYPTION_KEY;
    else process.env.META_TOKEN_ENCRYPTION_KEY = prevMetaKey;
    await cleanPgDatabase();
    await closePostgres();
    env.DATABASE_URL = prevEnvDbUrl;
    await teardownTestDb();
  });

  it('covers PG auth (disabled public signup, bootstrap, duplicate staff email 23505, refresh rotation, private Google OAuth), profile settings, contact & health probes (up/down/disabled)', async () => {
    env.DB_BACKEND = 'postgres';
    env.GOOGLE_CLIENT_ID = 'test-pg-google-client';
    env.GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

    const blockedSignup = await request(app).post('/api/v1/auth/signup').send({
      name: 'Public',
      email: 'pub@pgerp.in',
      password: 'Password@123',
      company_name: 'Public Corp',
    });
    expect(blockedSignup.status).toBe(403);

    const bootstrapRes = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Meera PG',
      owner_email: 'Meera@PgErp.in',
      owner_username: 'meera_pg',
      password: 'Password@123',
      company_name: 'Meera Looms',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    expect(bootstrapRes.status).toBe(201);
    const { tokens, user } = bootstrapRes.body;

    const rolesRes = await request(app)
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${tokens.access}`);
    expect(rolesRes.status).toBe(200);
    const adminRoleId = (rolesRes.body as Array<{ id: string; slug: string }>).find((r) => r.slug === 'admin')!.id;

    // Duplicate email when creating staff triggers PostgreSQL 23505 -> 400
    const dupRes = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tokens.access}`)
      .send({
        name: 'Meera Clone',
        email: 'meera@pgerp.in',
        username: 'meera_clone',
        initial_password: 'Password@123',
        role_ids: [adminRoleId],
        must_change_password: false,
      });
    expect(dupRes.status).toBe(409);
    expect(String(dupRes.body.detail || dupRes.body.error || '')).toMatch(/already|in use/i);

    // Invalid password -> 401
    const badLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'meera@pgerp.in',
      password: 'WrongPassword@1',
    });
    expect(badLogin.status).toBe(401);

    // Refresh token rotation on PG
    const refreshRes = await request(app).post('/api/v1/auth/refresh').send({ refresh: tokens.refresh });
    expect(refreshRes.status).toBe(200);
    expect(typeof refreshRes.body.access).toBe('string');
    expect(typeof refreshRes.body.refresh).toBe('string');

    // Google login when enabled: rejects unprovisioned user, authenticates pre-provisioned staff user
    process.env.AUTH_ALLOW_GOOGLE_LOGIN = 'true';
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          aud: 'test-pg-google-client',
          email: 'google.pg@example.com',
          email_verified: true,
          name: 'Google PG User',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as typeof fetch;

    const gDeny = await request(app).post('/api/v1/auth/google').send({ credential: 'tok-pg-0' });
    expect(gDeny.status).toBe(403);

    const gProvision = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tokens.access}`)
      .send({
        name: 'Google PG User',
        email: 'google.pg@example.com',
        username: 'google_pg_user',
        initial_password: 'Password@123',
        role_ids: [adminRoleId],
        must_change_password: false,
      });
    expect(gProvision.status).toBe(201);

    const g1 = await request(app).post('/api/v1/auth/google').send({ credential: 'tok-pg-1' });
    expect(g1.status).toBe(200);
    expect(g1.body.user.email).toBe('google.pg@example.com');

    const g2 = await request(app).post('/api/v1/auth/google').send({ credential: 'tok-pg-2' });
    expect(g2.status).toBe(200);
    expect(g2.body.user.company_id).toBe(g1.body.user.company_id);
    delete process.env.AUTH_ALLOW_GOOGLE_LOGIN;

    // Profile & settings on PG
    const getProf = await request(app).get('/api/v1/profile').set('Authorization', `Bearer ${tokens.access}`);
    expect(getProf.status).toBe(200);
    expect(getProf.body.company.name).toBe('Meera Looms');

    const putSettings = await request(app)
      .put('/api/v1/profile/settings')
      .set('Authorization', `Bearer ${tokens.access}`)
      .send({
        comments: false,
        weekly_summary: true,
        updates: true,
        ai_assistant_enabled: true,
      });
    expect(putSettings.status).toBe(200);
    expect(putSettings.body.notifications.weekly_summary).toBe(true);

    const getSettings = await request(app).get('/api/v1/profile/settings').set('Authorization', `Bearer ${tokens.access}`);
    expect(getSettings.status).toBe(200);

    // Exercise optional profile & company update fields + tenant lookup/cleanup branches
    const fullProfUpdate = await request(app)
      .put('/api/v1/profile')
      .set('Authorization', `Bearer ${tokens.access}`)
      .send({
        name: 'Meera Updated',
        phone: '9876500001',
        location: 'Mumbai',
        company_name: 'Meera Looms Pvt Ltd',
        company_email: 'factory@meera.in',
        company_phone: '022-40001122',
        address: 'Plot 14 MIDC',
        gst_number: '27AAAAM1111A1Z5',
        bank_name: 'HDFC Bank',
        ifsc_code: 'HDFC0000123',
        bank_account_number: '501000123456',
        branch_name: 'Andheri East',
      });
    expect(fullProfUpdate.status).toBe(200);
    await PgProfileRepository.updateCompany(
      { companyId: user.company_id },
      { business_type: 'Textiles', logo_url: '/media/l.png', stamp_url: '/media/s.png', signature_url: '/media/sig.png' }
    );
    expect(await PgAuthRepository.findCompany({})).toBeNull();
    const tmpCompId = await PgAuthRepository.createCompany({
      company_id: crypto.randomUUID(),
      name: 'Temp Delete Co',
      email: 'tmp@del.in',
    });
    expect(await PgAuthRepository.findCompany({ company_id: tmpCompId.toString() })).toBeTruthy();
    await PgAuthRepository.deleteCompanyById(tmpCompId);

    // Contact message on PG
    const contactRes = await request(app).post('/api/v1/contact').send({
      name: 'Enterprise Inquiry',
      email: 'lead@mills.in',
      message: 'Need 20 seats on PostgreSQL ERP',
    });
    expect(contactRes.status).toBe(200);
    const msgs = await ContactRepository.findRecentMessages(5);
    expect(msgs.some((m) => m.email === 'lead@mills.in')).toBe(true);

    // Health checks (up -> down -> disabled)
    const readyPg = await request(app).get('/api/v1/health/ready');
    expect(readyPg.status).toBe(200);
    expect(readyPg.body.checks.postgresql).toBe('up');

    const detailedPg = await HealthService.getDetailedHealth();
    expect(detailedPg.status).toBe('healthy');
    expect(detailedPg.checks.postgresql.status).toBe('up');

    const metricsText = await HealthService.getPrometheusMetrics();
    expect(metricsText).toContain('postgres_up 1');

    // Simulate PG query failure & disabled branches cleanly
    const downSpy = vi.spyOn(HealthRepository, 'checkPostgres').mockResolvedValueOnce({
      configured: true,
      status: 'down',
      latency_ms: -1,
    });
    const degradedDetailed = await HealthService.getDetailedHealth();
    expect(degradedDetailed.status).toBe('degraded');
    expect(degradedDetailed.ready).toBe(false);
    downSpy.mockRestore();

    const savedProcessUrl = process.env.DATABASE_URL;
    try {
      await closePostgres();
      process.env.DATABASE_URL = 'postgresql://insightloop_app:pw@127.0.0.1:59999/insightloop_test';
      const econnRefusedCheck = await HealthRepository.checkPostgres();
      expect(econnRefusedCheck.configured).toBe(true);
      expect(econnRefusedCheck.status).toBe('down');
      const downMetrics = await HealthService.getPrometheusMetrics();
      expect(downMetrics).toContain('postgres_up 0');

      await closePostgres();
      delete process.env.DATABASE_URL;
      const disabledCheck = await HealthRepository.checkPostgres();
      expect(disabledCheck.status).toBe('disabled');
      const disabledMetrics = await HealthService.getPrometheusMetrics();
      expect(disabledMetrics).toContain('postgres_up -1');
    } finally {
      await closePostgres();
      if (savedProcessUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedProcessUrl;
      await connectPostgres();
    }

    // Compat helpers edge branches
    const wrapped = toIdLike(user.id);
    expect(wrapped.equals(user.id)).toBe(true);
    expect(wrapped.equals(null)).toBe(false);
    expect(idToString(null)).toBe('');
    expect(isPgErrorCode({ cause: { code: '23505' } }, '23505')).toBe(true);
    expect(buildIdMatchFilter(bills.id, bills.legacyMongoId, user.id)).toBeTruthy();
  });

  it('covers PG inventory, bills (kacha/convert/update/misc/reopen/delete), workers (issues/cancel/payments/mark-paid/delete), dashboard & AI SQL', async () => {
    env.DB_BACKEND = 'postgres';

    const s = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Ops PG',
      owner_email: 'ops@pgerp.in',
      password: 'Password@123',
      company_name: 'PG Loom Works',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    expect(s.status).toBe(201);
    const token = s.body.tokens.access as string;
    const companyId = s.body.user.company_id as string;
    const scope = { companyId };

    // Warehouses CRUD
    const w1 = await request(app)
      .post('/api/v1/inventory/warehouses')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Main Depot', location: 'Bhiwandi', capacity: 5000 });
    expect(w1.status).toBe(201);
    const w2 = await request(app)
      .post('/api/v1/inventory/warehouses')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Temp Shed', location: 'Thane' });
    expect(w2.status).toBe(201);

    const wUpd = await request(app)
      .put(`/api/v1/inventory/warehouses/${w1.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ location: 'Bhiwandi Phase 2' });
    expect(wUpd.status).toBe(200);
    expect(wUpd.body.location).toBe('Bhiwandi Phase 2');

    const wDel = await request(app)
      .delete(`/api/v1/inventory/warehouses/${w2.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(wDel.status).toBe(204);

    // Raw items CRUD + pagination + movements
    const raw1 = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Linen Thread', unit: 'kg', quantity: 100, cost_price: 200, warehouse_id: w1.body.id });
    expect(raw1.status).toBe(201);
    const raw2 = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Temp Yarn', unit: 'kg', quantity: 10, cost_price: 50 });
    expect(raw2.status).toBe(201);

    const rawUpd = await request(app)
      .put(`/api/v1/inventory/raw/${raw1.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: 120 });
    expect(rawUpd.status).toBe(200);
    expect(rawUpd.body.quantity).toBe(120);

    const rawList = await request(app)
      .get('/api/v1/inventory/raw?page=1&limit=10')
      .set('Authorization', `Bearer ${token}`);
    expect(rawList.status).toBe(200);
    expect(rawList.body.length).toBeGreaterThanOrEqual(2);

    const delRaw = await request(app)
      .delete(`/api/v1/inventory/raw/${raw2.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delRaw.status).toBe(204);

    // Warehouse summary routes
    const whSum1 = await request(app).get('/api/v1/inventory/meta/warehouse-summary').set('Authorization', `Bearer ${token}`);
    const whSum2 = await request(app).get('/api/v1/inventory/warehouse-summary').set('Authorization', `Bearer ${token}`);
    expect(whSum1.status).toBe(200);
    expect(whSum2.status).toBe(200);

    // Kacha bill -> update -> misc cost -> convert to pakka
    const draftBill = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Delete Me Draft' },
        products: [{ name: 'Draft Cloth', quantity: 2, rate: 100 }],
      });
    expect(draftBill.status).toBe(201);
    const delDraft = await request(app)
      .delete(`/api/v1/bills/${draftBill.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delDraft.status).toBe(204);

    const kachaRes = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Bombay Dyeing', phone: '9820012345' },
        products: [{ name: 'Linen Suit', quantity: 10, rate: 1000, unit: 'pcs' }],
        discount: 200,
      });
    expect(kachaRes.status).toBe(201);
    const billId = kachaRes.body.id as string;

    const listKacha = await request(app)
      .get('/api/v1/bills?type=kacha&page=1&limit=5')
      .set('Authorization', `Bearer ${token}`);
    expect(listKacha.status).toBe(200);

    const updBill = await request(app)
      .put(`/api/v1/bills/${billId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Bombay Dyeing Pvt Ltd', phone: '9820012345' },
        products: [{ name: 'Linen Suit', quantity: 10, rate: 1000, unit: 'pcs' }],
        discount: 0,
      });
    expect(updBill.status).toBe(200);
    expect(updBill.body.grand_total).toBe(10000);

    const miscRes = await request(app)
      .post(`/api/v1/bills/${billId}/misc-cost`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 250, notes: 'Box labels' });
    expect(miscRes.status).toBe(201);

    const convRes = await request(app)
      .post(`/api/v1/bills/${billId}/convert`)
      .set('Authorization', `Bearer ${token}`)
      .send({ gst_number: '27AAAAA0000A1Z5', gst_percentage: 5 });
    expect(convRes.status).toBe(200);
    expect(convRes.body.bill_type).toBe('pakka');
    expect(convRes.body.grand_total).toBe(10500);

    const payRes = await request(app)
      .post(`/api/v1/bills/${billId}/record-payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 10500, notes: 'NEFT full payment' });
    expect(payRes.status).toBe(201);
    expect(payRes.body.payment_status).toBe('paid');

    // Workers CRUD + assignment + issue + batch + complete + cancel + payment + mark-paid + delete
    const worker1 = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Karan Master', phone: '9111100001' });
    expect(worker1.status).toBe(201);
    const worker2 = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Temp Worker', phone: '9111100002' });
    expect(worker2.status).toBe(201);

    const getW = await request(app).get(`/api/v1/workers/${worker1.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(getW.status).toBe(200);
    const updW = await request(app)
      .put(`/api/v1/workers/${worker1.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ address: 'Unit 4, Bhiwandi' });
    expect(updW.status).toBe(200);

    const assign1 = await request(app)
      .post(`/api/v1/workers/${worker1.body.id}/materials`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        bill_id: billId,
        material_name: 'Linen Suit',
        quantity: 10,
        raw_item_id: raw1.body.id,
        raw_per_unit: 2,
        price_per_unit: 200,
        wage_amount: 1200,
      });
    expect(assign1.status).toBe(201);

    // Additional raw issue on assignment
    const issueRes = await request(app)
      .post(`/api/v1/workers/materials/${assign1.body.id}/issues`)
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: 2, notes: 'Extra collar fabric' });
    expect(issueRes.status).toBe(201);

    // Live semi-finished while assignment open
    const liveSemi = await request(app).get('/api/v1/inventory/semi-finished/live').set('Authorization', `Bearer ${token}`);
    expect(liveSemi.status).toBe(200);

    // Batch -> complete -> ship -> profit confirm -> reopen profit
    const batch1 = await request(app)
      .post(`/api/v1/workers/materials/${assign1.body.id}/batches`)
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: 10, notes: 'Ready' });
    expect(batch1.status).toBe(201);

    const comp1 = await request(app)
      .put(`/api/v1/workers/materials/${assign1.body.id}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ raw_returned_quantity: 2 });
    expect(comp1.status).toBe(200);
    expect(comp1.body.status).toBe('completed');

    const finList = await request(app).get('/api/v1/inventory/finished').set('Authorization', `Bearer ${token}`);
    expect(finList.status).toBe(200);
    expect(finList.body.length).toBeGreaterThanOrEqual(1);
    const updFin = await request(app)
      .put(`/api/v1/inventory/finished/${finList.body[0].id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ selling_price: 1100 });
    expect(updFin.status).toBe(200);

    const ship1 = await request(app)
      .post(`/api/v1/bills/${billId}/shipments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ship_all: true });
    expect(ship1.status).toBe(201);

    const confProf = await request(app)
      .post(`/api/v1/bills/${billId}/confirm-profit`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(confProf.status).toBe(200);
    expect(confProf.body.profit_confirmed).toBe(true);

    const reopenProf = await request(app)
      .post(`/api/v1/bills/${billId}/reopen-profit`)
      .set('Authorization', `Bearer ${token}`);
    expect(reopenProf.status).toBe(200);
    expect(reopenProf.body.profit_confirmed).toBe(false);

    // Re-confirm for dashboard analytics
    await request(app).post(`/api/v1/bills/${billId}/confirm-profit`).set('Authorization', `Bearer ${token}`).send({});

    // Second assignment cancelled -> restores raw stock
    const bill2 = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Cancel Buyer' },
        products: [{ name: 'Scrap Batch', quantity: 5, rate: 100 }],
      });
    expect(bill2.status).toBe(201);
    const assignCancel = await request(app)
      .post(`/api/v1/workers/${worker2.body.id}/materials`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        bill_id: bill2.body.id,
        material_name: 'Scrap Batch',
        quantity: 2,
        raw_item_id: raw1.body.id,
        raw_per_unit: 5,
      });
    expect(assignCancel.status).toBe(201);
    const cancelRes = await request(app)
      .put(`/api/v1/workers/materials/${assignCancel.body.id}/cancel`)
      .set('Authorization', `Bearer ${token}`);
    expect(cancelRes.status).toBe(200);

    // Manual payment + mark-paid + delete clean worker
    const payCreate = await request(app)
      .post(`/api/v1/workers/${worker1.body.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ product_name: 'Bonus Piece', units_produced: 2, rate_per_unit: 150, amount_paid: 50 });
    expect(payCreate.status).toBe(201);

    const markPaid = await request(app)
      .put(`/api/v1/workers/payments/${payCreate.body.id}/mark-paid`)
      .set('Authorization', `Bearer ${token}`);
    expect(markPaid.status).toBe(200);
    expect(markPaid.body.paid).toBe(true);

    const matList = await request(app).get(`/api/v1/workers/${worker1.body.id}/materials`).set('Authorization', `Bearer ${token}`);
    const payList = await request(app).get(`/api/v1/workers/${worker1.body.id}/payments`).set('Authorization', `Bearer ${token}`);
    expect(matList.status).toBe(200);
    expect(payList.status).toBe(200);

    const worker3 = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Delete Worker', phone: '9111100003' });
    const delWorker = await request(app)
      .delete(`/api/v1/workers/${worker3.body.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delWorker.status).toBe(204);

    // Stock movements
    const movs = await request(app).get('/api/v1/inventory/movements').set('Authorization', `Bearer ${token}`);
    expect(movs.status).toBe(200);
    expect(movs.body.length).toBeGreaterThanOrEqual(1);

    // Direct PG repo coverage for helper & batch methods
    expect((await PgInventoryRepository.findWarehousesByIds(scope, [w1.body.id])).length).toBe(1);
    expect((await PgInventoryRepository.findWarehousesByIds(scope, [])).length).toBe(0);
    expect(await PgInventoryRepository.findBillById(scope, billId)).toBeTruthy();
    expect((await PgInventoryRepository.findBillsByIds(scope, [billId])).length).toBe(1);
    expect((await PgInventoryRepository.findWorkersByIds(scope, [worker1.body.id])).length).toBe(1);
    expect((await PgBillsRepository.findLinkedPayRecords(scope, billId, [])).length).toBeGreaterThanOrEqual(1);
    expect((await PgBillsRepository.findLinkedAssignments(scope, billId)).length).toBeGreaterThanOrEqual(1);
    expect((await PgBillsRepository.findLinkedPayRecordsForBills(scope, [billId], [])).length).toBeGreaterThanOrEqual(1);
    expect((await PgBillsRepository.findLinkedAssignmentsForBills(scope, [billId])).length).toBeGreaterThanOrEqual(1);
    expect(await PgBillsRepository.findInventoryItemById(scope, raw1.body.id)).toBeTruthy();
    expect(await PgBillsRepository.adjustInventoryStockById(scope, raw1.body.id, 1)).toBe(true);
    expect(await PgBillsRepository.adjustInventoryStockById(scope, raw1.body.id, -1)).toBe(true);
    const updatedRawBill = await PgBillsRepository.updateBillRaw(scope, billId, {
      $set: {
        order_status: 'shipped',
        gst_percentage: 5,
        products: [{ name: 'Linen Suit', quantity: 10, rate: 1000, unit: 'pcs' }],
      },
      $inc: { amount_received: 0 },
      $addToSet: { worker_assignment_ids: assign1.body.id },
      $push: { ready_to_deliver: { product_name: 'Linen Suit', quantity: 10, date: new Date().toISOString() } },
    });
    expect(updatedRawBill?.order_status).toBe('shipped');
    expect(await PgBillsRepository.getNextInvoiceNumber(scope, true)).toMatch(/^INV-/);
    expect((await PgBillsRepository.findBills(scope, { bill_type: 'pakka', order_status: 'shipped' })).length).toBe(1);
    expect(await PgBillsRepository.findBillById(scope, '00000000-0000-0000-0000-000000000000')).toBeNull();
    expect((await PgWorkersRepository.aggregateWorkerPaymentSummaries(scope, [worker1.body.id])).length).toBeGreaterThanOrEqual(1);
    expect((await PgWorkersRepository.aggregateWorkerPaymentSummaries(scope)).length).toBeGreaterThanOrEqual(1);
    await PgWorkersRepository.updateWorker(scope, worker1.body.id, {
      name: 'Karan Masterji',
      age: 42,
      phone: '9111100099',
      address: 'Unit 5',
      image_url: '/media/w.png',
      is_active: true,
    });
    expect(await PgWorkersRepository.findAssignmentById(scope, '00000000-0000-0000-0000-000000000000')).toBeNull();

    // Dashboard & AI SQL routes
    const dashSummary = await request(app).get('/api/v1/dashboard/summary').set('Authorization', `Bearer ${token}`);
    const dashRev = await request(app).get('/api/v1/dashboard/rev-exp').set('Authorization', `Bearer ${token}`);
    const dashProf = await request(app).get('/api/v1/dashboard/profit-trends').set('Authorization', `Bearer ${token}`);
    const dashWorkers = await request(app).get('/api/v1/dashboard/workers').set('Authorization', `Bearer ${token}`);
    const dashTop = await request(app).get('/api/v1/dashboard/top-workers').set('Authorization', `Bearer ${token}`);
    const exportBills = await request(app).get('/api/v1/dashboard/export/bills').set('Authorization', `Bearer ${token}`);
    expect(dashSummary.status).toBe(200);
    expect(dashRev.status).toBe(200);
    expect(dashProf.status).toBe(200);
    expect(dashWorkers.status).toBe(200);
    expect(dashTop.status).toBe(200);
    expect(exportBills.status).toBe(200);

    const aiTop = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ command: 'Show top workers' });
    const aiProfit = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ command: 'Show profit trends' });
    expect(aiTop.status).toBe(200);
    expect(aiProfit.status).toBe(200);

    const aggBills = await PgDashboardRepository.aggregateBills(scope, [
      { $match: { bill_type: 'pakka' } },
      { $group: { _id: '$bill_type', total: { $sum: '$grand_total' }, count: { $sum: 1 } } },
    ]);
    expect(aggBills.length).toBe(1);
    const aggPay = await PgDashboardRepository.aggregatePayRecords(scope, [{ $limit: 5 }]);
    expect(aggPay.length).toBeGreaterThanOrEqual(1);
  });

  it('runs M1-M7 WhatsApp, Inbox, EntityResolver, AI Notebook, Approvals CAS & Ledger Reversal natively on PostgreSQL 17', async () => {
    env.DB_BACKEND = 'postgres';
    process.env.META_APP_SECRET = 'pg-meta-secret';
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'pg-verify-token';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'pg-encryption-key-at-least-32-chars-long';

    const userA = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Owner A',
      owner_email: 'wa-a@pgerp.in',
      password: 'Password@123',
      company_name: 'PG Silk Factory',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    expect(userA.status).toBe(201);
    const tokenA = userA.body.tokens.access as string;
    const companyAId = userA.body.user.company_id as string;

    const rolesResA = await request(app)
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${tokenA}`);
    const workerRoleId = (rolesResA.body as Array<{ id: string; slug: string }>).find((r) => r.slug === 'worker')!.id;

    const createStaffRes = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Staff Worker',
        email: 'staff@pgerp.in',
        username: 'staff_pg',
        initial_password: 'Password@123',
        role_ids: [workerRoleId],
        must_change_password: false,
      });
    expect(createStaffRes.status).toBe(201);
    const staffLoginRes = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@pgerp.in',
      password: 'Password@123',
    });
    expect(staffLoginRes.status).toBe(200);
    const staffTokenA = staffLoginRes.body.tokens.access as string;

    // Seed secondary PG workspace directly to test PG RLS defense-in-depth isolation
    const companyBId = crypto.randomUUID();
    const compBOid = await PgAuthRepository.createCompany({
      company_id: companyBId,
      name: 'Tenant B Mills',
      email: 'wa-b@pgerp.in',
    });
    const userBOid = await PgAuthRepository.createUser({
      name: 'Owner B',
      email: 'wa-b@pgerp.in',
      password: await hashPasswordAsync('Password@123'),
      company: compBOid,
      company_id: companyBId,
      role: 'owner',
    });
    const tokenB = generateTokens(
      { _id: userBOid, email: 'wa-b@pgerp.in', name: 'Owner B', role: 'owner' },
      companyBId
    ).access;

    // Seed Jute Bag product, Pakka Bill, Worker, Unpaid PayRecord
    await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Jute Bag', unit: 'pieces', quantity: 300, cost_price: 40 });

    const billRes = await request(app)
      .post('/api/v1/bills/pakka')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        buyer: { name: 'Riya Textiles', phone: '919876543210' },
        gst_number: '07AAAAA0000A1Z5',
        gst_percentage: 18,
        products: [{ name: 'Jute Bag', quantity: 100, unit: 'pieces', rate: 100 }],
      });
    const billId = billRes.body.id as string;

    const workerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Ramesh Weaver', phone: '919999888877' });
    const workerId = workerRes.body.id as string;

    const payRes = await request(app)
      .post(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ product_name: 'Weaving batch', units_produced: 10, rate_per_unit: 500, amount_paid: 0 });
    const payRecordId = payRes.body.id as string;

    // Connect WhatsApp + conflict check + test-send
    const connA = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        waba_id: 'waba-pg-1',
        phone_number_id: 'pn-pg-1',
        display_number: '911122334455',
        access_token: 'EAAG_pg_secret_token_999',
      });
    expect(connA.status).toBe(200);
    expect(connA.body.status).toBe('CONNECTED');

    const getConn = await request(app).get('/api/v1/whatsapp/connection').set('Authorization', `Bearer ${tokenA}`);
    expect(getConn.status).toBe(200);
    expect(getConn.body.token_configured).toBe(true);

    const connConflict = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        waba_id: 'waba-pg-b',
        phone_number_id: 'pn-pg-1',
        display_number: '911122334455',
        access_token: 'EAAG_pg_conflict_token_888',
      });
    expect(connConflict.status).toBe(409);

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'meta-media-pg-1' }), { status: 200 });
      }
      if (url.endsWith('/media-img-pg')) {
        return new Response(JSON.stringify({ url: 'https://cdn.meta.example/pg.jpg', mime_type: 'image/jpeg' }), {
          status: 200,
        });
      }
      if (url.includes('cdn.meta.example/pg.jpg')) {
        return new Response(Buffer.from('pg-jpeg-bytes'), { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ messages: [{ id: `wamid.pg.${Date.now()}` }] }), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const testSend = await request(app)
      .post('/api/v1/whatsapp/test-send')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ to_phone: '919876543210', mode: 'text', text: 'Test PG ping' });
    expect(testSend.status).toBe(200);

    // Send bill PDF via WhatsApp & fetch history
    const billWa = await request(app)
      .post(`/api/v1/bills/${billId}/whatsapp`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ phoneNumber: '919876543210' });
    expect(billWa.status).toBe(200);
    const billWaHist = await request(app)
      .get(`/api/v1/bills/${billId}/whatsapp`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(billWaHist.status).toBe(200);
    expect(billWaHist.body.length).toBeGreaterThanOrEqual(1);

    // LLM mock for inbound order + note + ambiguity
    setLlmExecutorForTests(async ({ task, userPrompt }) => {
      if (task === 'classify') {
        if (/Hello/i.test(userPrompt)) return { intent: 'GENERAL', confidence: 0.99, reason: 'Greeting' };
        if (/Mystery/i.test(userPrompt)) return { intent: 'ORDER_INTENT', confidence: 0.88, reason: 'Order' };
        return { intent: 'ORDER_INTENT', confidence: 0.96, reason: 'Order' };
      }
      if (task === 'extract_order') {
        if (/Mystery/i.test(userPrompt)) {
          return {
            intent: 'CREATE_ORDER_DRAFT',
            confidence: 0.8,
            customerNameHint: 'Riya Textiles',
            customerPhone: '919876543210',
            items: [{ productText: 'Mystery Item', quantity: 20, unit: 'pcs', rate: null }],
            missingFields: ['rate'],
            clarificationQuestion: 'Provide rate?',
            rationale: 'Needs clarification',
            requiresOwnerApproval: true,
          };
        }
        return {
          intent: 'CREATE_ORDER_DRAFT',
          confidence: 0.95,
          customerNameHint: 'Riya Textiles',
          customerPhone: '919876543210',
          items: [{ productText: 'Jute Bag', quantity: 50, unit: 'pieces', rate: 100 }],
          missingFields: [],
          rationale: 'Customer requested 50 Jute Bag',
          requiresOwnerApproval: true,
        };
      }
      if (task === 'interpret_note') {
        return {
          intent: 'FINANCIAL_SETTLEMENT',
          confidence: 0.95,
          operations: [
            {
              actionCode: 'RECORD_CUSTOMER_RECEIPT',
              classification: 'INVOICE_RECEIPT',
              partyNameHint: 'Riya Textiles',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Client settlement',
            },
            {
              actionCode: 'RECORD_WORKER_PAYMENT',
              classification: 'WORKER_SETTLEMENT',
              workerNameHint: 'Ramesh Weaver',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Worker payout',
            },
          ],
          missingFields: [],
          rationale: 'Split direct settlement',
          requiresOwnerApproval: true,
        };
      }
      return {};
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const webhookBody = JSON.stringify(
      buildWebhookPayload({
        phoneNumberId: 'pn-pg-1',
        messages: [
          { id: 'wamid.pg.gen.1', from: '919876543210', timestamp: String(nowSec - 60), type: 'text', text: { body: 'Hello' } },
          {
            id: 'wamid.pg.img.1',
            from: '919876543210',
            timestamp: String(nowSec - 30),
            type: 'image',
            image: { id: 'media-img-pg', mime_type: 'image/jpeg', caption: 'Order 50 Jute Bag' },
          },
          {
            id: 'wamid.pg.unk.1',
            from: '919876543210',
            timestamp: String(nowSec - 10),
            type: 'text',
            text: { body: 'Order 20 Mystery' },
          },
        ],
        statuses: [
          { id: billWa.body.providerMessageId, status: 'delivered', timestamp: String(nowSec), recipient_id: '919876543210' },
        ],
      })
    );

    const whRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(webhookBody, 'pg-meta-secret'))
      .set('Content-Type', 'application/json')
      .send(webhookBody);
    expect(whRes.status).toBe(200);
    expect(whRes.body.processedMessages).toBe(3);

    // Unknown phone_number_id gets quarantined safely
    const orphanWh = JSON.stringify(
      buildWebhookPayload({
        phoneNumberId: 'pn-unknown-999',
        messages: [{ id: 'wamid.pg.q.1', from: '919876543210', timestamp: String(nowSec), type: 'text', text: { body: 'Hi' } }],
      })
    );
    const qRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(orphanWh, 'pg-meta-secret'))
      .set('Content-Type', 'application/json')
      .send(orphanWh);
    expect(qRes.status).toBe(200);

    await new Promise((r) => setTimeout(r, 150));

    // Conversations, contacts, messages, media
    const convs = await request(app).get('/api/v1/whatsapp/conversations?search=Riya').set('Authorization', `Bearer ${tokenA}`);
    expect(convs.status).toBe(200);
    expect(convs.body.length).toBe(1);
    const convId = convs.body[0].id as string;

    const contacts = await request(app).get('/api/v1/whatsapp/contacts').set('Authorization', `Bearer ${tokenA}`);
    expect(contacts.status).toBe(200);

    const convDetail = await request(app)
      .get(`/api/v1/whatsapp/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(convDetail.status).toBe(200);
    const mediaMsg = convDetail.body.messages.find((m: { media_ref?: { storage_key?: string } }) => Boolean(m.media_ref?.storage_key));
    expect(mediaMsg).toBeTruthy();

    const mediaOk = await request(app).get(`/api/v1/whatsapp/media/${mediaMsg.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(mediaOk.status).toBe(200);
    const mediaDeny = await request(app).get(`/api/v1/whatsapp/media/${mediaMsg.id}`).set('Authorization', `Bearer ${tokenB}`);
    expect(mediaDeny.status).toBe(404);

    // Send inbox message inside 24h window -> 201, then simulate 26h expired window -> text 400 / template 201
    const sendText = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'text', text: 'Received order!' });
    expect(sendText.status).toBe(201);

    const pgCompanyUuid = await resolveCompanyPgUuid(companyAId);
    await withTenantPgSession(pgCompanyUuid, async (tx) => {
      await tx.execute(
        sql`UPDATE whatsapp_conversations SET last_customer_message_at = ${new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString()}::timestamptz WHERE id = ${convId}`
      );
    });
    const expiredText = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'text', text: 'Late msg' });
    expect(expiredText.status).toBe(400);

    const sendTpl = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'template', templateName: 'hello_world' });
    expect(sendTpl.status).toBe(201);

    // EntityResolver direct matching checks on PG
    const matchedBills = await PgEntityResolverRepository.findMatchingBills({ companyId: companyAId }, [
      { 'buyer.name': { $regex: 'Riya', $options: 'i' } },
    ]);
    const matchedProducts = await PgEntityResolverRepository.findMatchingProducts({ companyId: companyAId }, /Jute/i);
    const matchedWorkers = await PgEntityResolverRepository.findMatchingWorkers({ companyId: companyAId }, /Ramesh/i);
    expect(matchedBills.length).toBeGreaterThanOrEqual(1);
    expect(matchedProducts.length).toBeGreaterThanOrEqual(1);
    expect(matchedWorkers.length).toBeGreaterThanOrEqual(1);

    // Notebook outage -> retry -> list/get -> Approvals edit -> approve -> CAS 409 -> reject -> Ledger entries/reconcile/reverse
    const savedLlm = setLlmExecutorForTests;
    savedLlm(async () => {
      throw new Error('PG test outage');
    });
    const failNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Amount 5000 received from Riya Textiles transferred to Ramesh Weaver.' });
    expect(failNote.status).toBe(201);
    expect(failNote.body.note.interpretation_status).toBe('FAILED');
    const noteId = failNote.body.note.id as string;

    savedLlm(async ({ task }) => {
      if (task === 'interpret_note') {
        return {
          intent: 'FINANCIAL_SETTLEMENT',
          confidence: 0.94,
          operations: [
            {
              actionCode: 'RECORD_CUSTOMER_RECEIPT',
              classification: 'INVOICE_RECEIPT',
              partyNameHint: 'Riya Textiles',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Client settlement',
            },
            {
              actionCode: 'RECORD_WORKER_PAYMENT',
              classification: 'WORKER_SETTLEMENT',
              workerNameHint: 'Ramesh Weaver',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Worker settlement',
            },
          ],
          missingFields: [],
          rationale: 'Direct client->worker transfer',
          requiresOwnerApproval: true,
        };
      }
      return {};
    });

    const retryNote = await request(app)
      .post(`/api/v1/business-notes/${noteId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retryNote.status).toBe(200);
    const propId = retryNote.body.proposal.id as string;
    expect(retryNote.body.proposal.operations[0].bill_id).toBe(billId);
    expect(retryNote.body.proposal.operations[1].pay_record_id).toBe(payRecordId);

    const listNotes = await request(app).get('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`);
    const getNote = await request(app).get(`/api/v1/business-notes/${noteId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(listNotes.status).toBe(200);
    expect(getNote.status).toBe(200);

    const getProp = await request(app).get(`/api/v1/business-actions/${propId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(getProp.status).toBe(200);

    // PG Approval Policy Rules seed, list, insert & update (plus unknown company & null threshold)
    const { ApprovalRulesService } = await import('../src/modules/approvals/approvalRules.service.js');
    expect(await ApprovalRulesService.listRules({ companyId: 'missing-pg-co' })).toEqual([]);
    const listRules1 = await request(app).get('/api/v1/business-actions/rules').set('Authorization', `Bearer ${tokenA}`);
    expect(listRules1.status).toBe(200);
    expect(Array.isArray(listRules1.body)).toBe(true);
    const listRules2 = await request(app).get('/api/v1/business-actions/rules').set('Authorization', `Bearer ${tokenA}`);
    expect(listRules2.status).toBe(200);
    const putRuleNew = await request(app)
      .put('/api/v1/business-actions/rules/pg.custom.rule')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        action_type: 'pg.custom.rule',
        label: 'PG Custom Rule',
        description: 'Require approval on custom threshold',
        enabled: true,
        threshold_amount: 1000,
        required_permission: 'approvals.approve',
        approver_role_slugs: ['owner'],
      });
    expect(putRuleNew.status).toBe(200);
    const putRuleUpd = await request(app)
      .put('/api/v1/business-actions/rules/pg.custom.rule')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        action_type: 'pg.custom.rule',
        label: 'PG Custom Rule Updated',
        description: 'Updated threshold to null',
        enabled: true,
        threshold_amount: null,
        required_permission: 'approvals.approve',
        approver_role_slugs: ['owner', 'admin'],
      });
    expect(putRuleUpd.status).toBe(200);
    expect(putRuleUpd.body.threshold_amount).toBeNull();

    const editProp = await request(app)
      .patch(`/api/v1/business-actions/${propId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1, operations: retryNote.body.proposal.operations });
    expect(editProp.status).toBe(200);
    expect(editProp.body.version).toBe(2);

    const staffApprove = await request(app)
      .post(`/api/v1/business-actions/${propId}/approve`)
      .set('Authorization', `Bearer ${staffTokenA}`)
      .send({ version: 2 });
    expect(staffApprove.status).toBe(403);

    const approveProp = await request(app)
      .post(`/api/v1/business-actions/${propId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 2 });
    expect(approveProp.status).toBe(200);
    expect(approveProp.body.status).toBe('EXECUTED');

    const doubleApprove = await request(app)
      .post(`/api/v1/business-actions/${propId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 2 });
    expect(doubleApprove.status).toBe(409);

    // Reject the NEEDS_CLARIFICATION proposal
    const allProps = await request(app).get('/api/v1/business-actions').set('Authorization', `Bearer ${tokenA}`);
    const clarifyProp = allProps.body.items.find((p: { status: string }) => p.status === 'NEEDS_CLARIFICATION');
    expect(clarifyProp).toBeTruthy();
    const rejRes = await request(app)
      .post(`/api/v1/business-actions/${clarifyProp.id}/reject`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: clarifyProp.version, reason: 'Unclear product' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.status).toBe('REJECTED');

    const auditLogs = await request(app)
      .get(`/api/v1/business-actions/${propId}/audit`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(auditLogs.status).toBe(200);
    expect(auditLogs.body.length).toBe(4);

    // Ledger entries + reconcile + reverse
    const ledgerList = await request(app).get('/api/v1/ledger/entries').set('Authorization', `Bearer ${tokenA}`);
    expect(ledgerList.status).toBe(200);
    expect(ledgerList.body.length).toBe(2);

    const reconRes = await request(app).get('/api/v1/ledger/reconcile').set('Authorization', `Bearer ${tokenA}`);
    expect(reconRes.status).toBe(200);
    expect(reconRes.body.ok).toBe(true);

    const revRes = await request(app)
      .post(`/api/v1/ledger/groups/${approveProp.body.journal_group_id}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1, reason: 'PG reversal check' });
    expect(revRes.status).toBe(200);
    expect(revRes.body.reversed_entries).toBe(2);
    expect(revRes.body.reversal_group_id).toBeTruthy();

    const disc = await request(app).post('/api/v1/whatsapp/disconnect').set('Authorization', `Bearer ${tokenA}`);
    expect(disc.status).toBe(200);
    expect(disc.body.status).toBe('DISCONNECTED');
  });

  it('migrates and reconciles all 22 MongoDB collections including WhatsApp, Notebook, Approvals, PayRecords & StockMovements', async () => {
    env.DB_BACKEND = 'mongo';
    process.env.META_APP_SECRET = 'mongo-etl-secret';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'mongo-etl-enc-key-at-least-32-chars-long';

    const user = await createTestUser();
    const token = user.token;

    // Seed Inventory, Worker, Assignment, Batch, Complete, Bill, Payment, PayRecord, Contact, WhatsApp, Notebook, Proposal
    const wh = await request(app).post('/api/v1/inventory/warehouses').set('Authorization', `Bearer ${token}`).send({ name: 'ETL WH', location: 'Pune' });
    const raw = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'ETL Cotton', unit: 'kg', quantity: 100, cost_price: 50, warehouse_id: wh.body.id });
    const wkr = await request(app).post('/api/v1/workers').set('Authorization', `Bearer ${token}`).send({ name: 'ETL Worker', phone: '9888877776' });
    const bill = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${token}`)
      .send({ buyer: { name: 'ETL Buyer', phone: '9777766665' }, products: [{ name: 'ETL Shirt', quantity: 5, rate: 500 }] });
    const assign = await request(app)
      .post(`/api/v1/workers/${wkr.body.id}/materials`)
      .set('Authorization', `Bearer ${token}`)
      .send({ bill_id: bill.body.id, material_name: 'ETL Shirt', quantity: 5, raw_item_id: raw.body.id, raw_per_unit: 2, wage_amount: 400 });
    await request(app).post(`/api/v1/workers/materials/${assign.body.id}/batches`).set('Authorization', `Bearer ${token}`).send({ quantity: 5 });
    await request(app).put(`/api/v1/workers/materials/${assign.body.id}/complete`).set('Authorization', `Bearer ${token}`).send({ raw_returned_quantity: 0 });
    await request(app).post('/api/v1/contact').send({ name: 'ETL Contact', email: 'c@etl.in', message: 'Hello ETL' });

    // Seed WhatsApp & AI collections via Mongo API calls
    await request(app).post('/api/v1/whatsapp/connect').set('Authorization', `Bearer ${token}`).send({
      waba_id: 'waba-etl',
      phone_number_id: 'pn-etl-1',
      display_number: '911122334400',
      access_token: 'EAAG_etl_secret_token_777',
    });

    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'interpret_note') {
        return {
          intent: 'FINANCIAL_SETTLEMENT',
          confidence: 0.9,
          operations: [
            {
              actionCode: 'RECORD_CUSTOMER_RECEIPT',
              classification: 'INVOICE_RECEIPT',
              partyNameHint: 'ETL Buyer',
              amount: 150,
              accountHint: 'Cash',
              notes: 'Partial receipt',
            },
          ],
          missingFields: [],
          rationale: 'Customer receipt',
          requiresOwnerApproval: true,
        };
      }
      return { intent: 'GENERAL', confidence: 0.95, reason: 'Greeting' };
    });

    const noteRes = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Received 150 from ETL Buyer' });
    expect(noteRes.status).toBe(201);
    const propId = noteRes.body.proposal.id as string;
    await request(app).post(`/api/v1/business-actions/${propId}/approve`).set('Authorization', `Bearer ${token}`).send({ version: 1 });

    // Seed direct whatsapp contact/conversation/message/webhook event so every table has >=1 row
    const contactId = new ObjectId();
    const convId = new ObjectId();
    await getCollection('whatsapp_contacts').insertOne({
      _id: contactId,
      company_id: user.companyId,
      phone: '919876543210',
      wa_id: '919876543210',
      display_name: 'ETL Contact',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await getCollection('whatsapp_conversations').insertOne({
      _id: convId,
      company_id: user.companyId,
      contact_id: contactId.toString(),
      phone: '919876543210',
      status: 'open',
      unread_count: 1,
      last_customer_message_at: new Date(),
      last_message_at: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await getCollection('whatsapp_messages').insertOne({
      _id: new ObjectId(),
      company_id: user.companyId,
      conversation_id: convId.toString(),
      contact_id: contactId.toString(),
      provider: 'meta',
      direction: 'inbound',
      message_type: 'text',
      body: 'ETL inbound message',
      provider_message_id: 'wamid.etl.1',
      provider_status: 'received',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await getCollection('whatsapp_webhook_events').insertOne({
      _id: new ObjectId(),
      company_id: user.companyId,
      provider: 'meta',
      idempotency_key: 'etl-wh-idem-1',
      phone_number_id: 'pn-etl-1',
      waba_id: 'waba-etl',
      status: 'processed',
      payload: { object: 'whatsapp_business_account' },
      received_at: new Date(),
    });

    const tmpCheckpoint = path.join(os.tmpdir(), `il-full-etl-${Date.now()}.json`);
    try {
      const dryReport = await runMongoToPgBackfill({
        db: getDb(),
        batchSize: 1,
        dryRun: true,
      });
      expect(dryReport.anomalies).toHaveLength(0);
      expect(dryReport.reconciliation.passed).toBe(true);

      const report = await runMongoToPgBackfill({
        db: getDb(),
        batchSize: 1,
        checkpointPath: tmpCheckpoint,
        resume: false,
      });
      expect(report.reconciliation.passed).toBe(true);
      expect(report.anomalies).toHaveLength(0);

      const finalRecon = await reconcileMongoVsPostgres(getDb());
      expect(finalRecon.passed).toBe(true);
      for (const tc of finalRecon.tableCounts) {
        expect(tc.match).toBe(true);
      }
    } finally {
      await fs.rm(tmpCheckpoint, { force: true });
    }
  });
});

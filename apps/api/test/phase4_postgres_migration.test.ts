import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getDb, getCollection } from '../src/db/mongo.js';
import {
  closePostgres,
  connectPostgres,
  getRootPgDb,
  isPgEnabledForModule,
  withPgTransaction,
  withSystemBypassRls,
  withTenantPgSession,
} from '../src/db/postgres.js';
import { executeWithShadowRead } from '../src/db/dualRead.js';
import {
  clearIdMapCache,
  deterministicPgUuid,
  isValidEntityId,
  resolveCompanyPgUuid,
  resolveMigratedEntityUuid,
} from '../src/db/migration/idMap.js';
import {
  collectMongoInventory,
  normalizeLegacyDate,
  reconcileMongoVsPostgres,
  runMongoToPgBackfill,
} from '../src/db/migration/etl.js';
import { bills, financialJournalEntries, financialJournalLines, migrationIdMappings } from '../src/db/schema/index.js';
import { HealthRepository } from '../src/modules/health/health.repository.js';
import { HealthService } from '../src/modules/health/health.service.js';
import { ContactRepository } from '../src/modules/contact/contact.repository.js';
import { LedgerRepository } from '../src/modules/ledger/ledger.repository.js';
import { NotebookService } from '../src/modules/notebook/notebook.service.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import {
  addMoney,
  assertBalancedJournalLines,
  fromPaisa,
  paisaToNumber,
  subtractMoney,
  sumMoneyStrings,
  toMoneyString,
  toPaisa,
  toQtyString,
} from '../src/utils/decimal.js';
import { appMetrics } from '../src/utils/metrics.js';
import { resetAuthRateLimits, resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { PgAuthRepository } from '../src/db/pg/tenants.pg.js';
import { hashPasswordAsync } from '../src/utils/crypto.js';
import { clearDatabase, createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';

const PG_TEST_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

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
  clearIdMapCache();
}

describe('Phase 4 Modernisation: PostgreSQL 17, RLS, Double-Entry ACID, Dual-Shadow & Mongo->PG ETL', () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevBackend = process.env.DB_BACKEND;
  const prevModules = process.env.PG_MODULES;

  beforeAll(async () => {
    await setupTestDb();
    env.DATABASE_URL = PG_TEST_URL;
    await connectPostgres();
  });

  beforeEach(async () => {
    await clearDatabase();
    await cleanPgDatabase();
    await resetAuthRateLimits();
    await resetGenericRateLimits();
    env.DB_BACKEND = 'postgres';
    env.PG_MODULES = '';
    setLlmExecutorForTests(null);
  });

  afterAll(async () => {
    setLlmExecutorForTests(null);
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else env.DATABASE_URL = prevDbUrl;
    if (prevBackend === undefined) delete process.env.DB_BACKEND;
    else env.DB_BACKEND = prevBackend;
    if (prevModules === undefined) delete process.env.PG_MODULES;
    else env.PG_MODULES = prevModules;

    await cleanPgDatabase();
    await closePostgres();
    await teardownTestDb();
  });

  it('enforces exact paisa fixed-point arithmetic and double-entry balance invariants', () => {
    expect(addMoney(0.1, 0.2)).toBe('0.30');
    expect(subtractMoney('1000.00', '250.55')).toBe('749.45');
    expect(sumMoneyStrings(['19.99', 20.01, '10.00'])).toBe('50.00');
    expect(paisaToNumber(toPaisa('1234.56'))).toBe(1234.56);
    expect(fromPaisa(10050n)).toBe('100.50');
    expect(toMoneyString(42)).toBe('42.00');
    expect(toQtyString(3.5)).toBe('3.500');

    expect(() => assertBalancedJournalLines([{ debit: 10, credit: 0 }])).toThrow(/at least 2 lines/);
    expect(() =>
      assertBalancedJournalLines([
        { debit: -10, credit: 0 },
        { debit: 0, credit: 10 },
      ])
    ).toThrow(/negative/);
    expect(() =>
      assertBalancedJournalLines([
        { debit: 10, credit: 5 },
        { debit: 0, credit: 5 },
      ])
    ).toThrow(/both non-zero/);
    expect(() =>
      assertBalancedJournalLines([
        { debit: 0, credit: 0 },
        { debit: 0, credit: 0 },
      ])
    ).toThrow(/non-zero/);
    expect(() =>
      assertBalancedJournalLines([
        { debit: 100, credit: 0 },
        { debit: 0, credit: 99 },
      ])
    ).toThrow(/Double-entry imbalance/);

    const ok = assertBalancedJournalLines([
      { debit: '123.45', credit: 0 },
      { debit: 0, credit: '123.45' },
    ]);
    expect(ok.totalDebit).toBe('123.45');
    expect(ok.totalCredit).toBe('123.45');
  });

  it('enforces real PostgreSQL 17 Row-Level Security (FORCE RLS) blocking cross-tenant reads and writes', async () => {
    const pgHealth = await HealthRepository.checkPostgres();
    expect(pgHealth.status).toBe('up');
    const readiness = await HealthService.getReadiness();
    expect(readiness.ready).toBe(true);
    expect(readiness.checks.postgresql).toBe('up');

    const sA = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'Tenant A Owner',
      owner_email: 'rls-a@example.com',
      password: 'Password123!',
      company_name: 'RLS Steel Co',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    expect(sA.status).toBe(201);
    const tokenA = sA.body.tokens.access as string;
    const companyAId = sA.body.user.company_id as string;

    const companyBId = crypto.randomUUID();
    const compBOid = await PgAuthRepository.createCompany({
      company_id: companyBId,
      name: 'RLS Textile Co',
      email: 'rls-b@example.com',
    });
    await PgAuthRepository.createUser({
      name: 'Tenant B Owner',
      email: 'rls-b@example.com',
      password: await hashPasswordAsync('Password123!'),
      company: compBOid,
      company_id: companyBId,
      role: 'owner',
    });

    const billRes = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        buyer: { name: 'Confidential Buyer A', phone: '9876543210' },
        products: [{ name: 'Steel Bar', quantity: 5, rate: 100 }],
      });
    expect(billRes.status).toBe(201);

    const compAUuid = (await resolveCompanyPgUuid(companyAId))!;
    const compBUuid = (await resolveCompanyPgUuid(companyBId))!;

    // 1. Query as non-superuser role WITHOUT session app.current_company_id -> RLS returns 0 rows
    const rootDb = getRootPgDb();
    const unscopedRows = await rootDb.select().from(bills);
    expect(unscopedRows).toHaveLength(0);

    // 2. Query under Tenant B's RLS session -> still sees 0 of Tenant A's rows
    const tenantBRows = await withTenantPgSession(compBUuid, (tx) => tx.select().from(bills));
    expect(tenantBRows).toHaveLength(0);

    // 3. Attempting to INSERT into Tenant A while bound to Tenant B's RLS session triggers SQLSTATE 42501
    await expect(
      withTenantPgSession(compBUuid, (tx) =>
        tx.insert(bills).values({
          companyId: compAUuid,
          billType: 'kacha',
          buyerName: 'Cross-Tenant Injection',
        })
      )
    ).rejects.toMatchObject({ cause: { code: '42501' } });

    // 4. Tenant A's own RLS session reads its own bill cleanly
    const tenantARows = await withTenantPgSession(compAUuid, (tx) => tx.select().from(bills));
    expect(tenantARows).toHaveLength(1);
    expect(tenantARows[0].buyerName).toBe('Confidential Buyer A');
  });

  it('executes full end-to-end ERP workflows natively on PostgreSQL 17 including ACID rollback and SQL ledger constraints', async () => {
    const signup = await request(app).post('/api/v1/auth/setup/bootstrap').send({
      owner_name: 'PG Factory Owner',
      owner_email: 'PGOWNER@Example.com',
      password: 'StrongPassword123!',
      company_name: 'Kaveri Forge Ltd',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    expect(signup.status).toBe(201);
    const token = signup.body.tokens.access as string;
    const companyId = signup.body.user.company_id as string;
    expect(isValidEntityId(signup.body.user.id)).toBe(true);

    // Login verifies normalized lowercase lookup on PostgreSQL
    const login = await request(app).post('/api/v1/auth/login').send({
      email: '  pgowner@example.com  ',
      password: 'StrongPassword123!',
    });
    expect(login.status).toBe(200);

    // Contact message persists cleanly
    const contact = await request(app).post('/api/v1/contact').send({
      name: 'Lead',
      email: 'lead@buyer.in',
      message: 'Hello from PG',
    });
    expect(contact.status).toBe(200);
    const recents = await ContactRepository.findRecentMessages(5);
    expect(recents.length).toBe(1);

    // Profile update
    const profRes = await request(app)
      .put('/api/v1/profile/')
      .set('Authorization', `Bearer ${token}`)
      .send({ address: 'Industrial Area Phase 2', gst_number: '27ABCDE1234F1Z5' });
    expect(profRes.status).toBe(200);

    // Warehouse + Raw Inventory + Finished Inventory
    const whRes = await request(app)
      .post('/api/v1/inventory/warehouses')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Main Godown', location: 'Pune' });
    expect(whRes.status).toBe(201);
    const warehouseId = whRes.body.id as string;

    const rawRes = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Cotton Yarn', unit: 'kg', cost_price: 200, quantity: 100, warehouse_id: warehouseId });
    expect(rawRes.status).toBe(201);
    const rawId = rawRes.body.id as string;

    // SQL CHECK (quantity >= 0) rejects negative raw update cleanly
    const negRes = await request(app)
      .put(`/api/v1/inventory/raw/${rawId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: -5 });
    expect(negRes.status).toBeGreaterThanOrEqual(400);

    // Worker + Bill (order_first) -> Assign -> Batch -> Complete -> Pay -> Profit -> PDF -> Dashboard -> AI
    const workerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Ramesh', age: 32, phone: '9876500001' });
    expect(workerRes.status).toBe(201);
    const workerId = workerRes.body.id as string;

    const billRes = await request(app)
      .post('/api/v1/bills/pakka')
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Pune Apparel House', phone: '9988776655', gst_number: '27AAAAA0000A1Z5' },
        products: [{ name: 'Polo T-Shirt', quantity: 10, rate: 500, unit: 'pcs' }],
        gst_percentage: 5,
        payments: [{ amount: 2000, payment_mode: 'UPI', notes: 'Advance' }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.id as string;

    const assignRes = await request(app)
      .post(`/api/v1/workers/${workerId}/materials`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        bill_id: billId,
        material_name: 'Polo T-Shirt',
        quantity: 10,
        raw_item_id: rawId,
        raw_per_unit: 0.5,
        issue_quantity: 5,
        wage_amount: 1200,
      });
    expect(assignRes.status).toBe(201);
    const assignId = assignRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/v1/workers/materials/${assignId}/batches`)
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: 10, notes: 'Lot 1' });
    expect(batchRes.status).toBe(201);

    const completeRes = await request(app)
      .put(`/api/v1/workers/materials/${assignId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ raw_returned_quantity: 0 });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.status).toBe('completed');

    // Verify Pay Record generated + settle partial payment
    const paysRes = await request(app)
      .get(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${token}`);
    expect(paysRes.status).toBe(200);
    expect(paysRes.body.length).toBeGreaterThanOrEqual(1);
    const payId = paysRes.body[0].id as string;

    const settleRes = await request(app)
      .post(`/api/v1/workers/payments/${payId}/record-payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 1200 });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.paid).toBe(true);

    // Record remaining payment, add transportation cost, ship ready items, and confirm profit
    const recPayRes = await request(app)
      .post(`/api/v1/bills/${billId}/record-payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 3250, payment_mode: 'NEFT', notes: 'Balance settlement' });
    expect(recPayRes.status).toBe(201);

    const transCostRes = await request(app)
      .post(`/api/v1/bills/${billId}/transportation-cost`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 250, description: 'Transport to Pune' });
    expect(transCostRes.status).toBe(201);

    const shipRes = await request(app)
      .post(`/api/v1/bills/${billId}/shipments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ items: [{ product_name: 'Polo T-Shirt', quantity: 10 }], notes: 'Full Dispatch' });
    expect(shipRes.status).toBe(201);

    // Confirm profit & fetch PDF & check Dashboard + AI analytics on PG
    const confirmProfit = await request(app)
      .post(`/api/v1/bills/${billId}/confirm-profit`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmed_amount: 2500 });
    expect(confirmProfit.status).toBe(200);

    const pdfRes = await request(app)
      .get(`/api/v1/bills/${billId}/pdf`)
      .set('Authorization', `Bearer ${token}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    const dashOverview = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${token}`);
    expect(dashOverview.status).toBe(200);
    expect(dashOverview.body.summary.total_revenue).toBeGreaterThan(0);

    const aiCmd = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Show revenue summary' });
    expect(aiCmd.status).toBe(200);

    // Double-entry Journal & SQL Check Constraint verification + Ledger Reconcile + Reversal
    const journalInsert = await LedgerRepository.insertEntryIdempotent(
      { companyId },
      {
        journal_group_id: 'group-pg-1',
        idempotency_key: 'pg-idem-1',
        event_date: new Date(),
        classification: 'INVOICE_RECEIPT',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'Bank', debit: 2000, credit: 0 },
          { account_type: 'CUSTOMER_RECEIVABLE', account_label: 'AR', debit: 0, credit: 2000 },
        ],
        total_debit: 2000,
        total_credit: 2000,
        source_type: 'bill',
        source_id: billId,
        bill_id: billId,
        created_by: 'pgowner@example.com',
        created_at: new Date(),
      }
    );
    expect(journalInsert.inserted).toBe(true);

    // Idempotent duplicate key returns existing row without duplicate insert
    const dupInsert = await LedgerRepository.insertEntryIdempotent(
      { companyId },
      {
        journal_group_id: 'group-pg-1',
        idempotency_key: 'pg-idem-1',
        event_date: new Date(),
        classification: 'INVOICE_RECEIPT',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'Bank', debit: 2000, credit: 0 },
          { account_type: 'CUSTOMER_RECEIVABLE', account_label: 'AR', debit: 0, credit: 2000 },
        ],
        total_debit: 2000,
        total_credit: 2000,
        source_type: 'bill',
        source_id: billId,
        created_by: 'pgowner@example.com',
        created_at: new Date(),
      }
    );
    expect(dupInsert.inserted).toBe(false);

    // Database-level SQL CHECK rejects unbalanced SQL insert even bypassing TS service
    const companyUuid = (await resolveCompanyPgUuid(companyId))!;
    await expect(
      withTenantPgSession(companyUuid, (tx) =>
        tx.insert(financialJournalEntries).values({
          companyId: companyUuid,
          journalGroupId: deterministicPgUuid('journal_groups', 'bad-sql-chk'),
          eventDate: new Date(),
          classification: 'INFO_NOTE',
          linesJson: [],
          totalDebit: '500.00',
          totalCredit: '499.00',
          sourceType: 'manual',
          sourceId: 'bad',
          createdBy: 'test',
        })
      )
    ).rejects.toMatchObject({ cause: { code: '23514' } });

    // Notebook & Approvals & WhatsApp connection check on PostgreSQL
    setLlmExecutorForTests(async () => ({
      intent: 'ADD_NOTE',
      confidence: 0.92,
      operations: [{ actionCode: 'ADD_NOTE', classification: 'INFO_NOTE', notes: 'PG note' }],
      missingFields: [],
      clarificationQuestion: null,
      rationale: 'PG test note',
      requiresOwnerApproval: true,
    }));
    const noteRes = await NotebookService.createWebsiteNote({ companyId }, signup.body.user.id, {
      original_text: 'PG notebook operational log',
    });
    expect(noteRes.proposal).not.toBeNull();

    // Atomic transaction rollback leaves zero trace on exception
    const beforeCount = (
      await withTenantPgSession(companyUuid, (tx) => tx.select().from(financialJournalLines))
    ).length;
    await expect(
      withPgTransaction(async () => {
        await withTenantPgSession(companyUuid, (tx) =>
          tx.insert(financialJournalLines).values({
            companyId: companyUuid,
            entryId: journalInsert.entry._id.toString(),
            journalGroupId: deterministicPgUuid('journal_groups', 'group-pg-1'),
            lineIndex: 99,
            accountCode: 'CASH_BANK',
            accountName: 'Bank',
            debit: '100.00',
            credit: '0.00',
          })
        );
        throw new Error('Forced mid-transaction abort');
      })
    ).rejects.toThrow(/Forced mid-transaction abort/);

    const afterCount = (
      await withTenantPgSession(companyUuid, (tx) => tx.select().from(financialJournalLines))
    ).length;
    expect(afterCount).toBe(beforeCount);
  });

  it('executes checkpointed idempotent MongoDB->PG backfill, preserves Mongo, reports anomalies, reconciles 100%, and runs dual-shadow reads', async () => {
    // Switch back to Mongo to create rich source records before migration
    env.DB_BACKEND = 'mongo';
    const user = await createTestUser();
    const token = user.token;

    const wh = await request(app)
      .post('/api/v1/inventory/warehouses')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Mongo Warehouse', location: 'Surat' });
    expect(wh.status).toBe(201);

    const raw = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Polyester Fabric', unit: 'm', cost_price: 80, quantity: 50, warehouse_id: wh.body.id });
    expect(raw.status).toBe(201);

    const worker = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Suresh', age: 29, phone: '9876540001' });
    expect(worker.status).toBe(201);

    const bill = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${token}`)
      .send({
        buyer: { name: 'Surat Buyer', phone: '9898989898' },
        products: [{ name: 'Kurta', quantity: 4, rate: 450, unit: 'pcs' }],
        payments: [{ amount: 900, payment_mode: 'Cash' }],
        transportation_costs: [{ amount: 150, description: 'Auto' }],
        misc_costs: [{ amount: 50, description: 'Packaging' }],
      });
    expect(bill.status).toBe(201);

    await LedgerRepository.insertEntryIdempotent(
      { companyId: user.companyId },
      {
        journal_group_id: 'mongo-jg-1',
        idempotency_key: 'mongo-idem-1',
        event_date: new Date('2026-10-10T10:00:00Z'),
        classification: 'INVOICE_RECEIPT',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'Cash', debit: 900, credit: 0 },
          { account_type: 'CUSTOMER_RECEIVABLE', account_label: 'AR', debit: 0, credit: 900 },
        ],
        total_debit: 900,
        total_credit: 900,
        source_type: 'bill',
        source_id: bill.body.id,
        bill_id: bill.body.id,
        created_by: user.email,
        created_at: new Date(),
      }
    );

    // Inject intentional corrupt/orphan historical records to verify non-silent anomaly handling
    const orphanAssignId = new ObjectId();
    await getCollection('material_assignments').insertOne({
      _id: orphanAssignId,
      company_id: user.companyId,
      worker_id: new ObjectId().toString(),
      material_name: 'Orphaned Lot',
      quantity: 2,
      status: 'open',
      assignment_date: '2026-10-10T09:00:00',
    });
    const unbalancedJournalId = new ObjectId();
    await getCollection('financial_journal_entries').insertOne({
      _id: unbalancedJournalId,
      company_id: user.companyId,
      journal_group_id: 'bad-jg',
      event_date: new Date(),
      classification: 'INFO_NOTE',
      lines: [
        { account_type: 'CASH_BANK', account_label: 'Cash', debit: 100, credit: 0 },
        { account_type: 'EXPENSE_CLEARING', account_label: 'Exp', debit: 0, credit: 50 },
      ],
      total_debit: 100,
      total_credit: 50,
      source_type: 'manual',
      source_id: 'corrupt',
      created_by: 'legacy',
      created_at: new Date(),
    });

    const db = getDb();
    const inv = await collectMongoInventory(db);
    expect(inv.find((i) => i.collection === 'bills')?.mongoCount).toBe(1);

    const tmpCheckpoint = path.join(os.tmpdir(), `il-mig-ckpt-${Date.now()}.json`);
    try {
      const report1 = await runMongoToPgBackfill({
        db,
        batchSize: 2,
        checkpointPath: tmpCheckpoint,
        resume: false,
      });

      expect(report1.anomalies.some((a) => a.reason === 'ORPHAN_WORKER_FK')).toBe(true);
      expect(report1.anomalies.some((a) => a.reason === 'UNBALANCED_JOURNAL_ENTRY')).toBe(true);
      expect(report1.reconciliation.passed).toBe(true);
      expect(report1.reconciliation.financialParity.billsTotalMatch).toBe(true);
      expect(report1.reconciliation.financialParity.billsPaidMatch).toBe(true);
      expect(report1.reconciliation.financialParity.pgJournalBalanced).toBe(true);

      // MongoDB remains intact as rollback source
      expect(await getCollection('bills').countDocuments()).toBe(1);

      // Checkpoints persist cleanly and resume run is completely idempotent
      const reportResume = await runMongoToPgBackfill({
        db,
        batchSize: 2,
        checkpointPath: tmpCheckpoint,
        resume: true,
      });
      expect(reportResume.reconciliation.passed).toBe(true);

      // Remove corrupt docs and verify strict zero-anomaly reconciliation
      await getCollection('material_assignments').deleteOne({ _id: orphanAssignId });
      await getCollection('financial_journal_entries').deleteOne({ _id: unbalancedJournalId });
      const cleanReconcile = await reconcileMongoVsPostgres(db);
      expect(cleanReconcile.passed).toBe(true);

      // Verify ID mapping table recorded deterministic UUIDs
      const resolvedBillUuid = await resolveMigratedEntityUuid('bills', bill.body.id);
      expect(resolvedBillUuid).toBe(deterministicPgUuid('bills', bill.body.id));
      const mappings = await withSystemBypassRls((tx) => tx.select().from(migrationIdMappings));
      expect(mappings.length).toBeGreaterThan(0);

      // Test Stage E dual_shadow comparator + Stage F module-by-module routing
      env.DB_BACKEND = 'dual_shadow';
      const beforeMismatches = appMetrics.pgShadowMismatchesTotal;
      const parityVal = await executeWithShadowRead({
        module: 'bills',
        operation: 'count',
        companyId: user.companyId,
        mongoRead: async () => 1,
        pgRead: async () => 1,
        awaitShadow: true,
      });
      expect(parityVal).toBe(1);
      expect(appMetrics.pgShadowMismatchesTotal).toBe(beforeMismatches);

      const divergedVal = await executeWithShadowRead({
        module: 'bills',
        operation: 'count',
        companyId: user.companyId,
        mongoRead: async () => 1,
        pgRead: async () => 2,
        awaitShadow: true,
      });
      expect(divergedVal).toBe(1);
      expect(appMetrics.pgShadowMismatchesTotal).toBe(beforeMismatches + 1);

      env.DB_BACKEND = 'mongo';
      env.PG_MODULES = 'contact,inventory';
      expect(isPgEnabledForModule('contact')).toBe(true);
      expect(isPgEnabledForModule('inventory')).toBe(true);
      expect(isPgEnabledForModule('bills')).toBe(false);
    } finally {
      await fs.rm(tmpCheckpoint, { force: true });
    }

    // Legacy IST naive date normalizer check
    const dt = normalizeLegacyDate('2026-10-14T12:00:00');
    expect(dt?.toISOString()).toBe('2026-10-14T06:30:00.000Z');
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { getMonthBoundaries } from '../src/utils/timezone.js';
import { createTestUser, getDatabase, clearDatabase } from './testHelper.js';

describe('Dashboard Deep Analytics & Aggregation Suite', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  it('aggregates summary, rev-exp, profit-trends, workers, and top-workers', async () => {
    const user = await createTestUser();
    const db = getDatabase();

    const now = new Date();

    // 1. Insert bills
    await db.collection('bills').insertOne({
      company_id: user.companyId,
      bill_type: 'pakka',
      payment_status: 'paid',
      total_amount: 15000,
      subtotal: 14000,
      tax_amount: 1000,
      created_at: now,
      date: now,
    });

    // 2. Insert workers and worker payments
    const worker = await db.collection('workers').insertOne({
      company_id: user.companyId,
      name: 'Deepak Joshi',
      role: 'Master Craftsman',
      active: true,
      created_at: now,
    });

    await db.collection('pay_records').insertOne({
      company_id: user.companyId,
      worker_id: worker.insertedId.toString(),
      worker: worker.insertedId,
      units_produced: 100,
      rate_per_unit: 25,
      amount_paid: 2000,
      paid: false,
      date: now,
      created_at: now,
    });

    // 3. Test /api/v1/dashboard/summary
    const sumRes = await request(app)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', `Bearer ${user.token}`);

    expect(sumRes.status).toBe(200);

    // 4. Test /api/v1/dashboard/rev-exp
    const revRes = await request(app)
      .get('/api/v1/dashboard/rev-exp')
      .set('Authorization', `Bearer ${user.token}`);

    expect(revRes.status).toBe(200);

    // 5. Test /api/v1/dashboard/profit-trends
    const profRes = await request(app)
      .get('/api/v1/dashboard/profit-trends')
      .set('Authorization', `Bearer ${user.token}`);

    expect(profRes.status).toBe(200);

    // 6. Test /api/v1/dashboard/workers
    const workRes = await request(app)
      .get('/api/v1/dashboard/workers')
      .set('Authorization', `Bearer ${user.token}`);

    expect(workRes.status).toBe(200);
    expect(workRes.body.workers.length).toBeGreaterThan(0);
    expect(workRes.body.workers[0].name).toBe('Deepak Joshi');
    expect(workRes.body.workers[0].status).toBe('Partial');

    // 7. Test /api/v1/dashboard/top-workers
    const topRes = await request(app)
      .get('/api/v1/dashboard/top-workers')
      .set('Authorization', `Bearer ${user.token}`);

    expect(topRes.status).toBe(200);
    expect(topRes.body.workers.length).toBeGreaterThan(0);
    expect(topRes.body.workers[0].name).toBe('Deepak Joshi');
    expect(topRes.body.workers[0].total_payout).toBe(2000);
  });

  it('FIX 5: does not double-deduct order-linked worker wages in dashboard profit when pay record is paid', async () => {
    const user = await createTestUser();
    const scope = { companyId: user.companyId };
    const { DashboardService } = await import('../src/modules/dashboard/dashboard.service.js');

    // 1. Setup raw material (cost 300/unit * 10 = 3,000), worker, and ₹10,000 order
    const rawRes = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Fixture Cloth', unit: 'm', quantity: 50, cost_price: 300 });
    expect(rawRes.status).toBe(201);

    const workerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Wage Test Artisan', phone: '9876543210' });
    expect(workerRes.status).toBe(201);
    const workerId = workerRes.body.id as string;

    const billRes = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        buyer: { name: 'Wage Test Buyer' },
        products: [{ name: 'Embroidered Suit', quantity: 10, rate: 1000, unit: 'pcs' }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.id as string;

    // 2. Assign 10 units with 10 raw units (₹3,000 material) and ₹2,000 wage
    const assignRes = await request(app)
      .post(`/api/v1/workers/${workerId}/materials`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        bill_id: billId,
        raw_item_id: rawRes.body.id,
        material_name: 'Embroidered Suit',
        quantity: 10,
        raw_per_unit: 1,
        wage_amount: 2000,
      });
    expect(assignRes.status).toBe(201);
    const assignId = assignRes.body.id as string;

    // 3. Produce all 10, complete assignment (creates ₹2,000 pay record), ship all, pay bill ₹10,000, confirm profit (₹5,000)
    await request(app)
      .post(`/api/v1/workers/materials/${assignId}/batches`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ quantity: 10 })
      .expect(201);

    await request(app)
      .put(`/api/v1/workers/materials/${assignId}/complete`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ raw_returned_quantity: 0 })
      .expect(200);

    await request(app)
      .post(`/api/v1/bills/${billId}/shipments`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ ship_all: true })
      .expect(201);

    await request(app)
      .post(`/api/v1/bills/${billId}/record-payment`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ amount: 10000 })
      .expect(201);

    const confirmRes = await request(app)
      .post(`/api/v1/bills/${billId}/confirm-profit`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.profit_confirmed_amount).toBe(5000);

    // 4. Pay the auto-created ₹2,000 worker pay record
    const payListRes = await request(app)
      .get(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(payListRes.status).toBe(200);
    expect(payListRes.body).toHaveLength(1);
    const payId = payListRes.body[0].id as string;

    await request(app)
      .put(`/api/v1/workers/payments/${payId}/mark-paid`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);

    // 5. Verify dashboard summary & live financial summary do NOT deduct ₹2,000 a second time
    const sumRes = await request(app)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', `Bearer ${user.token}`);
    expect(sumRes.status).toBe(200);
    expect(sumRes.body.total_revenue).toBe(10000);
    expect(sumRes.body.worker_payments).toBe(2000);
    expect(sumRes.body.total_profit).toBe(5000);
    expect(sumRes.body.breakdown.bills).toEqual({ revenue: 10000, profit: 5000 });

    const liveSummary = await DashboardService.getLiveFinancialSummary(scope);
    expect(liveSummary.total_revenue).toBe(10000);
    expect(liveSummary.worker_payments).toBe(2000);
    expect(liveSummary.total_profit).toBe(5000);

    // 6. Add standalone unlinked payment (₹500) + uploaded sales (revenue ₹1,000, cost ₹200 -> profit ₹800)
    await request(app)
      .post(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ product_name: 'General Helper Work', units_produced: 1, rate_per_unit: 500, amount_paid: 500 })
      .expect(201);

    await request(app)
      .post('/api/v1/upload/manual')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        date: new Date().toISOString().slice(0, 10),
        product: 'Uploaded Scarf',
        quantity: 2,
        production_cost: 100,
        selling_price: 500,
      })
      .expect(201);

    const sumAfterRes = await request(app)
      .get('/api/v1/dashboard/summary')
      .set('Authorization', `Bearer ${user.token}`);
    expect(sumAfterRes.status).toBe(200);
    expect(sumAfterRes.body.total_revenue).toBe(11000);
    expect(sumAfterRes.body.worker_payments).toBe(2500);
    // 5000 (bill profit) + 800 (uploaded profit) - 500 (unlinked worker wage) = 5300
    expect(sumAfterRes.body.total_profit).toBe(5300);
  });

  it('FIX 7: counts only current calendar month bills in dashboard overview and calculates MoM change', async () => {
    const user = await createTestUser({ email: 'dash_monthly_bills@example.com' });
    const billsCol = getDatabase().collection('bills');
    const { currentMonthStart, prevMonthStart } = getMonthBoundaries(new Date(), env.APP_TIME_ZONE);

    // 1 bill in current month, no previous month bills -> billsChange is null
    const currentBillRes = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        buyer: { name: 'Current Month Buyer' },
        products: [{ name: 'Item', quantity: 1, rate: 500, unit: 'pcs' }],
      })
      .expect(201);

    // Insert 1 bill strictly in previous month and 1 bill 2+ months ago
    await billsCol.insertMany([
      {
        company_id: user.companyId,
        bill_type: 'kacha',
        bill_number: 'KCH-PREV-1',
        invoice_number: 'INV-PREV-1',
        created_at: new Date(prevMonthStart.getTime() + 12 * 3600 * 1000),
      },
      {
        company_id: user.companyId,
        bill_type: 'kacha',
        bill_number: 'KCH-OLD-1',
        invoice_number: 'INV-OLD-1',
        created_at: new Date(prevMonthStart.getTime() - 10 * 86400 * 1000),
      },
    ]);

    // Check overview with 1 current month & 1 prev month bill (old bill excluded from both)
    const overview1 = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);
    expect(overview1.body.billsCount).toBe(1);
    expect(overview1.body.billsChange).toBe(0);

    // Add 2 more bills in current month -> 3 current vs 1 prev (+200.0%)
    await billsCol.insertMany([
      {
        company_id: user.companyId,
        bill_type: 'kacha',
        bill_number: 'KCH-CUR-2',
        invoice_number: 'INV-CUR-2',
        created_at: new Date(currentMonthStart.getTime() + 3600 * 1000),
      },
      {
        company_id: user.companyId,
        bill_type: 'kacha',
        bill_number: 'KCH-CUR-3',
        invoice_number: 'INV-CUR-3',
        created_at: new Date(),
      },
    ]);

    const overview2 = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);
    expect(overview2.body.billsCount).toBe(3);
    expect(overview2.body.billsChange).toBe(200);

    // Remove previous month bill -> prevMonthBillsCount = 0 -> billsChange is null
    await billsCol.deleteMany({ company_id: user.companyId, bill_number: 'KCH-PREV-1' });
    const overview3 = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);
    expect(overview3.body.billsCount).toBe(3);
    expect(overview3.body.billsChange).toBeNull();
    expect(currentBillRes.body.id).toBeTruthy();
  });

  it('covers dashboard CSV exports (complete_analytics with financial_summaries, business_trends, worker_management, salary_payments) and date-scoped worker payouts', async () => {
    const user = await createTestUser({ email: 'dash_exports_cov@example.com' });
    const scope = { companyId: user.companyId };
    const db = getDatabase();
    const { DashboardService } = await import('../src/modules/dashboard/dashboard.service.js');
    const { ObjectId } = await import('mongodb');

    const now = new Date();
    const workerId = new ObjectId();
    await db.collection('workers').insertOne({
      _id: workerId,
      company_id: user.companyId,
      name: 'Export Artisan',
      phone: '9876500000',
      is_active: true,
      created_at: now,
    });

    await db.collection('material_assignments').insertOne({
      company_id: user.companyId,
      worker: workerId,
      material_name: 'Cotton Bag',
      quantity: 10,
      price_per_unit: 50,
      produced_quantity: 5,
      status: 'open',
      created_at: now,
    });

    await db.collection('pay_records').insertMany([
      {
        company_id: user.companyId,
        worker: workerId,
        product_name: 'Cotton Bag',
        units_produced: 5,
        rate_per_unit: 20,
        amount_paid: 100,
        paid: true,
        source_assignment_id: 'assign-1',
        date: now,
      },
      {
        company_id: user.companyId,
        worker_id: workerId.toString(),
        product_name: 'Helper Shift',
        units_produced: 1,
        rate_per_unit: 200,
        amount_paid: 200,
        paid: false,
        date: now,
      },
    ]);

    await db.collection('bills').insertOne({
      company_id: user.companyId,
      bill_type: 'pakka',
      invoice_number: 'INV-EXP-1',
      profit_confirmed: true,
      profit_confirmed_amount: 500,
      profit_confirmed_at: now,
      products: [{ name: 'Cotton Bag', quantity: 2, rate: 500 }],
      payments: [{ amount: 1000, date: now.toISOString() }],
      created_at: now,
    });

    await db.collection('business_data').insertOne({
      company_id: user.companyId,
      date: now,
      product: 'Uploaded Item',
      category: 'Bags',
      quantity: 3,
      production_cost: 100,
      selling_price: 250,
    });

    await db.collection('financial_summaries').insertOne({
      company_id: user.companyId,
      timestamp: now,
      total_revenue: 1750,
      total_profit: 950,
      worker_payments: 300,
      active_workers: 1,
    });

    await db.collection('insights').insertOne({
      company_id: user.companyId,
      title: 'Long Insight',
      description: 'A'.repeat(120),
      created_at: now,
    });

    const paidRange = await DashboardService.getWorkerPaymentsPaid(
      scope,
      new Date(now.getTime() - 86400 * 1000),
      new Date(now.getTime() + 86400 * 1000)
    );
    expect(paidRange).toBe(300);

    const url1 = await DashboardService.generateExportFile(scope, 'business_trends');
    const url2 = await DashboardService.generateExportFile(scope, 'worker_management');
    const url3 = await DashboardService.generateExportFile(scope, 'salary_payments');
    const url4 = await DashboardService.generateExportFile(scope, 'complete_analytics');
    expect(url1).toContain('/media/exports/');
    expect(url2).toContain('/media/exports/');
    expect(url3).toContain('/media/exports/');
    expect(url4).toContain('/media/exports/');
  });
});

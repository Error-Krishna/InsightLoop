import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { createTestUser, getDatabase, clearDatabase } from './testHelper.js';

describe('AI Assistant Module Deep Command & Analytics Suite', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  it('processes export commands for all business entities', async () => {
    const user = await createTestUser();

    // 1. Export business trends
    const res1 = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Export business trends' });

    expect(res1.status).toBe(200);
    expect(res1.body.action).toBe('download');
    expect(res1.body.file_url).toContain('business_trends');

    // 2. Export workers
    const res2 = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'export staff' });

    expect(res2.status).toBe(200);
    expect(res2.body.action).toBe('download');
    expect(res2.body.file_url).toContain('worker_management');

    // 3. Export salary
    const res3 = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'export payroll' });

    expect(res3.status).toBe(200);
    expect(res3.body.action).toBe('download');
    expect(res3.body.file_url).toContain('salary_payments');

    // 4. Export full/complete
    const res4 = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'export complete' });

    expect(res4.status).toBe(200);
    expect(res4.body.action).toBe('download');
    expect(res4.body.file_url).toContain('complete_analytics');

    // 5. Bare export command asks for clarification
    const res5 = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'export' });

    expect(res5.status).toBe(200);
    expect(res5.body.action).toBe('message');
    expect(res5.body.content).toContain('specify what to export');
  });

  it('handles navigation shortcuts for dashboard, inventory, bills, workers', async () => {
    const user = await createTestUser();

    const checkNav = async (cmd: string, expectedUrl: string) => {
      const res = await request(app)
        .post('/api/v1/ai/command')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ command: cmd });
      expect(res.status).toBe(200);
      expect(res.body.action).toBe('navigate');
      expect(res.body.url).toBe(expectedUrl);
    };

    await checkNav('go to dashboard', '/dashboard');
    await checkNav('manage workers', '/workers');
    await checkNav('show bills', '/bills/pakka');
    await checkNav('check stock inventory', '/inventory/finished');
  });

  it('aggregates and displays revenue, profit, and worker analytics', async () => {
    const user = await createTestUser();
    const db = getDatabase();

    // Seed a confirmed bill and worker
    const today = new Date();
    await db.collection('bills').insertOne({
      company_id: user.companyId,
      bill_type: 'pakka',
      invoice_number: 'INV-AI-1',
      profit_confirmed: true,
      profit_confirmed_amount: 4000,
      profit_confirmed_at: today,
      products: [{ name: 'Silk Fabric', quantity: 50, rate: 200 }],
      payments: [{ amount: 10000, date: today.toISOString() }],
      grand_total: 10000,
      created_at: today,
    });

    const worker = await db.collection('workers').insertOne({
      company_id: user.companyId,
      name: 'Ramesh',
      role: 'Weaver',
      is_active: true,
    });

    await db.collection('pay_records').insertOne({
      company_id: user.companyId,
      worker_id: worker.insertedId.toString(),
      worker: worker.insertedId,
      units_produced: 25,
      rate_per_unit: 10,
      amount_paid: 250,
      paid: true,
      date: today,
    });

    await db.collection('material_assignments').insertOne({
      company_id: user.companyId,
      worker_id: worker.insertedId.toString(),
      worker: worker.insertedId,
      quantity: 10,
      price_per_unit: 5,
      created_at: today,
    });

    // 1. Show revenue
    const revRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'show revenue trends' });

    expect(revRes.status).toBe(200);
    expect(revRes.body.action).toBe('display');
    const revData = JSON.parse(revRes.body.content);
    expect(revData.type).toBe('revenue_trends');
    expect(revData.data.length).toBeGreaterThan(0);

    // 2. Show profit
    const profRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'what is profit margin' });

    expect(profRes.status).toBe(200);
    expect(profRes.body.action).toBe('display');
    const profData = JSON.parse(profRes.body.content);
    expect(profData.type).toBe('profit_analysis');
    expect(profData.data.length).toBeGreaterThan(0);

    // 3. Show worker productivity
    const workRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'show worker productivity' });

    expect(workRes.status).toBe(200);
    expect(workRes.body.action).toBe('display');
    const workData = JSON.parse(workRes.body.content);
    expect(workData.type).toBe('worker_performance');
    expect(workData.data[0].name).toBe('Ramesh');
    expect(workData.data[0].efficiency).toBeGreaterThan(0);

    // 4. Unknown query fallback
    const unknownRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'hello assistant' });

    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.action).toBe('message');
  });

  it('includes confirmed bills in revenue/profit trends, uses assignment produced_quantity for worker performance, and exports live complete analytics', async () => {
    const user = await createTestUser({ email: 'ai_bills@example.com' });
    const db = getDatabase();
    const today = new Date();

    const billRes = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        buyer: { name: 'AI Bill Buyer' },
        products: [{ name: 'Silk Suit', quantity: 6, rate: 1000, unit: 'pcs' }],
      })
      .expect(201);
    const billId = billRes.body.id as string;

    const rawRes = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'AI Yarn', unit: 'kg', quantity: 20, cost_price: 200 })
      .expect(201);

    const wRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Kailash Weaver', phone: '9000011111' })
      .expect(201);
    const workerId = wRes.body.id as string;

    const aRes = await request(app)
      .post(`/api/v1/workers/${workerId}/materials`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ bill_id: billId, raw_item_id: rawRes.body.id, material_name: 'Silk Suit', quantity: 6, raw_per_unit: 1, wage_amount: 1200 })
      .expect(201);
    await request(app)
      .post(`/api/v1/workers/materials/${aRes.body.id}/batches`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ quantity: 6 })
      .expect(201);
    await request(app)
      .put(`/api/v1/workers/materials/${aRes.body.id}/complete`)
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
      .send({ amount: 6000 })
      .expect(201);
    await request(app)
      .post(`/api/v1/bills/${billId}/confirm-profit`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({})
      .expect(200);

    // Revenue trends include confirmed bills
    const revRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Show revenue trends' })
      .expect(200);
    const revData = JSON.parse(revRes.body.content);
    expect(revData.data.length).toBe(1);
    expect(revData.data[0].revenue).toBe(6000);

    // Worker performance uses actual assignment produced_quantity (6), not pay_records.units_produced (1)
    const workRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Show worker productivity' })
      .expect(200);
    const workData = JSON.parse(workRes.body.content);
    expect(workData.data[0].name).toBe('Kailash Weaver');
    expect(workData.data[0].total_units).toBe(6);

    // Complete analytics export populates live summary row from confirmed bills and active workers
    const expAllRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Export complete analytics' })
      .expect(200);
    expect(expAllRes.body.file_url).toMatch(/^\/media\/exports\//);
    const csvRes = await request(app).get(expAllRes.body.file_url).expect(200);
    expect(csvRes.text).toContain('6000');

    // Business trends export also includes confirmed bill product lines
    const expBizRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Export business trends' })
      .expect(200);
    const bizCsv = await request(app).get(expBizRes.body.file_url).expect(200);
    expect(bizCsv.text).toContain('Silk Suit');
    expect(today).toBeInstanceOf(Date);
    expect(db).toBeDefined();
  });
});

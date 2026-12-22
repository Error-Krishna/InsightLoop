import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { setupTestDb, teardownTestDb, clearDatabase, createTestUser, app } from './testHelper.js';
import { getCollection } from '../src/db/mongo.js';

describe('Health, Contact, AI & Profile Integration Suite', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  it('verifies health endpoints (live and ready)', async () => {
    const liveRes = await request(app).get('/api/v1/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.status).toBe('ok');

    const readyRes = await request(app).get('/api/v1/health/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe('ready');
  });

  it('submits contact feedback and rejects disallowed HTTP methods', async () => {
    const contactRes = await request(app)
      .post('/api/v1/contact')
      .send({
        name: 'Anita Desai',
        email: 'anita@example.com',
        message: 'Interested in enterprise subscription for 50 factories.',
      });

    expect(contactRes.status).toBe(200);
    expect(contactRes.body.status).toBe('ok');

    // Method not allowed check
    const badMethodRes = await request(app).get('/api/v1/contact');
    expect(badMethodRes.status).toBe(405);
  });

  it('retrieves AI assistant config and executes an AI command', async () => {
    const user = await createTestUser();

    const configRes = await request(app)
      .get('/api/v1/ai/config')
      .set('Authorization', `Bearer ${user.token}`);

    expect(configRes.status).toBe(200);
    expect(configRes.body.websocket_path).toBe('/ws/ai-assistant/');

    const commandRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        command: 'Show me total revenue for this month',
      });

    expect(commandRes.status).toBe(200);
    expect(commandRes.body.action).toBeDefined();
  });

  it('generates dashboard CSV export via direct route and AI command, downloadable via /media/*', async () => {
    const user = await createTestUser();
    const billsCol = getCollection('bills');
    await billsCol.insertOne({
      company_id: user.companyId,
      bill_type: 'pakka',
      invoice_number: 'INV-MOD-1',
      profit_confirmed: true,
      profit_confirmed_amount: 7500,
      profit_confirmed_at: new Date(),
      products: [
        {
          name: 'Handmade Silk Saree',
          quantity: 5,
          rate: 2500,
        },
      ],
      payments: [{ amount: 12500, date: new Date().toISOString() }],
      created_at: new Date(),
    });

    // 1. Direct route export
    const directRes = await request(app)
      .get('/api/v1/dashboard/export/business_trends')
      .set('Authorization', `Bearer ${user.token}`);

    expect(directRes.status).toBe(200);
    expect(directRes.body.file_url).toMatch(/^\/media\/exports\//);

    // Download through /media/*
    const mediaRes = await request(app).get(directRes.body.file_url);
    expect(mediaRes.status).toBe(200);
    expect(mediaRes.headers['content-type']).toContain('text/csv');
    expect(mediaRes.text).toContain('Handmade Silk Saree');
    expect(mediaRes.text).toContain('Date,Product,Category,Quantity Sold');

    // 2. AI command export
    const aiCmdRes = await request(app)
      .post('/api/v1/ai/command')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ command: 'Export business trends report' });

    expect(aiCmdRes.status).toBe(200);
    expect(aiCmdRes.body.action).toBe('download');
    expect(aiCmdRes.body.file_url).toMatch(/^\/media\/exports\//);

    const aiMediaRes = await request(app).get(aiCmdRes.body.file_url);
    expect(aiMediaRes.status).toBe(200);
    expect(aiMediaRes.text).toContain('Handmade Silk Saree');
  });

  it('manages workspace settings and notifications under profile', async () => {
    const user = await createTestUser();

    // 1. Get settings
    const getRes = await request(app)
      .get('/api/v1/profile/settings')
      .set('Authorization', `Bearer ${user.token}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.workspace_settings).toBeDefined();

    // 2. Update settings
    const putRes = await request(app)
      .put('/api/v1/profile/settings')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        email_alerts: true,
        weekly_summary: true,
      });

    expect(putRes.status).toBe(200);
    expect(putRes.body.workspace_settings).toBeDefined();
  });
});

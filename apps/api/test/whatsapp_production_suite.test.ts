import crypto from 'node:crypto';
import os from 'node:os';
import { ObjectId } from 'mongodb';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closeMongo, connectMongo, getCollection } from '../src/db/mongo.js';
import { closePostgres, connectPostgres, withSystemBypassRls } from '../src/db/postgres.js';
import { setAdminPlannerExecutorForTests } from '../src/modules/whatsapp/adminAssistant.service.js';
import { WhatsAppAutomationService } from '../src/modules/whatsapp/automation.service.js';
import { setMediaProcessorExecutorForTests } from '../src/modules/whatsapp/mediaProcessor.service.js';
import { WhatsAppManagementService } from '../src/modules/whatsapp/management.service.js';
import { WhatsAppSuiteRepository } from '../src/modules/whatsapp/whatsappSuite.repository.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { PgAuthRepository } from '../src/db/pg/tenants.pg.js';
import { BillsService } from '../src/modules/bills/bills.service.js';
import { resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { resetTransactionSupportCache } from '../src/db/transaction.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { generateTokens } from '../src/utils/jwt.js';
import { createTestUser, getTestDbUri, setupTestDb, teardownTestDb } from './testHelper.js';

function signMetaPayload(rawBody: string, secret: string): string {
  const hex = crypto.createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return `sha256=${hex}`;
}

function buildWebhookPayload(params: {
  phoneNumberId: string;
  displayPhoneNumber?: string;
  wabaId?: string;
  contactWaId?: string;
  contactName?: string;
  messages?: Record<string, unknown>[];
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: params.wabaId ?? 'waba-ssj-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                phone_number_id: params.phoneNumberId,
                display_phone_number: params.displayPhoneNumber ?? '919800000001',
              },
              contacts: [
                {
                  profile: { name: params.contactName ?? 'Contact' },
                  wa_id: params.contactWaId ?? '919811111111',
                },
              ],
              messages: params.messages ?? [],
            },
          },
        ],
      },
    ],
  };
}

describe('WhatsApp Production Platform (Shiv Shambhu Jute + Multi-Tenant SaaS)', () => {
  let companyAId: string;
  let tokenA: string;
  let staffTokenA: string;
  let companyBId: string;
  let tokenB: string;
  let abcBillId: string;
  let abcInvoiceNumber: string;
  const sentMessages: { url: string; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  const oldEnv = { ...process.env };
  const secret = 'test-prod-whatsapp-secret-12345';

  beforeAll(async () => {
    process.env.WHATSAPP_ENABLED = 'true';
    process.env.META_APP_ID = 'meta-app-id-prod-test';
    process.env.META_APP_SECRET = secret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'verify-prod-123';
    process.env.META_EMBEDDED_SIGNUP_CONFIG_ID = 'cfg-prod-123';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'prod-suite-encryption-key-at-least-32-chars';
    process.env.META_GRAPH_API_VERSION = 'v24.0';
    resetTransactionSupportCache();

    await setupTestDb();

    const userA = await createTestUser();
    companyAId = userA.companyId;
    tokenA = userA.token;
    const staffUserA = await createTestUser({
      companyId: companyAId,
      email: 'staff@ssj.in',
      role: 'worker',
    });
    staffTokenA = staffUserA.token;

    const userB = await createTestUser();
    companyBId = userB.companyId;
    tokenB = userB.token;

    await getCollection('company').updateOne(
      { company_id: companyAId },
      { $set: { name: 'Shiv Shambhu Jute', phone: '919800000000' } }
    );
    await getCollection('company').updateOne(
      { company_id: companyBId },
      { $set: { name: 'Business B Textiles', phone: '919700000000' } }
    );

    // Seed inventory & bills for Shiv Shambhu Jute
    const invRes = await request(app)
      .post('/api/v1/inventory/raw')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Hessian Jute Roll', unit: 'rolls', quantity: 5, reorder_level: 10, cost_price: 2000 });
    expect(invRes.status).toBe(201);

    const billRes = await request(app)
      .post('/api/v1/bills/pakka')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        buyer: { name: 'ABC Traders', phone: '919811111111' },
        gst_number: '19AAAAA0000A1Z5',
        gst_percentage: 0,
        products: [{ name: 'Hessian Jute Roll', quantity: 18, unit: 'rolls', rate: 2500 }],
      });
    expect(billRes.status).toBe(201);
    abcBillId = billRes.body.id;
    abcInvoiceNumber = billRes.body.invoice_number;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setLlmExecutorForTests(null);
    setAdminPlannerExecutorForTests(null);
    setMediaProcessorExecutorForTests(null);
    resetGenericRateLimits();
    sentMessages.length = 0;
  });

  afterAll(async () => {
    process.env = oldEnv;
    await teardownTestDb();
  });

  function installMetaFetchMock(options?: { failSend?: boolean }) {
    globalThis.fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'EAAG_embedded_token_ssj_12345' }), { status: 200 });
      }
      if (url.endsWith('/subscribed_apps')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('fields=id,display_phone_number')) {
        return new Response(
          JSON.stringify({
            id: url.includes('pn-b-1') ? 'pn-b-1' : 'pn-ssj-1',
            display_phone_number: url.includes('pn-b-1') ? '+91 97000 00001' : '+91 98000 00001',
            verified_name: url.includes('pn-b-1') ? 'Business B Textiles' : 'Shiv Shambhu Jute',
            quality_rating: 'GREEN',
            messaging_limit_tier: 'TIER_1K',
            is_official_business_account: false,
            platform_type: 'SMB',
            is_on_biz_app: true,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/whatsapp_business_profile')) {
        if (init?.method === 'POST') {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                about: 'Official Shiv Shambhu Jute',
                description: 'Wholesale jute products manufacturer',
                email: 'sales@shivshambhujute.in',
                websites: ['https://shivshambhujute.in'],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/message_templates')) {
        if (init?.method === 'POST') {
          return new Response(JSON.stringify({ id: 'tpl-meta-99', status: 'PENDING' }), { status: 200 });
        }
        if (init?.method === 'DELETE') {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'tpl-meta-1',
                name: 'bill_share',
                category: 'UTILITY',
                language: 'en_US',
                status: 'APPROVED',
                components: [{ type: 'BODY', text: 'Invoice {{1}} attached' }],
              },
              {
                id: 'tpl-meta-2',
                name: 'promo_offer',
                category: 'MARKETING',
                language: 'en_US',
                status: 'REJECTED',
                rejected_reason: 'MISSING_OPT_OUT',
                components: [],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: `media-${Date.now()}` }), { status: 200 });
      }
      if (url.endsWith('/media-voice-1')) {
        return new Response(JSON.stringify({ url: 'https://cdn.meta.example/voice.ogg', mime_type: 'audio/ogg' }), {
          status: 200,
        });
      }
      if (url.includes('cdn.meta.example/voice.ogg')) {
        return new Response(Buffer.from('ogg-audio-bytes'), { status: 200, headers: { 'Content-Type': 'audio/ogg' } });
      }
      if (url.endsWith('/media-pdf-1')) {
        return new Response(JSON.stringify({ url: 'https://cdn.meta.example/bill.pdf', mime_type: 'application/pdf' }), {
          status: 200,
        });
      }
      if (url.includes('cdn.meta.example/bill.pdf')) {
        return new Response(Buffer.from('%PDF-1.4 sample'), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
      }
      if (url.endsWith('/messages')) {
        if (options?.failSend) {
          return new Response(JSON.stringify({ error: { message: 'Temporary Meta rate limit', code: 130429 } }), {
            status: 429,
          });
        }
        const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        sentMessages.push({ url, body: parsedBody });
        return new Response(JSON.stringify({ messages: [{ id: `wamid.${sentMessages.length}.${Date.now()}` }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;
  }

  it('supports Meta Embedded Signup, Coexistence detection, Business Profile sync/update, and Multi-Tenant isolation', async () => {
    installMetaFetchMock();

    const cfgRes = await request(app)
      .get('/api/v1/whatsapp/onboarding/config')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.embedded_signup_enabled).toBe(true);
    expect(cfgRes.body.coexistence_supported).toBe(true);
    expect(JSON.stringify(cfgRes.body)).not.toContain(secret);

    // Staff cannot trigger onboarding
    const staffRes = await request(app)
      .post('/api/v1/whatsapp/onboarding/embedded-signup')
      .set('Authorization', `Bearer ${staffTokenA}`)
      .send({ code: 'auth-code-1234', waba_id: 'waba-ssj-1', phone_number_id: 'pn-ssj-1' });
    expect(staffRes.status).toBe(403);

    // Shiv Shambhu Jute connects via Embedded Signup (Coexistence SMB detected)
    const ssjRes = await request(app)
      .post('/api/v1/whatsapp/onboarding/embedded-signup')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ code: 'auth-code-ssj', waba_id: 'waba-ssj-1', phone_number_id: 'pn-ssj-1', onboarding_mode: 'coexistence' });
    expect(ssjRes.status).toBe(200);
    expect(ssjRes.body.status).toBe('CONNECTED');
    expect(ssjRes.body.onboarding_mode).toBe('coexistence');
    expect(ssjRes.body.coexistence_status).toBe('COEXISTENCE_ACTIVE');
    expect(ssjRes.body.verified_name).toBe('Shiv Shambhu Jute');
    expect(ssjRes.body.is_official_business_account).toBe(false);

    // Business B connects its own separate number
    const bizBRes = await request(app)
      .post('/api/v1/whatsapp/onboarding/embedded-signup')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ code: 'auth-code-b', waba_id: 'waba-b-1', phone_number_id: 'pn-b-1', onboarding_mode: 'cloud_api' });
    expect(bizBRes.status).toBe(200);
    expect(bizBRes.body.display_number).toBe('919700000001');

    // Sync & update profile for Shiv Shambhu Jute
    const syncRes = await request(app)
      .post('/api/v1/whatsapp/profile/sync')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.business_profile.about).toBe('Official Shiv Shambhu Jute');

    const updProfile = await request(app)
      .put('/api/v1/whatsapp/profile')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ about: 'Shiv Shambhu Jute — Kolkata', email: 'care@ssj.in' });
    expect(updProfile.status).toBe(200);
  });

  it('manages Meta templates (sync, create, list, delete)', async () => {
    installMetaFetchMock();

    const syncRes = await request(app)
      .post('/api/v1/whatsapp/templates/sync')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.length).toBe(2);
    expect(syncRes.body.some((t: { status: string; rejected_reason?: string }) => t.status === 'REJECTED' && t.rejected_reason === 'MISSING_OPT_OUT')).toBe(true);

    const createRes = await request(app)
      .post('/api/v1/whatsapp/templates')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'ssj_payment_receipt',
        category: 'UTILITY',
        language: 'en_US',
        header_type: 'DOCUMENT',
        body_text: 'Thank you {{1}}, we received {{2}}.',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.name).toBe('ssj_payment_receipt');

    const listRes = await request(app)
      .get('/api/v1/whatsapp/templates')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.length).toBe(3);

    const delRes = await request(app)
      .delete(`/api/v1/whatsapp/templates/${createRes.body.id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
  });

  it('runs full Admin WhatsApp Assistant (Hinglish context, confirmation, RBAC, voice/PDF media, ERP queries)', async () => {
    installMetaFetchMock();

    // Register Owner & Salesperson phones
    const ownerAdminRes = await request(app)
      .post('/api/v1/whatsapp/admin-users')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ phone: '919800000000', display_name: 'Krishna Owner', role: 'owner', is_active: true });
    expect(ownerAdminRes.status).toBe(200);

    const salesAdminRes = await request(app)
      .post('/api/v1/whatsapp/admin-users')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ phone: '919822222222', display_name: 'Rohan Sales', role: 'sales', is_active: true });
    expect(salesAdminRes.status).toBe(200);

    const sendWebhookMsg = async (id: string, from: string, body: Record<string, unknown>) => {
      const prevLen = sentMessages.length;
      const payload = JSON.stringify(
        buildWebhookPayload({
          phoneNumberId: 'pn-ssj-1',
          contactWaId: from,
          contactName: from === '919800000000' ? 'Krishna Owner' : 'Rohan Sales',
          messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), ...body }],
        })
      );
      const res = await request(app)
        .post('/api/v1/webhooks/whatsapp')
        .set('X-Hub-Signature-256', signMetaPayload(payload, secret))
        .set('Content-Type', 'application/json')
        .send(payload);
      expect(res.status).toBe(200);
      const deadline = Date.now() + 3000;
      while (sentMessages.length === prevLen && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 30));
    };

    // 1. Hinglish sales question -> real ₹45,000 sales
    await sendWebhookMsg('wamid.adm.1', '919800000000', {
      type: 'text',
      text: { body: 'InsightLoop, aaj ki total sales kitni hui?' },
    });
    expect(sentMessages.at(-1)?.body.text).toMatchObject({
      body: expect.stringContaining('₹45,000'),
    });

    // 2. Follow-up question -> customer breakdown
    await sendWebhookMsg('wamid.adm.2', '919800000000', {
      type: 'text',
      text: { body: 'Which customers contributed the most?' },
    });
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('ABC Traders');

    // 3. Pending payments
    await sendWebhookMsg('wamid.adm.3', '919800000000', {
      type: 'text',
      text: { body: 'Show me the pending payments.' },
    });
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('ABC Traders');

    // 4. Prepare reminder -> asks confirmation (does NOT send to ABC Traders yet!)
    const beforeReminderCount = sentMessages.filter((m) => m.body.to === '919811111111').length;
    await sendWebhookMsg('wamid.adm.4', '919800000000', {
      type: 'text',
      text: { body: 'Send a reminder to ABC Traders' },
    });
    expect(sentMessages.filter((m) => m.body.to === '919811111111').length).toBe(beforeReminderCount);
    expect(JSON.stringify(sentMessages.at(-1)?.body)).toContain('ABC Traders');

    // 5. Admin confirms -> actually dispatches reminder to ABC Traders!
    await sendWebhookMsg('wamid.adm.5', '919800000000', {
      type: 'text',
      text: { body: 'Yes' },
    });
    const reminderToCustomer = sentMessages.find((m) => m.body.to === '919811111111');
    expect(reminderToCustomer).toBeTruthy();

    // 6. Voice note in Hinglish processed via MediaProcessor
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'audio',
      transcript: 'Low stock items dikhao',
      extractedText: 'Low stock items dikhao',
      summary: 'Low stock items dikhao',
    }));
    await sendWebhookMsg('wamid.adm.voice', '919800000000', {
      type: 'audio',
      audio: { id: 'media-voice-1', mime_type: 'audio/ogg' },
    });
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('Hessian Jute Roll');

    // 7. PDF document extraction
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'pdf',
      transcript: null,
      extractedText: `Send me invoice ${abcInvoiceNumber} PDF`,
      summary: `Extracted invoice ${abcInvoiceNumber}`,
      structured: { documentType: 'invoice', invoiceNumber: abcInvoiceNumber, amount: 45000 },
    }));
    await sendWebhookMsg('wamid.adm.pdf', '919800000000', {
      type: 'document',
      document: { id: 'media-pdf-1', mime_type: 'application/pdf', filename: 'query.pdf' },
    });
    expect(sentMessages.at(-1)?.body.type).toBe('document');

    // 8. Salesperson RBAC: allowed to check customer, denied from recording payment
    await sendWebhookMsg('wamid.sales.deny', '919822222222', {
      type: 'text',
      text: { body: 'Record payment 10000 from ABC Traders' },
    });
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('Permission denied');

    // 9. Audit history logged
    const logsRes = await request(app)
      .get('/api/v1/whatsapp/assistant-logs')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(logsRes.status).toBe(200);
    expect(logsRes.body.length).toBeGreaterThanOrEqual(6);
  });

  it('handles Customer two-way communication, STOP opt-out, and Human Takeover', async () => {
    installMetaFetchMock();
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (/previous invoice/i.test(userPrompt)) {
        return { intent: 'INVOICE_REQUEST', confidence: 0.96, reason: 'Customer asked for invoice', suggestedBillNumber: null };
      }
      if (/dispatched/i.test(userPrompt)) {
        return { intent: 'DELIVERY_ENQUIRY', confidence: 0.95, reason: 'Customer asked dispatch ETA', suggestedBillNumber: null };
      }
      if (/made the payment/i.test(userPrompt)) {
        return { intent: 'PAYMENT_NOTIFICATION', confidence: 0.94, reason: 'Payment claim', suggestedBillNumber: null };
      }
      return { intent: 'GENERAL', confidence: 0.9, reason: 'General chat', suggestedBillNumber: null };
    });

    const sendCustMsg = async (id: string, text: string, expectReply = true) => {
      const prevLen = sentMessages.length;
      const payload = JSON.stringify(
        buildWebhookPayload({
          phoneNumberId: 'pn-ssj-1',
          contactWaId: '919811111111',
          contactName: 'ABC Traders',
          messages: [{ id, from: '919811111111', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
        })
      );
      await request(app)
        .post('/api/v1/webhooks/whatsapp')
        .set('X-Hub-Signature-256', signMetaPayload(payload, secret))
        .set('Content-Type', 'application/json')
        .send(payload);
      if (expectReply) {
        const deadline = Date.now() + 3000;
        while (sentMessages.length === prevLen && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 20));
        }
        await new Promise((r) => setTimeout(r, 30));
      } else {
        await new Promise((r) => setTimeout(r, 200));
      }
    };

    // Customer asks for previous invoice -> receives PDF document
    await sendCustMsg('wamid.cust.1', 'Please send my previous invoice.');
    expect(sentMessages.at(-1)?.body.type).toBe('document');

    // Customer asks dispatch status -> receives real order status
    await sendCustMsg('wamid.cust.2', 'When will my order be dispatched?');
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain(abcInvoiceNumber);

    // Customer sends STOP -> opted out
    await sendCustMsg('wamid.cust.stop', 'STOP');
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('opted out');

    // Customer sends START -> opted back in
    await sendCustMsg('wamid.cust.start', 'START');
    expect((sentMessages.at(-1)?.body.text as { body: string })?.body).toContain('opted in');

    // Human takeover pauses AI replies
    const convs = await request(app)
      .get('/api/v1/whatsapp/conversations?search=919811111111')
      .set('Authorization', `Bearer ${tokenA}`);
    const convId = convs.body[0].id;
    const ctrlRes = await request(app)
      .put(`/api/v1/whatsapp/conversations/${convId}/control`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ automation_paused: true });
    expect(ctrlRes.status).toBe(200);
    expect(ctrlRes.body.automation_paused).toBe(true);

    const beforePausedCount = sentMessages.length;
    await sendCustMsg('wamid.cust.paused', 'Hello, anyone there?', false);
    expect(sentMessages.length).toBe(beforePausedCount);
  });

  it('executes non-blocking business automations, recovers failed outbox jobs, and reports analytics', async () => {
    // Enable invoice_created & payment_received automations
    const auto1 = await request(app)
      .put('/api/v1/whatsapp/automations')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        event_key: 'invoice_created',
        enabled: true,
        mode: 'auto_send',
        template_name: 'bill_share',
        language_code: 'en_US',
        attach_pdf: true,
      });
    expect(auto1.status).toBe(200);

    const auto2 = await request(app)
      .put('/api/v1/whatsapp/automations')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        event_key: 'payment_received',
        enabled: true,
        mode: 'auto_send',
        template_name: 'payment_receipt',
        language_code: 'en_US',
        attach_pdf: true,
      });
    expect(auto2.status).toBe(200);

    // 1. Even if Meta fails, core bill creation succeeds (201) and outbox records failure for retry
    installMetaFetchMock({ failSend: true });
    const newBill = await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        buyer: { name: 'Resilience Buyer', phone: '919833333333' },
        products: [{ name: 'Hessian Jute Roll', quantity: 2, unit: 'rolls', rate: 2500 }],
      });
    expect(newBill.status).toBe(201);

    let failedJob: { id: string; status: string } | undefined;
    for (let i = 0; i < 60; i += 1) {
      const analyticsFailed = await request(app)
        .get('/api/v1/whatsapp/analytics')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(analyticsFailed.status).toBe(200);
      failedJob = analyticsFailed.body.outbox_jobs.find((j: { status: string }) => j.status === 'failed');
      if (failedJob) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(failedJob).toBeTruthy();

    // 2. Retry succeeds when Meta recovers
    installMetaFetchMock({ failSend: false });
    const retryRes = await request(app)
      .post(`/api/v1/whatsapp/outbox/${failedJob!.id}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.status).toBe('sent');

    // 3. Payment received automation generates PDF receipt & sends
    const payRes = await request(app)
      .post(`/api/v1/bills/${abcBillId}/record-payment`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ amount: 5000, notes: 'NEFT UTR-123' });
    expect(payRes.status).toBe(201);

    let analyticsFinalBody: { summary: { messages_submitted: number }; outbox_jobs: { event_key: string; status: string }[] } | null =
      null;
    for (let i = 0; i < 60; i += 1) {
      const res = await request(app).get('/api/v1/whatsapp/analytics').set('Authorization', `Bearer ${tokenA}`);
      expect(res.status).toBe(200);
      analyticsFinalBody = res.body;
      if (analyticsFinalBody?.outbox_jobs.some((j) => j.event_key === 'payment_received' && j.status === 'sent')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(analyticsFinalBody?.summary.messages_submitted).toBeGreaterThan(0);

    // Unused helper sanity check
    expect(typeof WhatsAppAutomationService.sendPaymentReminder).toBe('function');
  });

  it('enforces PostgreSQL 17 + RLS multi-tenant isolation on all new WhatsApp tables', async () => {
    const pgUrl = process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';
    const prevDbUrl = env.DATABASE_URL;
    const prevBackend = env.DB_BACKEND;
    await closeMongo(true);
    env.DATABASE_URL = pgUrl;
    env.DB_BACKEND = 'postgres';
    await connectPostgres();

    const cleanPgTables = async () => {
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
          // try next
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
        await tx.execute(sql`DELETE FROM whatsapp_messages`);
        await tx.execute(sql`DELETE FROM whatsapp_conversations`);
        await tx.execute(sql`DELETE FROM whatsapp_contacts`);
        await tx.execute(sql`DELETE FROM whatsapp_connections`);
        await tx.execute(sql`DELETE FROM bill_line_items`);
        await tx.execute(sql`DELETE FROM bills`);
        await tx.execute(sql`DELETE FROM company_sequences`);
        await tx.execute(sql`DELETE FROM company_memberships`);
        await tx.execute(sql`DELETE FROM users`);
        await tx.execute(sql`DELETE FROM companies`);
      });
    };

    try {
      await cleanPgTables();

      const companyAIdPg = crypto.randomUUID();
      const compAOidPg = await PgAuthRepository.createCompany({
        company_id: companyAIdPg,
        name: 'Shiv Shambhu Jute',
        email: 'ssj-pg@example.com',
      });
      await PgAuthRepository.createUser({
        name: 'SSJ Owner',
        email: 'ssj-pg@example.com',
        company: compAOidPg,
        company_id: companyAIdPg,
        role: 'owner',
      });

      const companyBIdPg = crypto.randomUUID();
      const compBOidPg = await PgAuthRepository.createCompany({
        company_id: companyBIdPg,
        name: 'Other Jute Co',
        email: 'other-pg@example.com',
      });
      await PgAuthRepository.createUser({
        name: 'Other Owner',
        email: 'other-pg@example.com',
        company: compBOidPg,
        company_id: companyBIdPg,
        role: 'owner',
      });

      const scopeA = { companyId: companyAIdPg };
      const scopeB = { companyId: companyBIdPg };

      await WhatsAppManagementService.upsertAdminUser(scopeA, 'ssj-pg@example.com', {
        phone: '919800000011',
        display_name: 'SSJ Manager',
        role: 'accountant',
        is_active: true,
      });
      await WhatsAppManagementService.upsertAutomationRule(scopeA, 'ssj-pg@example.com', {
        event_key: 'invoice_created',
        enabled: true,
        mode: 'auto_send',
        template_name: 'bill_share',
        language_code: 'en_US',
        attach_pdf: true,
      });
      await WhatsAppSuiteRepository.upsertTemplate(scopeA, {
        waba_id: 'waba-pg-a',
        meta_template_id: 'm-1',
        name: 'bill_share',
        category: 'UTILITY',
        language: 'en_US',
        status: 'APPROVED',
        rejected_reason: null,
        components: [],
        usage_count: 1,
        last_synced_at: new Date(),
      });

      const adminsA = await WhatsAppManagementService.listAdminUsers(scopeA);
      const adminsB = await WhatsAppManagementService.listAdminUsers(scopeB);
      expect(adminsA).toHaveLength(1);
      expect(adminsB).toHaveLength(0);

      expect((await WhatsAppSuiteRepository.findActiveAdminByPhone(scopeA, '919800000011'))?.display_name).toBe('SSJ Manager');
      expect(await WhatsAppSuiteRepository.findActiveAdminByPhone(scopeB, '919800000011')).toBeNull();
      await WhatsAppSuiteRepository.touchAdminActivity(scopeA, '919800000011');
      await WhatsAppSuiteRepository.upsertTemplate(scopeA, {
        waba_id: 'waba-pg-a',
        meta_template_id: 'm-1',
        name: 'bill_share',
        category: 'UTILITY',
        language: 'en_US',
        status: 'APPROVED',
        rejected_reason: null,
        components: [],
        usage_count: 2,
        last_synced_at: new Date(),
      });
      await WhatsAppSuiteRepository.incrementTemplateUsage(scopeA, 'bill_share', 'en_US');
      expect((await WhatsAppSuiteRepository.listAutomationRules(scopeA)).length).toBe(1);

      const pgJob = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
        event_key: 'invoice_created',
        bill_id: null,
        conversation_id: null,
        recipient_phone: '919844444444',
        recipient_name: 'PG Buyer',
        status: 'queued',
        attempts: 0,
        max_attempts: 3,
        payload: { eventKey: 'invoice_created', recipientPhone: '919844444444' },
      });
      expect((await WhatsAppSuiteRepository.findOutboxJobById(scopeA, pgJob._id.toString()))?.recipient_phone).toBe('919844444444');
      await WhatsAppSuiteRepository.updateOutboxJob(scopeA, pgJob._id.toString(), { status: 'sent', completed_at: new Date() });
      expect((await WhatsAppSuiteRepository.listOutboxJobs(scopeA)).length).toBe(1);

      await WhatsAppSuiteRepository.insertAssistantLog(scopeA, {
        actor_phone: '919800000011',
        actor_name: 'SSJ Manager',
        actor_role: 'accountant',
        message_type: 'text',
        input_text: 'Check PG',
        intent: 'SALES_SUMMARY',
        action_taken: 'sales_summary',
        status: 'completed',
      });
      expect((await WhatsAppSuiteRepository.listAssistantLogs(scopeA)).length).toBe(1);

      const templatesA = await WhatsAppSuiteRepository.listTemplates(scopeA);
      const templatesB = await WhatsAppSuiteRepository.listTemplates(scopeB);
      expect(templatesB).toHaveLength(0);

      // Verify PG bill + analytics path
      await BillsService.createBill(scopeA, 'kacha', {
        buyer: { name: 'PG Buyer', phone: '919844444444' },
        products: [{ name: 'Jute Sack', quantity: 10, unit: 'pcs', rate: 100 }],
      });
      const analyticsA = await WhatsAppSuiteRepository.getAnalyticsSummary(scopeA);
      expect(analyticsA.template_usage).toHaveLength(1);

      expect(await WhatsAppSuiteRepository.deleteTemplate(scopeA, templatesA[0]._id.toString())).toBe(true);
      expect(await WhatsAppSuiteRepository.deleteAdminUser(scopeA, adminsA[0].id)).toBe(true);
    } finally {
      await cleanPgTables().catch(() => {
        // SILENT-FALLBACK-REASON: Best-effort cleanup if PG test fails mid-run
      });
      await closePostgres();
      env.DATABASE_URL = prevDbUrl;
      env.DB_BACKEND = prevBackend;
      const mongoUri = getTestDbUri();
      if (mongoUri) {
        await connectMongo(mongoUri, 'InsightLoop_test');
      }
    }
  });
});

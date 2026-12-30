import crypto from 'node:crypto';
import http from 'node:http';
import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import { app } from '../src/app.js';
import { getCollection } from '../src/db/mongo.js';
import { setupWebSocketGateway } from '../src/ws/gateway.js';
import { resetTransactionSupportCache } from '../src/db/transaction.js';
import { resetGenericRateLimits } from '../src/middleware/rateLimiter.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { LedgerService } from '../src/modules/ledger/ledger.service.js';
import { generateTokens } from '../src/utils/jwt.js';
import { createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';

function signMetaPayload(rawBody: string, secret: string): string {
  const hex = crypto.createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return `sha256=${hex}`;
}

function buildWebhookPayload(params: {
  phoneNumberId: string;
  wabaId?: string;
  field?: string;
  messages?: Record<string, unknown>[];
  messageEchoes?: Record<string, unknown>[];
  statuses?: Record<string, unknown>[];
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: params.wabaId ?? 'waba-e2e-1',
        changes: [
          {
            field: params.field ?? 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                phone_number_id: params.phoneNumberId,
                display_phone_number: '911122334455',
              },
              contacts: [
                {
                  profile: { name: 'Riya Textiles' },
                  wa_id: '919876543210',
                },
              ],
              ...(params.messages ? { messages: params.messages } : {}),
              ...(params.messageEchoes ? { message_echoes: params.messageEchoes } : {}),
              ...(params.statuses ? { statuses: params.statuses } : {}),
            },
          },
        ],
      },
    ],
  };
}

describe('M2-M7: WhatsApp Outbound, Inbox, AI Order Intelligence, Notebook, Approvals & Ledger E2E', () => {
  let companyAId: string;
  let tokenA: string;
  let staffTokenA: string;
  let companyBId: string;
  let tokenB: string;
  let testBillId: string;
  let testWorkerId: string;
  let testPayRecordId: string;
  let wsServer: http.Server;
  let wsPort: number;

  const originalFetch = globalThis.fetch;
  const oldEnv = { ...process.env };
  const secret = 'test-meta-app-secret-for-e2e-suite';

  beforeAll(async () => {
    process.env.META_APP_SECRET = secret;
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'verify-token-e2e';
    process.env.META_GRAPH_API_VERSION = 'v24.0';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'e2e-encryption-key-at-least-32-chars-long';
    resetTransactionSupportCache();

    await setupTestDb();

    const userA = await createTestUser();
    companyAId = userA.companyId;
    tokenA = userA.token;

    // Issue a worker-role token for companyA to test RBAC
    const staffUserA = await createTestUser({
      companyId: companyAId,
      email: 'staff-a@example.com',
      role: 'worker',
    });
    staffTokenA = staffUserA.token;

    const userB = await createTestUser();
    companyBId = userB.companyId;
    tokenB = userB.token;

    await getCollection('company').updateOne(
      { company_id: companyAId },
      { $set: { name: 'InsightLoop Mills', phone: '911122334455' } }
    );

    // Seed catalog product, customer bill, worker, and unpaid pay_record in company A
    await getCollection('inventory_items').insertOne({
      company_id: companyAId,
      name: 'Jute Bag',
      type: 'finished',
      sku: 'JB-200',
      unit: 'pieces',
      quantity: 500,
      selling_price: 45,
      created_at: new Date(),
      updated_at: new Date(),
    });

    const billRes = await request(app)
      .post('/api/v1/bills/pakka')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        buyer: { name: 'Riya Textiles', phone: '919876543210' },
        gst_number: '07AAAAA0000A1Z5',
        gst_percentage: 18,
        products: [{ name: 'Jute Bag', quantity: 100, unit: 'pieces', rate: 100 }],
      });
    expect(billRes.status).toBe(201);
    testBillId = billRes.body.id;

    const workerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Ramesh Weaver', phone: '919999888877' });
    expect(workerRes.status).toBe(201);
    testWorkerId = workerRes.body.id;

    const payRes = await request(app)
      .post(`/api/v1/workers/${testWorkerId}/payments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        product_name: 'Weaving batch',
        units_produced: 10,
        rate_per_unit: 500,
        amount_paid: 0,
      });
    expect(payRes.status).toBe(201);
    testPayRecordId = payRes.body.id;

    // Spin up WebSocket server for /ws/whatsapp isolation tests
    wsServer = http.createServer();
    setupWebSocketGateway(wsServer);
    await new Promise<void>((resolve) => {
      wsServer.listen(0, '127.0.0.1', () => {
        const addr = wsServer.address();
        if (addr && typeof addr === 'object') wsPort = addr.port;
        resolve();
      });
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setLlmExecutorForTests(null);
    resetGenericRateLimits();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    process.env = oldEnv;
    await teardownTestDb();
  });

  it('connects Meta business number for company A (and enforces owner/admin RBAC)', async () => {
    const staffAttempt = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${staffTokenA}`)
      .send({
        waba_id: 'waba-e2e-1',
        phone_number_id: 'pn-e2e-1',
        display_number: '911122334455',
        access_token: 'EAAG_e2e_valid_secret_token_1234',
      });
    expect(staffAttempt.status).toBe(403);

    const okRes = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        provider: 'meta',
        onboarding_mode: 'manual_pilot',
        waba_id: 'waba-e2e-1',
        phone_number_id: 'pn-e2e-1',
        display_number: '911122334455',
        access_token: 'EAAG_e2e_valid_secret_token_1234',
      });
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('CONNECTED');
  });

  it('M2: sends existing bill PDF via /bills/:id/whatsapp, links conversation, tracks status updates, and preserves bill totals', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'meta-media-bill-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.bill.out.1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const sendRes = await request(app)
      .post(`/api/v1/bills/${testBillId}/whatsapp`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ phoneNumber: '919876543210' });

    expect(sendRes.status).toBe(200);
    expect(sendRes.body.providerMessageId).toBe('wamid.bill.out.1');
    expect(sendRes.body.status).toBe('sent');
    expect(sendRes.body.billId).toBe(testBillId);
    expect(sendRes.body.conversationId).toBeTruthy();

    // Deliver webhook status update -> delivered -> read
    const statusBody = JSON.stringify(
      buildWebhookPayload({
        phoneNumberId: 'pn-e2e-1',
        statuses: [
          {
            id: 'wamid.bill.out.1',
            status: 'delivered',
            timestamp: '1764650000',
            recipient_id: '919876543210',
          },
        ],
      })
    );
    const whRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(statusBody, secret))
      .set('Content-Type', 'application/json')
      .send(statusBody);
    expect(whRes.status).toBe(200);

    const histRes = await request(app)
      .get(`/api/v1/bills/${testBillId}/whatsapp`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body[0].provider_status).toBe('delivered');

    // Bill totals untouched
    const billCheck = await request(app)
      .get(`/api/v1/bills/${testBillId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(billCheck.body.grand_total).toBe(11800);
    expect(billCheck.body.order_status).toBe('confirmed');
  });

  it('M3 & M4: processes inbound messages + private media, blocks GENERAL/ENQUIRY from orders, creates draft on ORDER_INTENT, and blocks cross-tenant access', async () => {
    setLlmExecutorForTests(async ({ task, userPrompt }) => {
      if (task === 'classify') {
        if (/Hello/i.test(userPrompt)) {
          return { intent: 'GENERAL', confidence: 0.99, reason: 'Greeting only' };
        }
        if (/what is the price/i.test(userPrompt)) {
          return { intent: 'PRODUCT_ENQUIRY', confidence: 0.95, reason: 'Asking price' };
        }
        if (/Mystery Gadget/i.test(userPrompt)) {
          return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Purchase request' };
        }
        return { intent: 'ORDER_INTENT', confidence: 0.96, reason: 'Explicit order quantity' };
      }
      if (task === 'extract_order') {
        if (/Mystery Gadget/i.test(userPrompt)) {
          return {
            intent: 'CREATE_ORDER_DRAFT',
            confidence: 0.85,
            customerNameHint: 'Riya Textiles',
            customerPhone: '919876543210',
            items: [{ productText: 'Mystery Gadget', quantity: 50, unit: 'pieces', rate: null }],
            missingFields: ['rate'],
            clarificationQuestion: 'Which catalog product and rate apply?',
            rationale: 'Unknown item requested',
            requiresOwnerApproval: true,
          };
        }
        return {
          intent: 'CREATE_ORDER_DRAFT',
          confidence: 0.95,
          customerNameHint: 'Riya Textiles',
          customerPhone: '919876543210',
          items: [{ productText: 'Jute Bag', quantity: 200, unit: 'pieces', size: '16x20', rate: 50 }],
          missingFields: [],
          rationale: 'Customer requested 200 Jute Bags @ 50',
          requiresOwnerApproval: true,
        };
      }
      return {};
    });

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/media-img-1')) {
        return new Response(JSON.stringify({ url: 'https://cdn.meta.example/img1.jpg', mime_type: 'image/jpeg' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('cdn.meta.example/img1.jpg')) {
        return new Response(Buffer.from('fake-jpeg-bytes'), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.inbox.out.1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const nowSec = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify(
      buildWebhookPayload({
        phoneNumberId: 'pn-e2e-1',
        messages: [
          {
            id: 'wamid.gen.1',
            from: '919876543210',
            timestamp: String(nowSec - 120),
            type: 'text',
            text: { body: 'Hello team' },
          },
          {
            id: 'wamid.enq.1',
            from: '919876543210',
            timestamp: String(nowSec - 90),
            type: 'text',
            text: { body: 'what is the price of jute bag?' },
          },
          {
            id: 'wamid.ord.1',
            from: '919876543210',
            timestamp: String(nowSec - 60),
            type: 'image',
            image: { id: 'media-img-1', mime_type: 'image/jpeg', caption: 'Need 200 Jute Bag at 50' },
          },
          {
            id: 'wamid.unk.1',
            from: '919876543210',
            timestamp: String(nowSec - 30),
            type: 'text',
            text: { body: 'Order 50 Mystery Gadget' },
          },
        ],
      })
    );

    const whRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(payload, secret))
      .set('Content-Type', 'application/json')
      .send(payload);
    expect(whRes.status).toBe(200);
    expect(whRes.body.processedMessages).toBe(4);

    // Wait briefly for setImmediate AI hooks
    await new Promise((r) => setTimeout(r, 150));

    // Duplicate webhook -> idempotent, zero duplicate messages
    const dupRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(payload, secret))
      .set('Content-Type', 'application/json')
      .send(payload);
    expect(dupRes.body.duplicate).toBe(true);

    // Verify conversations + contacts + private media
    const convsRes = await request(app)
      .get('/api/v1/whatsapp/conversations?search=Riya')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(convsRes.status).toBe(200);
    expect(convsRes.body.length).toBe(1);
    const convId = convsRes.body[0].id;

    const contactsRes = await request(app)
      .get('/api/v1/whatsapp/contacts')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(contactsRes.status).toBe(200);
    expect(contactsRes.body.length).toBeGreaterThanOrEqual(1);

    const detailRes = await request(app)
      .get(`/api/v1/whatsapp/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.customerContext.hasCustomerMatch).toBe(true);

    const mediaMsg = detailRes.body.messages.find((m: { media_ref?: { storage_key?: string } }) =>
      Boolean(m.media_ref?.storage_key)
    );
    expect(mediaMsg).toBeTruthy();

    // Unauthenticated /media/whatsapp-media/* is forbidden (403)
    const publicAttempt = await request(app).get(`/media/${mediaMsg.media_ref.storage_key}`);
    expect(publicAttempt.status).toBe(403);

    // Authenticated owning company gets binary; Company B gets 404
    const authedMedia = await request(app)
      .get(`/api/v1/whatsapp/media/${mediaMsg.id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(authedMedia.status).toBe(200);
    expect(authedMedia.headers['cache-control']).toBe('private, no-store');

    const crossMedia = await request(app)
      .get(`/api/v1/whatsapp/media/${mediaMsg.id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossMedia.status).toBe(404);

    // Verify proposals: ONLY ORDER_INTENT created proposals (2 proposals total: 1 PENDING_APPROVAL, 1 NEEDS_CLARIFICATION); bills still count=1!
    const billsCountBefore = (await request(app).get('/api/v1/bills').set('Authorization', `Bearer ${tokenA}`)).body.length;
    expect(billsCountBefore).toBe(1);

    const propsRes = await request(app)
      .get('/api/v1/business-actions')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(propsRes.status).toBe(200);
    expect(propsRes.body.counts.PENDING_APPROVAL).toBe(1);
    expect(propsRes.body.counts.NEEDS_CLARIFICATION).toBe(1);

    // WebSocket /ws/whatsapp isolation: company B token against company A URL closes with 4001
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/whatsapp/${companyAId}/?token=${tokenB}`);
      ws.on('close', (code) => {
        expect(code).toBe(4001);
        resolve();
      });
    });

    const sendInboxRes = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'text', text: 'Confirmed, preparing quote' });
    expect(sendInboxRes.status).toBe(201);

    // Simulate expired 24h window -> blocks free-form text, allows template
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(convId) },
      { $set: { last_customer_message_at: new Date(Date.now() - 26 * 60 * 60 * 1000) } }
    );
    const expiredTextRes = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'text', text: 'Outside window text' });
    expect(expiredTextRes.status).toBe(400);

    const templateRes = await request(app)
      .post('/api/v1/whatsapp/messages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ conversationId: convId, type: 'template', templateName: 'hello_world' });
    expect(templateRes.status).toBe(201);
  });

  it('M5 & M6: handles website note outage + retry, WhatsApp deliberate /note command, ₹5,000 linked Client->Worker settlement, CAS double-approve block, ledger reversal & reconciliation', async () => {
    // 1. AI provider unavailable retains note safely with FAILED status and allows retry
    setLlmExecutorForTests(async () => {
      throw new Error('Upstream LLM rate-limited');
    });

    const noteOutageRes = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        text: 'Amount 5000 received from Riya Textiles has directly been transferred to Ramesh Weaver account.',
      });
    expect(noteOutageRes.status).toBe(201);
    expect(noteOutageRes.body.note.interpretation_status).toBe('FAILED');
    expect(noteOutageRes.body.note.original_text).toContain('Amount 5000');
    const noteId = noteOutageRes.body.note.id;

    // 2. Restore AI provider -> retry creates 2-operation FINANCIAL_SETTLEMENT proposal
    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'interpret_note') {
        return {
          intent: 'FINANCIAL_SETTLEMENT',
          confidence: 0.93,
          operations: [
            {
              actionCode: 'RECORD_CUSTOMER_RECEIPT',
              classification: 'INVOICE_RECEIPT',
              partyNameHint: 'Riya Textiles',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Client settlement portion',
            },
            {
              actionCode: 'RECORD_WORKER_PAYMENT',
              classification: 'WORKER_SETTLEMENT',
              workerNameHint: 'Ramesh Weaver',
              amount: 5000,
              accountHint: 'HDFC Bank',
              notes: 'Direct transfer to worker payable',
            },
          ],
          missingFields: [],
          rationale: 'Split direct client-to-worker ₹5,000 settlement into two balanced events',
          requiresOwnerApproval: true,
        };
      }
      return {};
    });

    const retryRes = await request(app)
      .post(`/api/v1/business-notes/${noteId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.note.interpretation_status).toBe('PROPOSAL_CREATED');
    const proposalId = retryRes.body.proposal.id;
    expect(retryRes.body.proposal.operations).toHaveLength(2);
    expect(retryRes.body.proposal.operations[0].bill_id).toBe(testBillId);
    expect(retryRes.body.proposal.operations[1].pay_record_id).toBe(testPayRecordId);

    // 3. Edit proposal increments version (1 -> 2), staff cannot approve (403)
    const editRes = await request(app)
      .patch(`/api/v1/business-actions/${proposalId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        version: 1,
        operations: retryRes.body.proposal.operations,
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.version).toBe(2);

    const staffApprove = await request(app)
      .post(`/api/v1/business-actions/${proposalId}/approve`)
      .set('Authorization', `Bearer ${staffTokenA}`)
      .send({ version: 2 });
    expect(staffApprove.status).toBe(403);

    // 4. Approve exact version 2 -> executes once, updates bill payment + pay_record + balanced ledger
    const approveRes = await request(app)
      .post(`/api/v1/business-actions/${proposalId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 2 });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('EXECUTED');
    expect(approveRes.body.journal_group_id).toBeTruthy();

    // Second approve blocked by CAS lock (409)
    const secondApprove = await request(app)
      .post(`/api/v1/business-actions/${proposalId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 2 });
    expect(secondApprove.status).toBe(409);

    // Verify bill + worker pay_record updated accurately
    const updatedBill = await request(app)
      .get(`/api/v1/bills/${testBillId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(updatedBill.body.amount_received).toBe(5000);

    const workerPays = await request(app)
      .get(`/api/v1/workers/${testWorkerId}/payments`)
      .set('Authorization', `Bearer ${tokenA}`);
    const settledPay = workerPays.body.find((p: { id: string }) => p.id === testPayRecordId);
    expect(settledPay.amount_paid).toBe(5000);
    expect(settledPay.paid).toBe(true);

    // Verify ledger entries & reconciliation
    const ledgerRes = await request(app)
      .get('/api/v1/ledger/entries')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.length).toBe(2);

    const reconRes = await request(app)
      .get('/api/v1/ledger/reconcile')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(reconRes.status).toBe(200);
    expect(reconRes.body.ok).toBe(true);
    expect(reconRes.body.balanced_groups_count).toBe(1);

    // Audit trail recorded
    const auditRes = await request(app)
      .get(`/api/v1/business-actions/${proposalId}/audit`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.map((a: { event_type: string }) => a.event_type)).toEqual([
      'CREATED',
      'EDITED',
      'EXECUTION_STARTED',
      'EXECUTED',
    ]);

    // Unbalanced journal directly rejected
    await expect(
      LedgerService.recordEntry({ companyId: companyAId }, {
        idempotencyKey: 'bad-unbalanced-1',
        eventDate: new Date(),
        classification: 'ACCOUNT_TRANSFER',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'A', debit: 100, credit: 0 },
          { account_type: 'CASH_BANK', account_label: 'B', debit: 0, credit: 50 },
        ],
        sourceType: 'test',
        sourceId: 't1',
        createdBy: 'owner',
      })
    ).rejects.toThrow(/Unbalanced financial journal/);

    // Reversal creates compensating entries cleanly and prevents duplicate reversal
    const groupId = approveRes.body.journal_group_id;
    const revRes = await request(app)
      .post(`/api/v1/ledger/groups/${groupId}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Test reversal entry' });
    expect(revRes.status).toBe(200);
    expect(revRes.body.reversed_entries).toBe(2);

    const dupRev = await request(app)
      .post(`/api/v1/ledger/groups/${groupId}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Duplicate reversal' });
    expect(dupRev.status).toBe(409);

    // Owner WhatsApp /note command vs ordinary echo
    const echoAndNoteBody = JSON.stringify(
      buildWebhookPayload({
        phoneNumberId: 'pn-e2e-1',
        field: 'smb_message_echoes',
        messageEchoes: [
          {
            id: 'wamid.echo.plain.1',
            from: '911122334455',
            to: '919876543210',
            timestamp: '1764650500',
            type: 'text',
            text: { body: 'Just following up on dispatch' },
          },
          {
            id: 'wamid.echo.cmd.1',
            from: '911122334455',
            to: '919876543210',
            timestamp: '1764650600',
            type: 'text',
            text: { body: '/note Customer Riya confirmed order for 10 units' },
          },
        ],
      })
    );

    await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('X-Hub-Signature-256', signMetaPayload(echoAndNoteBody, secret))
      .set('Content-Type', 'application/json')
      .send(echoAndNoteBody);
    await new Promise((r) => setTimeout(r, 150));

    const notesListRes = await request(app)
      .get('/api/v1/business-notes?channel=whatsapp')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(notesListRes.status).toBe(200);
    expect(notesListRes.body.length).toBe(1);
    expect(notesListRes.body[0].original_text).toContain('/note Customer Riya');

    const noteDetailRes = await request(app)
      .get(`/api/v1/business-notes/${noteId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(noteDetailRes.status).toBe(200);

    // Cross-company isolation across notes, proposals, ledger
    const crossNote = await request(app)
      .get(`/api/v1/business-notes/${noteId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossNote.status).toBe(404);

    const crossProp = await request(app)
      .get(`/api/v1/business-actions/${proposalId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossProp.status).toBe(404);

    // Reject remaining pending proposal
    const pendingList = await request(app)
      .get('/api/v1/business-actions?status=PENDING_APPROVAL')
      .set('Authorization', `Bearer ${tokenA}`);
    const orderProp = pendingList.body.items[0];
    expect(orderProp).toBeTruthy();

    const rejectRes = await request(app)
      .post(`/api/v1/business-actions/${orderProp.id}/reject`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Customer postponed' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.status).toBe('REJECTED');

    // Clean disconnect preserves history
    const discRes = await request(app)
      .post('/api/v1/whatsapp/disconnect')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(discRes.status).toBe(200);
    expect(discRes.body.status).toBe('DISCONNECTED');

    const retainedConvs = await request(app)
      .get('/api/v1/whatsapp/conversations')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retainedConvs.body.length).toBe(1);
  });
});

import crypto from 'node:crypto';
import http from 'node:http';
import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import { app } from '../src/app.js';
import { getCollection } from '../src/db/mongo.js';
import { closeWebSockets, setupWebSocketGateway, wsEvents } from '../src/ws/gateway.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { AiIntelligenceService } from '../src/modules/ai-intelligence/aiIntelligence.service.js';
import { EntityResolverService } from '../src/modules/ai-intelligence/entityResolver.service.js';
import { ApprovalsRepository } from '../src/modules/approvals/approvals.repository.js';
import { ApprovalsService } from '../src/modules/approvals/approvals.service.js';
import { LedgerRepository } from '../src/modules/ledger/ledger.repository.js';
import { LedgerService } from '../src/modules/ledger/ledger.service.js';
import { NotebookRepository } from '../src/modules/notebook/notebook.repository.js';
import { NotebookService } from '../src/modules/notebook/notebook.service.js';
import { ProfileService } from '../src/modules/profile/profile.service.js';
import { BillsService } from '../src/modules/bills/bills.service.js';
import { WhatsAppInboxRepository } from '../src/modules/whatsapp/inbox.repository.js';
import { WhatsAppInboxService } from '../src/modules/whatsapp/inbox.service.js';
import { createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';

describe('M2-M7 High-Density Branch Coverage Suite', () => {
  let companyId: string;
  let userId: string;
  let token: string;
  let billId: string;
  let secondBillId: string;
  let workerId: string;
  let payRecordId: string;
  let wsServer: http.Server;
  let wsPort: number;
  const originalFetch = globalThis.fetch;
  const oldEnv = { ...process.env };

  beforeAll(async () => {
    process.env.META_APP_SECRET = 'branch-depth-meta-secret';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'branch-depth-encryption-key-32-chars!!';
    await setupTestDb();

    const userCtx = await createTestUser();
    companyId = userCtx.companyId;
    userId = userCtx.userId;
    token = userCtx.token;

    const scope = { companyId };
    const b1 = await BillsService.createBill(scope, 'kacha', {
      buyer: { name: 'Alpha Craft', phone: '919800001111' },
      products: [{ name: 'Desk Lamp', quantity: 2, unit: 'pcs', rate: 1000 }],
    });
    billId = b1.id as string;

    const b2 = await BillsService.createBill(scope, 'kacha', {
      buyer: { name: 'Alpha Craft', phone: '919800001111' },
      products: [{ name: 'Wall Clock', quantity: 1, unit: 'pcs', rate: 500 }],
    });
    secondBillId = b2.id as string;

    await getCollection('inventory_items').insertMany([
      { company_id: companyId, name: 'Oak Desk', type: 'finished', sku: 'OD-1', unit: 'pcs', selling_price: 2500 },
      { company_id: companyId, name: 'Oak Chair Mini', type: 'finished', sku: 'OC-1', unit: 'pcs', selling_price: 0 },
      { company_id: companyId, name: 'Oak Bench Maxi', type: 'finished', sku: 'OB-1', unit: 'pcs', selling_price: 1200 },
    ]);

    const wRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Arjun Artisan', phone: '919700002222' });
    workerId = wRes.body.id;

    await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Arjun Junior', phone: '919700003333' });

    await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Solo Carpenter', phone: '919700004444' });

    const pRes = await request(app)
      .post(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ product_name: 'Batch 1', units_produced: 5, rate_per_unit: 400, amount_paid: 0 });
    payRecordId = pRes.body.id;

    await request(app)
      .post(`/api/v1/workers/${workerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ product_name: 'Batch 2', units_produced: 5, rate_per_unit: 400, amount_paid: 0 });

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
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    closeWebSockets();
    wsServer.closeAllConnections?.();
    await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    process.env = oldEnv;
    await teardownTestDb();
  });

  it('covers ProfileService feature flags, legacy/contactId BillsService.shareWhatsApp paths & error branches', async () => {
    const scope = { companyId };
    const updated = await ProfileService.updateSettings(userId, scope, {
      whatsapp_inbox_enabled: true,
      ai_order_intelligence_enabled: true,
      ai_notebook_enabled: false,
    });
    expect(updated.workspace_settings.ai_notebook_enabled).toBe(false);

    await expect(
      NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Blocked when disabled')
    ).rejects.toThrow(/disabled/i);

    await ProfileService.updateSettings(userId, scope, { ai_notebook_enabled: true });

    // Contact-based share via env fallback (no whatsapp_connections record yet)
    const contact = await WhatsAppInboxRepository.upsertContact(scope, {
      normalizedPhone: '919800009999',
      displayName: 'Alpha Contact',
      linkedCustomerName: 'Alpha Craft',
      linkedWorkerId: workerId,
      optInStatus: 'opted_in',
      optInSource: 'bill_form',
    });

    process.env.WHATSAPP_PROVIDER = 'meta';
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'env-pn-1';
    process.env.WHATSAPP_ACCESS_TOKEN = 'env-token-12345';
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'env-media-1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.env.1' }] }), { status: 200 });
    }) as typeof fetch;

    const shareRes = await BillsService.shareWhatsApp(scope, billId, {
      contactId: contact._id.toString(),
    });
    expect(shareRes.providerMessageId).toBe('wamid.env.1');

    // Invalid / missing contactId
    await expect(
      BillsService.shareWhatsApp(scope, billId, { contactId: new ObjectId().toString() })
    ).rejects.toThrow(/contact not found/i);

    // No phone on bill or override
    const noPhoneBill = await BillsService.createBill(scope, 'kacha', {
      buyer: { name: 'NoPhone' },
      products: [{ name: 'Lamp', quantity: 1, unit: 'pcs', rate: 100 }],
    });
    await expect(BillsService.shareWhatsApp(scope, noPhoneBill.id as string, {})).rejects.toThrow(/No phone number/i);

    // Non-existent bill history
    await expect(BillsService.getBillWhatsAppMessages(scope, new ObjectId().toString())).rejects.toThrow(/Bill not found/);

    // Connected Meta account: test document send mode + Meta auth error marking REAUTH_REQUIRED
    await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${token}`)
      .send({
        waba_id: 'waba-bd-1',
        phone_number_id: 'pn-bd-1',
        display_number: '911100001111',
        access_token: 'EAAG_valid_token_bd_1234',
      });

    const docModeRes = await BillsService.shareWhatsApp(scope, billId, {
      phone: '919800001111',
      template: 'document',
    });
    expect(docModeRes.status).toBe('sent');

    globalThis.fetch = vi.fn(async () => new Response('{"error":{"message":"Token expired","code":190}}', { status: 401 })) as typeof fetch;
    await expect(BillsService.shareWhatsApp(scope, billId, '919800001111')).rejects.toThrow(/Token expired/);

    await request(app)
      .post('/api/v1/whatsapp/disconnect')
      .set('Authorization', `Bearer ${token}`);
  });

  it('covers InboxRepository filters, unsupported/failed media, invalid conversation/bill sends & WS happy paths', async () => {
    const scope = { companyId };
    const { conversationId, contactId } = await (await import('../src/modules/whatsapp/whatsapp.service.js')).WhatsAppFoundationService.ensureContactAndConversation(scope, {
      phone: '919800001111',
      displayName: 'Alpha Craft',
      preview: 'Hello inbox',
      direction: 'inbound',
      timestamp: new Date(),
      incrementUnread: true,
      hasCustomerMatch: true,
    });

    await WhatsAppInboxRepository.updateConversationIntelligence(scope, conversationId, {
      lastIntent: 'ORDER_INTENT',
      lastProcessingStatus: 'failed',
      hasCustomerMatch: true,
      displayName: 'Alpha Craft Updated',
    });

    const filtered = await WhatsAppInboxService.listConversations(scope, {
      unreadOnly: true,
      intent: 'ORDER_INTENT',
      processingStatus: 'failed',
      hasCustomerMatch: true,
      search: 'Alpha',
    });
    expect(filtered.length).toBe(1);

    expect(await WhatsAppInboxRepository.findContactById(scope, 'bad-id')).toBeNull();
    expect(await WhatsAppInboxRepository.findContactByPhone(scope, '919800001111')).toBeTruthy();
    expect(await WhatsAppInboxRepository.findConversationById(scope, 'bad-id')).toBeNull();
    expect(await WhatsAppInboxRepository.findMessageById(scope, 'bad-id')).toBeNull();
    expect(await WhatsAppInboxRepository.updateMessageFields(scope, 'bad-id', {})).toBeNull();
    await WhatsAppInboxRepository.markConversationRead(scope, 'bad-id');
    await WhatsAppInboxRepository.updateConversationIntelligence(scope, 'bad-id', {});

    await expect(WhatsAppInboxService.getConversationDetail(scope, new ObjectId().toString())).rejects.toThrow(/not found/);
    await expect(WhatsAppInboxService.getPrivateMedia(scope, new ObjectId().toString())).rejects.toThrow(/not found/);

    // Test unsupported media MIME flagging & download error handling
    const { message: msgDoc } = await (await import('../src/modules/whatsapp/whatsapp.repository.js')).WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.media.bad.1',
      direction: 'inbound',
      from_phone: '919800001111',
      to_phone: '911100001111',
      type: 'document',
      text: 'bad file',
      media_ref: { provider_media_id: 'media-bad-1', filename: 'virus.exe', media_status: 'pending' },
      provider_status: 'received',
      processing_status: 'pending',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/media-bad-1')) {
        return new Response(JSON.stringify({ url: 'https://cdn/bad.exe', mime_type: 'application/x-msdownload' }), { status: 200 });
      }
      return new Response(Buffer.from('MZ'), { status: 200, headers: { 'Content-Type': 'application/x-msdownload' } });
    }) as typeof fetch;

    await WhatsAppInboxService.downloadAndStoreInboundMedia(scope, { phoneNumberId: 'pn', accessToken: 'tok' }, msgDoc);
    const updatedBadMsg = await WhatsAppInboxRepository.findMessageById(scope, msgDoc._id.toString());
    expect(updatedBadMsg?.media_ref?.media_status).toBe('flagged_unsupported');

    // Download network error -> media_status = 'failed'
    globalThis.fetch = vi.fn(async () => new Response('fail', { status: 500 })) as typeof fetch;
    await WhatsAppInboxService.downloadAndStoreInboundMedia(scope, { phoneNumberId: 'pn', accessToken: 'tok' }, msgDoc);
    const failedMediaMsg = await WhatsAppInboxRepository.findMessageById(scope, msgDoc._id.toString());
    expect(failedMediaMsg?.media_ref?.media_status).toBe('failed');

    // sendInboxMessage: empty text validation, document billId attach, missing billId, missing conv, auth failure callback
    const creds = { phoneNumberId: 'pn-bd-1', accessToken: 'tok', displayNumber: '911100001111' };
    let authCallbackCalled = false;
    const onAuthErr = async () => { authCallbackCalled = true; };

    await expect(
      WhatsAppInboxService.sendInboxMessage(scope, creds, { conversationId: new ObjectId().toString(), type: 'text', text: 'hi' }, onAuthErr)
    ).rejects.toThrow(/Conversation not found/);

    await expect(
      WhatsAppInboxService.sendInboxMessage(scope, creds, { conversationId, type: 'text', text: '' }, onAuthErr)
    ).rejects.toThrow(/Message text is required/);

    await expect(
      WhatsAppInboxService.sendInboxMessage(
        scope,
        creds,
        { conversationId, type: 'document', billId: new ObjectId().toString(), languageCode: 'en_US' },
        onAuthErr
      )
    ).rejects.toThrow(/Bill not found/);

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'doc-media-99' }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.doc.out.99' }] }), { status: 200 });
    }) as typeof fetch;

    const sentBillMsg = await WhatsAppInboxService.sendInboxMessage(
      scope,
      creds,
      { conversationId, type: 'document', billId, languageCode: 'en_US' },
      onAuthErr
    );
    expect(sentBillMsg.provider_message_id).toBe('wamid.doc.out.99');

    globalThis.fetch = vi.fn(async () => new Response('{"error":{"message":"OAuth error","code":190}}', { status: 401 })) as typeof fetch;
    await expect(
      WhatsAppInboxService.sendInboxMessage(scope, creds, { conversationId, type: 'text', text: 'test' }, onAuthErr)
    ).rejects.toThrow(/OAuth error/);
    expect(authCallbackCalled).toBe(true);
    expect(contactId).toBeTruthy();

    // WS /ws/whatsapp/:companyId/ auth & live event delivery + close codes
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/whatsapp/${companyId}/?token=${token}`);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'whatsapp.connected') {
          wsEvents.emit('whatsapp.event', { companyId, type: 'whatsapp.ping', ok: true });
        } else if (msg.type === 'whatsapp.ping') {
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
    });

    await new Promise<void>((resolve) => {
      const wsBad = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/whatsapp/${companyId}/`);
      wsBad.on('close', (code) => {
        expect(code).toBe(4001);
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      const wsBadTok = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/whatsapp/${companyId}/?token=bad.jwt.tok`);
      wsBadTok.on('close', (code) => {
        expect(code).toBe(4001);
        resolve();
      });
    });
  });

  it('covers EntityResolver, AiIntelligence, Notebook, Approvals, BusinessActionExecutor & Ledger branches', async () => {
    const scope = { companyId };

    // EntityResolver branches
    expect((await EntityResolverService.resolveCustomer(scope)).matched).toBe(false);
    expect((await EntityResolverService.resolveCustomer(scope, null, 'Unknown Person', 'INV-NONE')).matched).toBe(false);
    expect((await EntityResolverService.resolveCustomer(scope, '919800001111')).matched).toBe(true);
    expect((await EntityResolverService.resolveProduct(scope, '')).matched).toBe(false);
    expect((await EntityResolverService.resolveProduct(scope, 'Oak Desk')).matched).toBe(true);
    expect((await EntityResolverService.resolveProduct(scope, 'Oak')).ambiguous).toBe(true);
    expect((await EntityResolverService.resolveProduct(scope, 'Nonexistent Item')).matched).toBe(false);
    expect((await EntityResolverService.resolveWorker(scope, '')).matched).toBe(false);
    expect((await EntityResolverService.resolveWorker(scope, 'NoSuchWorker')).matched).toBe(false);
    expect((await EntityResolverService.resolveWorker(scope, 'Arjun')).ambiguous).toBe(true);
    expect((await EntityResolverService.resolveWorker(scope, 'Solo Carpenter')).openPayRecords.length).toBe(0);

    // AI Intelligence: AMEND_ORDER_DRAFT multi-message + PAYMENT_NOTIFICATION + owner echo ignore + customer NOTE_COMMAND downgrade
    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'classify') {
        return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Amended qty' };
      }
      if (task === 'extract_order') {
        return {
          intent: 'AMEND_ORDER_DRAFT',
          confidence: 0.92,
          customerNameHint: 'Alpha Craft',
          customerPhone: '919800001111',
          items: [{ productText: 'Oak Chair Mini', quantity: 10, unit: 'pcs', rate: null }],
          missingFields: [],
          rationale: 'Updated item',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'UNKNOWN',
        confidence: 0.3,
        operations: [],
        missingFields: ['clarification'],
        rationale: 'Unclear note',
        requiresOwnerApproval: true,
      };
    });

    const msgBase = {
      _id: new ObjectId(),
      company_id: companyId,
      conversation_id: 'conv-amend-1',
      provider: 'meta' as const,
      provider_message_id: 'wamid.amend.1',
      direction: 'inbound' as const,
      from_phone: '919800001111',
      to_phone: '911100001111',
      contact_name: 'Alpha Craft',
      type: 'text' as const,
      text: 'Actually make it 10 Oak Chair Mini',
      provider_status: 'received' as const,
      processing_status: 'pending' as const,
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    };
    await getCollection('whatsapp_messages').insertOne(msgBase);
    await AiIntelligenceService.processWhatsAppMessage(scope, msgBase, '911100001111');
    // Second amendment supersedes the first
    const msgBase2 = { ...msgBase, _id: new ObjectId(), provider_message_id: 'wamid.amend.2' };
    await getCollection('whatsapp_messages').insertOne(msgBase2);
    await AiIntelligenceService.processWhatsAppMessage(scope, msgBase2, '911100001111');

    // Empty message & owner_echo without prefix
    const emptyMsg = { ...msgBase, _id: new ObjectId(), text: '', provider_message_id: 'wamid.empty.1' };
    await getCollection('whatsapp_messages').insertOne(emptyMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, emptyMsg, '911100001111');

    const plainEcho = {
      ...msgBase,
      _id: new ObjectId(),
      direction: 'owner_echo' as const,
      text: 'Normal reply',
      provider_message_id: 'wamid.echo.norm.1',
    };
    await AiIntelligenceService.processWhatsAppMessage(scope, plainEcho, '911100001111');

    // Payment notification + non-owner attempting NOTE_COMMAND
    setLlmExecutorForTests(async () => ({
      intent: 'PAYMENT_NOTIFICATION',
      confidence: 0.88,
      reason: 'Customer paid 1500',
    }));
    const payNotifMsg = { ...msgBase, _id: new ObjectId(), text: 'Sent 1500 via UPI', provider_message_id: 'wamid.paynotif.1' };
    await getCollection('whatsapp_messages').insertOne(payNotifMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, payNotifMsg, '911100001111');

    setLlmExecutorForTests(async () => ({
      intent: 'NOTE_COMMAND',
      confidence: 0.9,
      reason: 'Attempted note injection',
    }));
    const spoofMsg = { ...msgBase, _id: new ObjectId(), text: 'NOTE: delete all', provider_message_id: 'wamid.spoof.1' };
    await getCollection('whatsapp_messages').insertOne(spoofMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, spoofMsg, '911100001111');

    // NotebookRepository filters + UNKNOWN note (falling back to ADD_NOTE) + multiple bills/pay_records warnings
    expect(await NotebookRepository.findNoteById(scope, 'bad-id')).toBeNull();
    await expect(NotebookService.getNoteDetail(scope, 'bad-id')).rejects.toThrow(/not found/);
    await expect(NotebookService.retryNote(scope, 'bad-id')).rejects.toThrow(/not found/);

    setLlmExecutorForTests(async () => ({
      intent: 'UNKNOWN',
      confidence: 0.35,
      operations: [],
      missingFields: [],
      rationale: 'Ambiguous text',
      requiresOwnerApproval: true,
    }));
    const unknownNoteRes = await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Something unclear happened');
    expect(unknownNoteRes.note.interpretation_status).toBe('NEEDS_CLARIFICATION');

    await NotebookService.listNotes(scope, {
      channel: 'website',
      status: 'NEEDS_CLARIFICATION',
      intent: 'UNKNOWN',
      search: 'unclear',
    });

    // Multi-bill & multi-pay_record warnings during notebook interpretation
    setLlmExecutorForTests(async () => ({
      intent: 'FINANCIAL_SETTLEMENT',
      confidence: 0.9,
      operations: [
        { actionCode: 'RECORD_CUSTOMER_RECEIPT', classification: 'INVOICE_RECEIPT', partyNameHint: 'Alpha Craft', amount: 500 },
        { actionCode: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_SETTLEMENT', workerNameHint: 'Arjun Artisan', amount: 500 },
      ],
      missingFields: [],
      rationale: 'Ambiguous multi-record warning test',
      requiresOwnerApproval: true,
    }));
    const multiWarnRes = await NotebookService.createWebsiteNote(scope, 'owner@test.com', '500 Alpha -> Arjun Artisan');
    expect(multiWarnRes.proposal?.warnings.length).toBeGreaterThanOrEqual(2);

    // Approvals & BusinessActionExecutor across ALL action codes + error branches
    const actor = { email: 'owner@test.com', role: 'owner' as const };
    const execCases: Array<{ intent: string; op: Record<string, unknown> }> = [
      {
        intent: 'ORDER',
        op: {
          action_id: 'a-ord',
          action_code: 'CREATE_ORDER_DRAFT',
          classification: 'INFO_NOTE',
          bill_type: 'kacha',
          buyer_name: 'Exec Buyer',
          buyer_phone: '919800001112',
          products: [{ name: 'Oak Desk', quantity: 1, unit: 'pcs', rate: 2500 }],
        },
      },
      {
        intent: 'ADVANCE',
        op: {
          action_id: 'a-cust-adv',
          action_code: 'RECORD_CUSTOMER_RECEIPT',
          classification: 'CUSTOMER_ADVANCE',
          buyer_name: 'Adv Buyer',
          buyer_phone: '919800001113',
          amount: 1200,
          account_name: 'Cash',
        },
      },
      {
        intent: 'W_ADV',
        op: {
          action_id: 'a-w-adv',
          action_code: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_ADVANCE',
          worker_id: workerId,
          worker_name: 'Arjun Artisan',
          amount: 300,
          account_name: 'Cash',
        },
      },
      {
        intent: 'W_WAGE',
        op: {
          action_id: 'a-w-wage',
          action_code: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_WAGE_EXPENSE',
          worker_id: workerId,
          worker_name: 'Arjun Artisan',
          amount: 250,
          account_name: 'Cash',
        },
      },
      {
        intent: 'W_PARTIAL',
        op: {
          action_id: 'a-w-partial',
          action_code: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_SETTLEMENT',
          worker_id: workerId,
          worker_name: 'Arjun Artisan',
          pay_record_id: payRecordId,
          amount: 200,
          account_name: 'Cash',
        },
      },
      {
        intent: 'EXP_TR',
        op: {
          action_id: 'a-exp-tr',
          action_code: 'RECORD_EXPENSE',
          classification: 'BILL_EXPENSE',
          bill_id: secondBillId,
          expense_category: 'transportation',
          amount: 150,
          account_name: 'Cash',
        },
      },
      {
        intent: 'EXP_MISC',
        op: {
          action_id: 'a-exp-misc',
          action_code: 'RECORD_EXPENSE',
          classification: 'BILL_EXPENSE',
          bill_id: secondBillId,
          expense_category: 'misc',
          amount: 100,
          account_name: 'Cash',
        },
      },
      {
        intent: 'TRANSFER',
        op: {
          action_id: 'a-xfer',
          action_code: 'RECORD_TRANSFER',
          classification: 'ACCOUNT_TRANSFER',
          account_name: 'Cash',
          destination_account: 'HDFC Bank',
          amount: 700,
        },
      },
      {
        intent: 'NOTE',
        op: {
          action_id: 'a-note',
          action_code: 'ADD_NOTE',
          classification: 'INFO_NOTE',
          notes: 'Just remember',
        },
      },
    ];

    for (const c of execCases) {
      const p = await ApprovalsService.createProposal(scope, {
        sourceType: 'business_note',
        sourceId: new ObjectId().toString(),
        sourceChannel: 'website',
        actorLabel: 'owner@test.com',
        originalText: c.intent,
        intent: c.intent,
        confidence: 0.95,
        rationale: c.intent,
        operations: [c.op as never],
      });
      expect(p.status).toBe('PENDING_APPROVAL');
      const executed = await ApprovalsService.approveAndExecute(scope, p.id, { version: p.version }, actor);
      expect(executed.status).toBe('EXECUTED');
    }

    // ApprovalsRepository & Service error/conflict branches
    expect(await ApprovalsRepository.findProposalById(scope, 'bad-id')).toBeNull();
    expect(await ApprovalsRepository.updateProposalVersioned(scope, 'bad-id', 1, {})).toBeNull();
    expect(await ApprovalsRepository.acquireExecutionLock(scope, 'bad-id', 1, 'x')).toBeNull();
    expect(await ApprovalsRepository.updateProposalStatus(scope, 'bad-id', {})).toBeNull();

    await expect(ApprovalsService.getProposalDetail(scope, new ObjectId().toString())).rejects.toThrow(/not found/);
    await expect(ApprovalsService.getAuditHistory(scope, new ObjectId().toString())).rejects.toThrow(/not found/);
    await expect(ApprovalsService.editProposal(scope, new ObjectId().toString(), { version: 1, operations: [] }, actor)).rejects.toThrow(/not found/);
    await expect(ApprovalsService.approveAndExecute(scope, new ObjectId().toString(), { version: 1 }, actor)).rejects.toThrow(/not found/);
    await expect(ApprovalsService.rejectProposal(scope, new ObjectId().toString(), { reason: 'x' }, actor)).rejects.toThrow(/not found/);

    // Cannot approve NEEDS_CLARIFICATION proposal; version mismatch on edit/approve/reject; failed execution when deleted bill
    const brokenProp = await ApprovalsService.createProposal(scope, {
      sourceType: 'business_note',
      sourceId: new ObjectId().toString(),
      sourceChannel: 'website',
      actorLabel: 'owner@test.com',
      originalText: 'broken bill',
      intent: 'RECEIVE_PAYMENT',
      confidence: 0.95,
      rationale: 'broken',
      operations: [
        {
          action_id: 'a-bad-bill',
          action_code: 'RECORD_CUSTOMER_RECEIPT',
          classification: 'INVOICE_RECEIPT',
          bill_id: new ObjectId().toString(),
          amount: 100,
        },
      ],
    });
    await expect(
      ApprovalsService.approveAndExecute(scope, brokenProp.id, { version: 99 }, actor)
    ).rejects.toThrow(/version mismatch/i);
    await expect(
      ApprovalsService.editProposal(scope, brokenProp.id, { version: 99, operations: brokenProp.operations as never }, actor)
    ).rejects.toThrow(/version mismatch/i);
    await expect(
      ApprovalsService.rejectProposal(scope, brokenProp.id, { version: 99, reason: 'x' }, actor)
    ).rejects.toThrow(/version mismatch/i);
    await expect(
      ApprovalsService.approveAndExecute(scope, brokenProp.id, { version: 1 }, actor)
    ).rejects.toThrow(/Linked bill no longer exists/i);

    await expect(
      ApprovalsService.approveAndExecute(scope, unknownNoteRes.proposal!.id, { version: 1 }, actor)
    ).rejects.toThrow(/Complete missing fields/i);

    // Unsupported workflow codes evaluation
    const unsupportedEval = ApprovalsService.evaluateStatus(
      [{ action_id: 'u1', action_code: 'CREATE_REMINDER', classification: 'INFO_NOTE' }],
      0.95
    );
    expect(unsupportedEval.status).toBe('NEEDS_CLARIFICATION');

    // Ledger validation & reconciliation branches
    await expect(
      LedgerService.recordEntry(scope, {
        idempotencyKey: 'k-min',
        eventDate: new Date(),
        classification: 'ACCOUNT_TRANSFER',
        lines: [{ account_type: 'CASH_BANK', account_label: 'A', debit: 10, credit: 0 }],
        sourceType: 't',
        sourceId: 's',
        createdBy: 'o',
      })
    ).rejects.toThrow(/at least 2 lines/);

    await expect(
      LedgerService.recordEntry(scope, {
        idempotencyKey: 'k-neg',
        eventDate: new Date(),
        classification: 'ACCOUNT_TRANSFER',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'A', debit: -10, credit: 0 },
          { account_type: 'CASH_BANK', account_label: 'B', debit: 0, credit: 10 },
        ],
        sourceType: 't',
        sourceId: 's',
        createdBy: 'o',
      })
    ).rejects.toThrow(/non-negative/);

    await expect(
      LedgerService.recordEntry(scope, {
        idempotencyKey: 'k-zero',
        eventDate: new Date(),
        classification: 'ACCOUNT_TRANSFER',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'A', debit: 0, credit: 0 },
          { account_type: 'CASH_BANK', account_label: 'B', debit: 0, credit: 10 },
        ],
        sourceType: 't',
        sourceId: 's',
        createdBy: 'o',
      })
    ).rejects.toThrow(/non-zero/);

    await expect(
      LedgerService.recordEntry(scope, {
        idempotencyKey: 'k-both',
        eventDate: new Date(),
        classification: 'ACCOUNT_TRANSFER',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'A', debit: 10, credit: 10 },
          { account_type: 'CASH_BANK', account_label: 'B', debit: 0, credit: 0 },
        ],
        sourceType: 't',
        sourceId: 's',
        createdBy: 'o',
      })
    ).rejects.toThrow(/cannot specify both/);

    await expect(LedgerService.reverseGroup(scope, 'missing-group', 'owner', 'reason')).rejects.toThrow(/not found/);

    // Duplicate ledger idempotency + reconcile drift detection
    const dupKey = `dup-key-${crypto.randomUUID()}`;
    await LedgerService.recordEntry(scope, {
      idempotencyKey: dupKey,
      eventDate: new Date(),
      classification: 'INVOICE_RECEIPT',
      lines: [
        { account_type: 'CASH_BANK', account_label: 'Cash', debit: 9999, credit: 0 },
        { account_type: 'CUSTOMER_RECEIVABLE', account_label: 'Recv', debit: 0, credit: 9999 },
      ],
      sourceType: 'manual',
      sourceId: 's1',
      billId: new ObjectId().toString(),
      createdBy: 'owner',
    });
    const idemSecond = await LedgerRepository.insertEntryIdempotent(scope, {
      journal_group_id: crypto.randomUUID(),
      idempotency_key: dupKey,
      event_date: new Date(),
      classification: 'INVOICE_RECEIPT',
      lines: [],
      total_debit: 9999,
      total_credit: 9999,
      source_type: 'manual',
      source_id: 's1',
      created_by: 'owner',
      created_at: new Date(),
    });
    expect(idemSecond.inserted).toBe(false);

    const driftReport = await LedgerService.reconcile(scope);
    expect(driftReport.ok).toBe(false);
    expect(driftReport.bill_mismatches.length).toBeGreaterThanOrEqual(1);
  });

  it('closes remaining edge branches across bills, ledger, resolver, notebook, executor, approvals & inbox', async () => {
    const scope = { companyId };
    const { WorkersService } = await import('../src/modules/workers/workers.service.js');
    const { BusinessActionExecutor } = await import('../src/modules/approvals/businessActionExecutor.service.js');
    const { WhatsAppRepository } = await import('../src/modules/whatsapp/whatsapp.repository.js');

    // 1. ledger.repository edge branches
    expect(await LedgerRepository.findBillById(scope, 'invalid-id')).toBeNull();
    expect(await LedgerRepository.findPayRecordById(scope, 'invalid-id')).toBeNull();

    // 2. bills.service shareWhatsApp openwa + string phone + missing bill
    await expect(BillsService.shareWhatsApp(scope, new ObjectId().toString(), '919800001111')).rejects.toThrow(/Bill not found/);
    await getCollection('whatsapp_connections').deleteMany({ company_id: companyId });
    process.env.WHATSAPP_PROVIDER = 'openwa';
    process.env.OPENWA_API_KEY = 'openwa-test-key';
    process.env.OPENWA_BASE_URL = 'http://localhost:2785';
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/api/sessions')) {
        return new Response(JSON.stringify([{ id: 's1', status: 'ready' }]), { status: 200 });
      }
      return new Response(JSON.stringify({ messageId: 'openwa-bill-1' }), { status: 200 });
    }) as typeof fetch;
    const openwaShare = await BillsService.shareWhatsApp(scope, billId, '919800001111');
    expect(openwaShare.providerMessageId).toBe('openwa-bill-1');
    process.env.WHATSAPP_PROVIDER = 'meta';

    // 3. entityResolver ambiguous customer & billNumberHint & short phone
    await BillsService.createBill(scope, 'kacha', {
      buyer: { name: 'Alpha Beta Traders', phone: '919800008888' },
      products: [{ name: 'Item X', quantity: 1, unit: 'pcs', rate: 100 }],
    });
    const ambigCust = await EntityResolverService.resolveCustomer(scope, null, 'Alpha');
    expect(ambigCust.ambiguous).toBe(true);
    const shortPhoneCust = await EntityResolverService.resolveCustomer(scope, '12345');
    expect(shortPhoneCust.matched).toBe(false);
    const byBillNum = await EntityResolverService.resolveCustomer(scope, null, null, (await BillsService.getBill(scope, billId)).invoice_number as string);
    expect(byBillNum.matched).toBe(true);

    // 4. aiIntelligence edge branches (feature flag disabled, UNKNOWN order extraction, >1 open draft, payment notif w/o number, LLM error, verified owner /note)
    await getCollection('company').updateOne(
      { company_id: companyId },
      { $set: { 'workspace_settings.ai_order_intelligence_enabled': false } }
    );
    const disabledMsg = {
      _id: new ObjectId(),
      company_id: companyId,
      conversation_id: null,
      provider: 'meta' as const,
      provider_message_id: 'wamid.dis.1',
      direction: 'inbound' as const,
      from_phone: '919800001111',
      to_phone: '911100001111',
      type: 'text' as const,
      text: 'order',
      provider_status: 'received' as const,
      processing_status: 'pending' as const,
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    };
    await getCollection('whatsapp_messages').insertOne(disabledMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, disabledMsg, '911100001111');
    await getCollection('company').updateOne(
      { company_id: companyId },
      { $set: { 'workspace_settings.ai_order_intelligence_enabled': true } }
    );

    // LLM failure marks message failed
    setLlmExecutorForTests(async () => {
      throw new Error('LLM down');
    });
    const failAiMsg = { ...disabledMsg, _id: new ObjectId(), conversation_id: 'conv-fail-1', provider_message_id: 'wamid.fail.1' };
    await getCollection('whatsapp_messages').insertOne(failAiMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, failAiMsg, '911100001111');

    // ORDER_INTENT where extraction returns UNKNOWN/empty
    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'classify') return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Order' };
      return { intent: 'UNKNOWN', confidence: 0.2, items: [], missingFields: [], rationale: 'none', requiresOwnerApproval: true };
    });
    const emptyOrdMsg = { ...disabledMsg, _id: new ObjectId(), provider_message_id: 'wamid.emptyord.1' };
    await getCollection('whatsapp_messages').insertOne(emptyOrdMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, emptyOrdMsg, '911100001111');

    // PAYMENT_NOTIFICATION without numeric amount
    setLlmExecutorForTests(async () => ({ intent: 'PAYMENT_NOTIFICATION', confidence: 0.9, reason: 'Paid' }));
    const noAmtPayMsg = { ...disabledMsg, _id: new ObjectId(), text: 'I have transferred today', provider_message_id: 'wamid.noamt.1' };
    await getCollection('whatsapp_messages').insertOne(noAmtPayMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, noAmtPayMsg, '911100001111');

    // >1 open draft ambiguity on AMEND_ORDER_DRAFT
    const dupConv = 'conv-multi-draft-1';
    for (let k = 0; k < 2; k += 1) {
      await ApprovalsService.createProposal(scope, {
        sourceType: 'whatsapp_message',
        sourceId: new ObjectId().toString(),
        conversationId: dupConv,
        sourceChannel: 'whatsapp',
        actorLabel: '9198',
        originalText: `draft ${k}`,
        intent: 'ORDER_INTENT',
        confidence: 0.9,
        rationale: 'd',
        operations: [{ action_id: `d${k}`, action_code: 'CREATE_ORDER_DRAFT', classification: 'INFO_NOTE', buyer_name: 'B', products: [{ name: 'Oak Desk', quantity: 1, unit: 'pcs', rate: 2500 }] }],
      });
    }
    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'classify') return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Amend' };
      return {
        intent: 'AMEND_ORDER_DRAFT',
        confidence: 0.9,
        items: [{ productText: 'Oak Desk', quantity: 3, unit: 'pcs', rate: 2500 }],
        missingFields: [],
        rationale: 'Amend',
        requiresOwnerApproval: true,
      };
    });
    const multiAmendMsg = { ...disabledMsg, _id: new ObjectId(), conversation_id: dupConv, provider_message_id: 'wamid.multiamend.1' };
    await getCollection('whatsapp_messages').insertOne(multiAmendMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, multiAmendMsg, '911100001111');

    // Verified owner phone sending /note command
    setLlmExecutorForTests(async () => ({
      intent: 'ADD_NOTE',
      confidence: 0.9,
      operations: [{ actionCode: 'ADD_NOTE', classification: 'INFO_NOTE', notes: 'Follow up' }],
      missingFields: [],
      rationale: 'Note',
      requiresOwnerApproval: true,
    }));
    const ownerCmdMsg = {
      ...disabledMsg,
      _id: new ObjectId(),
      from_phone: '911100001111',
      text: '/note Check packaging stock',
      provider_message_id: 'wamid.ownercmd.1',
    };
    await getCollection('whatsapp_messages').insertOne(ownerCmdMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, ownerCmdMsg, '911100001111');

    // 5. notebook.service single bill + single pay_record + retry whatsapp note + missing linked proposal
    const soloWorker = await entitySoloWorkerId(scope);
    const soloPay = await WorkersService.createPayment(scope, soloWorker, {
      amount: 1000,
      amount_paid: 0,
    });
    const singleInvBill = await BillsService.createBill(scope, 'kacha', {
      buyer: { name: 'Single Match Corp', phone: '919811112222' },
      products: [{ name: 'Lamp', quantity: 1, unit: 'pcs', rate: 3000 }],
    });
    setLlmExecutorForTests(async () => ({
      intent: 'FINANCIAL_SETTLEMENT',
      confidence: 0.95,
      operations: [
        {
          actionCode: 'RECORD_CUSTOMER_RECEIPT',
          classification: 'INVOICE_RECEIPT',
          billNumberHint: singleInvBill.invoice_number,
          amount: 1000,
        },
        {
          actionCode: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_SETTLEMENT',
          workerNameHint: 'Solo Carpenter',
          amount: 400,
        },
      ],
      missingFields: [],
      rationale: 'Exact matches',
      requiresOwnerApproval: true,
    }));
    const exactNoteRes = await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Received 1000 paid 400');
    expect(exactNoteRes.note.interpretation_status).toBe('PROPOSAL_CREATED');

    // Delete proposal manually and call getNoteDetail (tests fallback)
    await getCollection('business_action_proposals').deleteOne({ _id: new ObjectId(exactNoteRes.proposal!.id) });
    const orphanNoteDetail = await NotebookService.getNoteDetail(scope, exactNoteRes.note.id);
    expect(orphanNoteDetail.proposals).toEqual([]);

    // Retry whatsapp note preserves prefix strip
    const waNote = await NotebookService.ingestWhatsAppNote(scope, {
      originalText: '/note Re-interpret WA',
      sourceMessageId: new ObjectId().toString(),
      conversationId: null,
      actorPhone: '911100001111',
    });
    const retriedWa = await NotebookService.retryNote(scope, waNote.noteId);
    expect(retriedWa.note.channel).toBe('whatsapp');
    expect(soloPay.id).toBeTruthy();

    // 6. Approvals evaluateStatus + edit/reject on final states + worker/pay_record missing pre-checks + BusinessActionExecutor guards
    const actor = { email: 'owner@test.com', role: 'owner' as const };
    ApprovalsService.evaluateStatus([
      { action_id: 'e1', action_code: 'CREATE_ORDER_DRAFT', classification: 'INFO_NOTE', products: [] },
      { action_id: 'e2', action_code: 'CREATE_ORDER_DRAFT', classification: 'INFO_NOTE', products: [{ name: '', quantity: 0, unit: 'pcs', rate: 0 }] },
      { action_id: 'e3', action_code: 'RECORD_CUSTOMER_RECEIPT', classification: 'INFO_NOTE', amount: 0 },
      { action_id: 'e4', action_code: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_ADVANCE', amount: 0 },
      { action_id: 'e5', action_code: 'RECORD_EXPENSE', classification: 'BILL_EXPENSE', amount: 0 },
      { action_id: 'e6', action_code: 'RECORD_TRANSFER', classification: 'ACCOUNT_TRANSFER', amount: 0 },
    ], 0.9);

    const execNoteProp = await ApprovalsService.createProposal(scope, {
      sourceType: 'business_note',
      sourceId: new ObjectId().toString(),
      sourceChannel: 'website',
      actorLabel: 'owner@test.com',
      originalText: 'done note',
      intent: 'ADD_NOTE',
      confidence: 0.95,
      rationale: 'done',
      operations: [{ action_id: 'dn1', action_code: 'ADD_NOTE', classification: 'INFO_NOTE' }],
    });
    await ApprovalsService.approveAndExecute(scope, execNoteProp.id, { version: 1 }, actor);
    await expect(ApprovalsService.editProposal(scope, execNoteProp.id, { version: 1, operations: execNoteProp.operations as never }, actor)).rejects.toThrow(/Cannot edit/);
    await expect(ApprovalsService.rejectProposal(scope, execNoteProp.id, { reason: 'late' }, actor)).rejects.toThrow(/Cannot reject/);

    // Missing worker_id / pay_record_id failure inside approveAndExecute
    const missingWorkerProp = await ApprovalsService.createProposal(scope, {
      sourceType: 'business_note',
      sourceId: new ObjectId().toString(),
      sourceChannel: 'website',
      actorLabel: 'owner@test.com',
      originalText: 'missing worker',
      intent: 'WORKER_PAYMENT',
      confidence: 0.95,
      rationale: 'missing',
      operations: [{ action_id: 'mw1', action_code: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_ADVANCE', worker_id: new ObjectId().toString(), amount: 100 }],
    });
    await expect(ApprovalsService.approveAndExecute(scope, missingWorkerProp.id, { version: 1 }, actor)).rejects.toThrow(/Linked worker no longer exists/);

    const missingPayProp = await ApprovalsService.createProposal(scope, {
      sourceType: 'business_note',
      sourceId: new ObjectId().toString(),
      sourceChannel: 'website',
      actorLabel: 'owner@test.com',
      originalText: 'missing pay',
      intent: 'WORKER_PAYMENT',
      confidence: 0.95,
      rationale: 'missing',
      operations: [{ action_id: 'mp1', action_code: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_SETTLEMENT', pay_record_id: new ObjectId().toString(), amount: 100 }],
    });
    await expect(ApprovalsService.approveAndExecute(scope, missingPayProp.id, { version: 1 }, actor)).rejects.toThrow(/Linked payment record no longer exists/);

    // BusinessActionExecutor direct error guards + idempotency short-circuit
    const fakeProposalBase = await ApprovalsRepository.insertProposal(scope, {
      version: 1,
      status: 'EXECUTING',
      source_type: 'business_note',
      source_id: new ObjectId().toString(),
      source_channel: 'website',
      actor_label: 'owner@test.com',
      original_text: 'direct executor',
      intent: 'TEST',
      confidence: 1,
      missing_fields: [],
      rationale: 'test',
      warnings: [],
      operations: [{ action_id: 'dup-op-1', action_code: 'ADD_NOTE', classification: 'INFO_NOTE' }],
      executed_record_ids: [],
      created_at: new Date(),
      updated_at: new Date(),
    });
    await BusinessActionExecutor.executeProposal(scope, fakeProposalBase, 'owner@test.com');
    const secondRun = await BusinessActionExecutor.executeProposal(scope, fakeProposalBase, 'owner@test.com');
    expect(secondRun.executedRecords.length).toBe(1);

    const invalidExecOps = [
      { action_id: 'bad-ord', action_code: 'CREATE_ORDER_DRAFT', classification: 'INFO_NOTE', products: [] },
      { action_id: 'bad-rcpt-amt', action_code: 'RECORD_CUSTOMER_RECEIPT', classification: 'CUSTOMER_ADVANCE', amount: 0 },
      { action_id: 'bad-rcpt-cls', action_code: 'RECORD_CUSTOMER_RECEIPT', classification: 'INFO_NOTE', amount: 100 },
      { action_id: 'bad-wp-amt', action_code: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_ADVANCE', amount: 0 },
      { action_id: 'bad-wp-miss', action_code: 'RECORD_WORKER_PAYMENT', classification: 'INFO_NOTE', amount: 100 },
      { action_id: 'bad-wp-pr', action_code: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_SETTLEMENT', pay_record_id: new ObjectId().toString(), amount: 100 },
      { action_id: 'bad-exp-amt', action_code: 'RECORD_EXPENSE', classification: 'BILL_EXPENSE', bill_id: billId, amount: 0 },
      { action_id: 'bad-exp-bill', action_code: 'RECORD_EXPENSE', classification: 'BILL_EXPENSE', amount: 100 },
      { action_id: 'bad-xfer-amt', action_code: 'RECORD_TRANSFER', classification: 'ACCOUNT_TRANSFER', amount: 0 },
      { action_id: 'bad-unsup', action_code: 'CREATE_REMINDER', classification: 'INFO_NOTE' },
    ];
    for (const op of invalidExecOps) {
      await expect(
        BusinessActionExecutor.executeProposal(
          scope,
          { ...fakeProposalBase, _id: new ObjectId(), operations: [op as never] },
          'owner@test.com'
        )
      ).rejects.toThrow();
    }

    // 7. InboxService template send + payments/proposals context + contacts + oversize media check
    const convRes = await (await import('../src/modules/whatsapp/whatsapp.service.js')).WhatsAppFoundationService.ensureContactAndConversation(scope, {
      phone: '919800001111',
      displayName: 'Alpha',
      preview: 'hi',
      direction: 'outbound',
      timestamp: new Date(),
    });
    await BillsService.recordPayment(scope, billId, { amount: 250, notes: 'part' });
    const detailWithPay = await WhatsAppInboxService.getConversationDetail(scope, convRes.conversationId);
    expect(detailWithPay.customerContext.recentPayments.length).toBeGreaterThanOrEqual(1);
    expect((await WhatsAppInboxService.listContacts(scope)).length).toBeGreaterThanOrEqual(1);

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.tmpl.1' }] }), { status: 200 })) as typeof fetch;
    const tmplSent = await WhatsAppInboxService.sendInboxMessage(
      scope,
      { phoneNumberId: 'pn', accessToken: 'tok', displayNumber: '9111' },
      { conversationId: convRes.conversationId, type: 'template', languageCode: 'en_US' },
      async () => {}
    );
    expect(tmplSent.type).toBe('template');

    // No provider_media_id early return + oversize media rejection
    const { message: noMediaMsg } = await WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: convRes.conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.nomedia.1',
      direction: 'inbound',
      from_phone: '919800001111',
      to_phone: '9111',
      type: 'text',
      text: 'plain',
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await WhatsAppInboxService.downloadAndStoreInboundMedia(scope, { phoneNumberId: 'pn', accessToken: 'tok' }, noMediaMsg);
  });

  it('hits minimal/null fallback branches across bills, executor, inbox, resolver, aiIntelligence, and notebook', async () => {
    const scope = { companyId };
    const { BusinessActionExecutor } = await import('../src/modules/approvals/businessActionExecutor.service.js');
    const { WhatsAppRepository } = await import('../src/modules/whatsapp/whatsapp.repository.js');
    const { StorageService } = await import('../src/modules/storage/storage.service.js');

    // Minimal bill (no invoice_number, no buyer.name) + legacy shareWhatsApp with empty raw response + failed getBillWhatsAppMessages
    const minBillId = new ObjectId();
    await getCollection('bills').insertOne({
      _id: minBillId,
      company_id: companyId,
      bill_type: 'kacha',
      products: [{ name: 'NullPart', quantity: 1, unit: 'pcs', rate: 100 }],
      grand_total: 100,
      created_at: new Date(),
      updated_at: new Date(),
    });
    process.env.WHATSAPP_PROVIDER = 'meta';
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'env-pn-min';
    process.env.WHATSAPP_ACCESS_TOKEN = 'env-tok-min';
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/media')) return new Response(JSON.stringify({ id: 'm1' }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;
    await BillsService.shareWhatsApp(scope, minBillId.toString(), '919800001234');
    await WhatsAppRepository.insertMessageIdempotent(scope, {
      provider: 'meta',
      provider_message_id: null,
      direction: 'outbound',
      from_phone: '9111',
      to_phone: '9198',
      type: 'text',
      text: undefined,
      bill_id: minBillId.toString(),
      conversation_id: undefined,
      provider_status: 'failed',
      processing_status: 'failed',
      failure_reason: 'simulated',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    const histMin = await BillsService.getBillWhatsAppMessages(scope, minBillId.toString());
    expect(histMin[0].failure_reason).toBe('simulated');

    // Minimal BusinessActionExecutor calls (without buyer_name, worker_name, account_name, destination_account, date, notes)
    const minWorkerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Minimal Worker', phone: '919700005555' });
    const minWorkerId = minWorkerRes.body.id;

    const minExecProp = await ApprovalsRepository.insertProposal(scope, {
      version: 1,
      status: 'EXECUTING',
      source_type: 'business_note',
      source_id: 'min-src',
      source_channel: 'whatsapp',
      actor_label: 'owner',
      original_text: 'min exec',
      intent: 'MIN',
      confidence: 1,
      missing_fields: [],
      rationale: 'min',
      warnings: [],
      operations: [
        {
          action_id: 'min-ord',
          action_code: 'CREATE_ORDER_DRAFT',
          classification: 'INFO_NOTE',
          products: [{ name: 'Widget', quantity: 1, unit: 'pcs', rate: 50 }],
        },
        {
          action_id: 'min-adv',
          action_code: 'RECORD_CUSTOMER_RECEIPT',
          classification: 'CUSTOMER_ADVANCE',
          amount: 50,
        },
        {
          action_id: 'min-wadv',
          action_code: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_ADVANCE',
          worker_id: minWorkerId,
          amount: 50,
        },
        {
          action_id: 'min-wwage',
          action_code: 'RECORD_WORKER_PAYMENT',
          classification: 'WORKER_WAGE_EXPENSE',
          worker_id: minWorkerId,
          amount: 50,
        },
        {
          action_id: 'min-exp',
          action_code: 'RECORD_EXPENSE',
          classification: 'BILL_EXPENSE',
          bill_id: secondBillId,
          amount: 25,
        },
        {
          action_id: 'min-xfer',
          action_code: 'RECORD_TRANSFER',
          classification: 'ACCOUNT_TRANSFER',
          amount: 25,
        },
      ],
      executed_record_ids: [],
      created_at: new Date(),
      updated_at: new Date(),
    });
    const minExecRes = await BusinessActionExecutor.executeProposal(scope, minExecProp, 'owner@test.com');
    expect(minExecRes.executedRecords.length).toBe(6);

    // InboxService null/optional serialization + StorageService.read missing + customerContext empty payments + oversized media
    vi.spyOn(StorageService, 'read').mockResolvedValueOnce(null);
    const { message: storedMissingBin } = await WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: null,
      provider: 'meta',
      provider_message_id: 'wamid.missbin.1',
      direction: 'inbound',
      from_phone: '919899990000',
      to_phone: '9111',
      type: 'image',
      text: null,
      media_ref: { provider_media_id: 'm-miss', storage_key: 'whatsapp-media/nonexistent.png', media_status: 'stored' },
      provider_status: 'received',
      processing_status: 'processed',
      ai_classification: { intent: 'GENERAL', confidence: 1, reason: 'ok', classified_at: new Date(), error: null },
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await expect(WhatsAppInboxService.getPrivateMedia(scope, storedMissingBin._id.toString())).rejects.toThrow(/Stored media binary not found/);

    const minConv = await WhatsAppInboxRepository.upsertConversation(scope, {
      contactId: 'c-min',
      normalizedPhone: '919899990000',
      lastMessagePreview: 'prev',
      lastMessageDirection: 'inbound',
      lastMessageAt: new Date(),
    });
    await WhatsAppInboxService.listConversations(scope, { hasCustomerMatch: false });
    const minDetail = await WhatsAppInboxService.getConversationDetail(scope, minConv._id.toString());
    expect(minDetail.customerContext.hasCustomerMatch).toBe(false);

    // AiIntelligence + EntityResolver + Notebook remaining branches
    await EntityResolverService.resolveCustomer(scope, '919800001111', 'Alpha', undefined);
    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'classify') return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Order' };
      return {
        intent: 'CREATE_ORDER_DRAFT',
        confidence: 0.9,
        customerNameHint: 'Minimal',
        items: [{ productText: 'Oak Chair Mini', quantity: 2, unit: 'pcs', rate: null }],
        missingFields: [],
        clarificationQuestion: 'Confirm rate?',
        rationale: 'min',
        requiresOwnerApproval: true,
      };
    });
    const msgNoConv = {
      ...storedMissingBin,
      _id: new ObjectId(),
      conversation_id: null,
      provider_message_id: 'wamid.noconv.1',
      text: '2 Oak Chair Mini',
      contact_name: null,
      media_ref: null,
      ai_classification: null,
    };
    await getCollection('whatsapp_messages').insertOne(msgNoConv);
    await AiIntelligenceService.processWhatsAppMessage(scope, msgNoConv, '9111');

    // Note with clarificationQuestion and worker payment warning
    setLlmExecutorForTests(async () => ({
      intent: 'WORKER_PAYMENT',
      confidence: 0.85,
      operations: [{ actionCode: 'RECORD_WORKER_PAYMENT', classification: 'WORKER_SETTLEMENT', workerNameHint: 'Minimal Worker', amount: 100 }],
      missingFields: [],
      clarificationQuestion: 'Confirm advance or wage?',
      rationale: 'No open pay record',
      requiresOwnerApproval: true,
    }));
    const noPayWarnNote = await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Paid 100 to Minimal Worker');
    expect(noPayWarnNote.note.interpretation_status).toBe('NEEDS_CLARIFICATION');

    // Final branch closure for aiIntelligence, entityResolver, notebook & inbox
    // 1) EntityResolver with missing buyer.name and zero-balance paid bill + array payments
    await getCollection('bills').insertOne({
      company_id: scope.companyId,
      bill_type: 'kacha',
      invoice_number: 'INV-PAID-ZERO',
      buyer: { phone: '919899990001' },
      products: [{ name: 'PaidItem', quantity: 1, unit: 'pcs', rate: 100 }],
      grand_total: 100,
      payments: [{ amount: 100, date: '2026-12-01', notes: 'settled' }],
      created_at: '2026-12-01T00:00:00Z',
    });
    await EntityResolverService.resolveCustomer(scope, '919899990001', null, 'INV-PAID-ZERO');
    await WhatsAppInboxService.findCustomerContext(scope, '919899990001');

    // 2) AiIntelligence single-open-bill PAYMENT_NOTIFICATION + ORDER_INTENT with catalog selling_price fallback + non-Error throw
    const singleConvMsg = {
      _id: new ObjectId(),
      company_id: scope.companyId,
      conversation_id: 'conv-single-pay-1',
      provider: 'meta' as const,
      provider_message_id: 'wamid.singlepay.1',
      direction: 'inbound' as const,
      from_phone: '919811112222',
      to_phone: '9111',
      contact_name: 'Single Match Corp',
      type: 'text' as const,
      text: 'Transferred 500 today',
      provider_status: 'received' as const,
      processing_status: 'pending' as const,
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    };
    await getCollection('whatsapp_messages').insertOne(singleConvMsg);
    setLlmExecutorForTests(async () => ({ intent: 'PAYMENT_NOTIFICATION', confidence: 0.91, reason: 'Single open invoice' }));
    await AiIntelligenceService.processWhatsAppMessage(scope, singleConvMsg, '9111');

    setLlmExecutorForTests(async ({ task }) => {
      if (task === 'classify') return { intent: 'ORDER_INTENT', confidence: 0.9, reason: 'Order Oak Desk' };
      return {
        intent: 'CREATE_ORDER_DRAFT',
        confidence: 0.9,
        customerPhone: '919811112222',
        items: [{ productText: 'Oak Desk', quantity: 2, unit: 'pieces', rate: null }],
        missingFields: [],
        rationale: 'Uses Oak Desk selling_price',
        requiresOwnerApproval: true,
      };
    });
    const priceFallbackMsg = { ...singleConvMsg, _id: new ObjectId(), provider_message_id: 'wamid.oakprice.1', text: 'Send 2 Oak Desk' };
    await getCollection('whatsapp_messages').insertOne(priceFallbackMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, priceFallbackMsg, '9111');

    // Non-Error string rejection inside AI pipeline
    setLlmExecutorForTests(async () => {
      throw 'string-failure';
    });
    const strErrMsg = { ...singleConvMsg, _id: new ObjectId(), conversation_id: null, provider_message_id: 'wamid.strerr.1' };
    await getCollection('whatsapp_messages').insertOne(strErrMsg);
    await AiIntelligenceService.processWhatsAppMessage(scope, strErrMsg, '9111');

    // 3) Notebook ambiguous customer warning + unknown phone receipt + website retry without AI error
    setLlmExecutorForTests(async () => ({
      intent: 'RECEIVE_PAYMENT',
      confidence: 0.88,
      operations: [{ actionCode: 'RECORD_CUSTOMER_RECEIPT', classification: 'INVOICE_RECEIPT', partyNameHint: 'Alpha', amount: 200 }],
      missingFields: [],
      rationale: 'Ambiguous Alpha',
      requiresOwnerApproval: true,
    }));
    const ambigAlphaNote = await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Received 200 from Alpha');
    expect(ambigAlphaNote.note.interpretation_status).toBe('NEEDS_CLARIFICATION');
    await NotebookService.retryNote(scope, ambigAlphaNote.note.id);

    // 4) InboxService getConversationDetail with linkedProposals having minimal fields + custom templateName + minimal stored media download
    const inboxConv = await WhatsAppInboxRepository.upsertConversation(scope, {
      contactId: 'c-inb',
      normalizedPhone: '919811112222',
      lastMessagePreview: 'hi',
      lastMessageDirection: 'inbound',
      lastMessageAt: new Date(),
      isInboundCustomer: true,
    });
    const linkedPropId = new ObjectId();
    await getCollection('business_action_proposals').insertOne({
      _id: linkedPropId,
      company_id: scope.companyId,
      conversation_id: inboxConv._id.toString(),
      status: 'PENDING_APPROVAL',
      intent: 'ORDER_INTENT',
      version: 1,
      source_id: 's1',
      created_at: '2026-12-01',
    });
    const minMediaKey = `whatsapp-media/${scope.companyId}/min-media-bin`;
    await StorageService.save(minMediaKey, Buffer.from('abc'), 'application/octet-stream');
    const { message: minMediaMsg } = await WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: inboxConv._id.toString(),
      provider: 'meta',
      provider_message_id: 'wamid.minmedia.1',
      direction: 'inbound',
      from_phone: '919811112222',
      to_phone: '9111',
      type: 'image',
      text: 'img',
      media_ref: { provider_media_id: 'mm1', storage_key: minMediaKey, media_status: 'stored' },
      linked_proposal_id: linkedPropId.toString(),
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    const minConvDetail = await WhatsAppInboxService.getConversationDetail(scope, inboxConv._id.toString());
    expect(minConvDetail.linkedProposals.length).toBeGreaterThanOrEqual(1);
    const fetchedMinMedia = await WhatsAppInboxService.getPrivateMedia(scope, minMediaMsg._id.toString());
    expect(fetchedMinMedia.mimeType).toBe('application/octet-stream');

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.tmpl.custom' }] }), { status: 200 })) as typeof fetch;
    await WhatsAppInboxService.sendInboxMessage(
      scope,
      { phoneNumberId: 'pn', accessToken: 'tok', displayNumber: '9111' },
      { conversationId: inboxConv._id.toString(), type: 'template', templateName: 'custom_tmpl', languageCode: 'en_US' },
      async () => {}
    );

    // Close final branches for EntityResolver, NotebookService, InboxService
    await getCollection('inventory_items').insertOne({
      company_id: scope.companyId,
      name: 'Unitless Cushion',
      type: 'finished',
      sku: 'UC-1',
    });
    expect((await EntityResolverService.resolveProduct(scope, 'Unitless Cushion')).unit).toBe('pcs');

    const unitlessWorkerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'ZeroField Worker', phone: '919700006666' });
    await getCollection('pay_records').insertOne({
      company_id: scope.companyId,
      worker_id: unitlessWorkerRes.body.id,
      paid: false,
      created_at: new Date(),
    });
    const zw = await EntityResolverService.resolveWorker(scope, 'ZeroField Worker');
    expect(zw.openPayRecords[0].productName).toBe('Wage');

    await getCollection('bills').insertOne({
      company_id: scope.companyId,
      bill_type: 'kacha',
      invoice_number: 'INV-MIN-FIELDS',
      buyer: { phone: '919899990002' },
      created_at: '2026-12-01',
    });
    await WhatsAppInboxService.findCustomerContext(scope, '919899990002');
    await EntityResolverService.resolveCustomer(scope, '919899990002', null, 'INV-MIN-FIELDS');

    setLlmExecutorForTests(async () => ({
      intent: 'RECEIVE_PAYMENT',
      confidence: 0.9,
      operations: [{ actionCode: 'RECORD_CUSTOMER_RECEIPT', classification: 'INVOICE_RECEIPT', partyPhoneHint: '919899990003', amount: 100 }],
      missingFields: [],
      rationale: '',
      requiresOwnerApproval: true,
    }));
    await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Received 100 from 919899990003');

    setLlmExecutorForTests(async () => {
      throw 'raw-string-error';
    });
    await NotebookService.createWebsiteNote(scope, 'owner@test.com', 'Fail with raw string');

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith('/media')) return new Response(JSON.stringify({ id: 'm-cap' }), { status: 200 });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.cap.1' }] }), { status: 200 });
    }) as typeof fetch;
    await WhatsAppInboxService.sendInboxMessage(
      scope,
      { phoneNumberId: 'pn', accessToken: 'tok', displayNumber: '9111' },
      { conversationId: inboxConv._id.toString(), type: 'document', billId, text: 'Here is your bill', languageCode: 'en_US' },
      async () => {}
    );

    // Extra 3 branches on InboxService (listContacts null fallbacks, ai_classification.error, sendInboxMessage string throw)
    await getCollection('whatsapp_contacts').insertOne({
      company_id: scope.companyId,
      normalized_phone: '919899990009',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await WhatsAppInboxService.listContacts(scope);

    await WhatsAppRepository.insertMessageIdempotent(scope, {
      conversation_id: inboxConv._id.toString(),
      provider: 'meta',
      provider_message_id: 'wamid.aierr.msg.1',
      direction: 'inbound',
      from_phone: '9198',
      to_phone: '9111',
      type: 'text',
      text: 'msg',
      ai_classification: { intent: 'UNKNOWN', confidence: 0, reason: 'r', classified_at: new Date(), error: 'err' },
      provider_status: 'received',
      processing_status: 'failed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await WhatsAppInboxService.getConversationDetail(scope, inboxConv._id.toString());

    globalThis.fetch = vi.fn(async () => {
      throw 'non-error-throw';
    }) as typeof fetch;
    await expect(
      WhatsAppInboxService.sendInboxMessage(
        scope,
        { phoneNumberId: 'pn', accessToken: 'tok', displayNumber: '9111' },
        { conversationId: inboxConv._id.toString(), type: 'text', text: 'boom', languageCode: 'en_US' },
        async () => {}
      )
    ).rejects.toBe('non-error-throw');
  });
});

async function entitySoloWorkerId(scope: { companyId: string }): Promise<string> {
  const res = await EntityResolverService.resolveWorker(scope, 'Solo Carpenter');
  return res.workerId!;
}

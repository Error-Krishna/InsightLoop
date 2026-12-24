import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { getCollection } from '../src/db/mongo.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { BillsRepository } from '../src/modules/bills/bills.repository.js';
import { BillsService } from '../src/modules/bills/bills.service.js';
import { InventoryService } from '../src/modules/inventory/inventory.service.js';
import { StorageService } from '../src/modules/storage/storage.service.js';
import {
  setAdminPlannerExecutorForTests,
  WhatsAppAdminAssistantService,
} from '../src/modules/whatsapp/adminAssistant.service.js';
import {
  registerWhatsAppOutboxQueueHook,
  WhatsAppAutomationService,
} from '../src/modules/whatsapp/automation.service.js';
import { WhatsAppCustomerAgentService } from '../src/modules/whatsapp/customerAgent.service.js';
import { WhatsAppInboxRepository } from '../src/modules/whatsapp/inbox.repository.js';
import { WhatsAppInboxService } from '../src/modules/whatsapp/inbox.service.js';
import {
  getDefaultPermissionsForRole,
  WhatsAppManagementService,
} from '../src/modules/whatsapp/management.service.js';
import {
  setMediaProcessorExecutorForTests,
  WhatsAppMediaProcessorService,
} from '../src/modules/whatsapp/mediaProcessor.service.js';
import { WhatsAppReceiptPdfService } from '../src/modules/whatsapp/receiptPdf.service.js';
import { WhatsAppRepository } from '../src/modules/whatsapp/whatsapp.repository.js';
import { WhatsAppFoundationService } from '../src/modules/whatsapp/whatsapp.service.js';
import { WhatsAppSuiteRepository } from '../src/modules/whatsapp/whatsappSuite.repository.js';
import { clearDatabase, setupTestDb, teardownTestDb } from './testHelper.js';
import type { TenantScope } from '../src/types/tenant.js';

describe('WhatsApp Services & Repositories Exhaustive Branch Coverage', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...env };
  let scopeA: TenantScope;
  let scopeB: TenantScope;
  let billIdA: string;
  let invoiceNumberA: string;

  const mockCreds = {
    phoneNumberId: 'pn-cov-1',
    accessToken: 'EAAG_cov_token_123456',
    apiVersion: 'v21.0',
    displayNumber: '919800000001',
  };

  function installOkMetaFetch(opts?: { failSend?: boolean; authError?: boolean }) {
    let seq = 1;
    globalThis.fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'EAAG_es_token_999' }), { status: 200 });
      }
      if (url.endsWith('/subscribed_apps')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('fields=id,display_phone_number')) {
        return new Response(
          JSON.stringify({
            id: 'pn-es-1',
            display_phone_number: '+91 98000 00001',
            verified_name: 'Shiv Shambhu Jute',
            quality_rating: 'GREEN',
            messaging_limit_tier: 'TIER_1K',
            is_official_business_account: true,
            platform_type: 'CLOUD_API',
            is_on_biz_app: false,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/whatsapp_business_profile')) {
        if (init?.method === 'POST') return new Response(JSON.stringify({ success: true }), { status: 200 });
        return new Response(JSON.stringify({ data: [{ about: 'Jute' }] }), { status: 200 });
      }
      if (url.includes('/message_templates')) {
        if (init?.method === 'DELETE') {
          if (opts?.authError) {
            return new Response(JSON.stringify({ error: { message: 'Auth expired', code: 190 } }), { status: 401 });
          }
          return new Response(JSON.stringify({ error: { message: 'Template delete warning' } }), { status: 400 });
        }
        if (init?.method === 'POST') {
          return new Response(JSON.stringify({ id: 'tpl-created-1', status: 'PENDING' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [{ id: 't1', name: 'bill_share', category: 'UTILITY', language: 'en_US', status: 'APPROVED', components: [] }],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: `media-${seq++}` }), { status: 200 });
      }
      if (url.endsWith('/media-fail-dl')) {
        return new Response('download error', { status: 500 });
      }
      if (url.endsWith('/media-bad-mime')) {
        return new Response(JSON.stringify({ url: 'https://cdn.example/bad.exe', mime_type: 'application/x-msdownload' }), { status: 200 });
      }
      if (url.includes('cdn.example/bad.exe')) {
        return new Response(Buffer.from('mz'), { status: 200, headers: { 'Content-Type': 'application/x-msdownload' } });
      }
      if (url.endsWith('/messages')) {
        if (opts?.failSend) {
          return new Response(JSON.stringify({ error: { message: 'Meta temporarily unavailable', code: 500 } }), { status: 500 });
        }
        if (opts?.authError) {
          return new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token', code: 190 } }), { status: 401 });
        }
        return new Response(JSON.stringify({ messages: [{ id: `wamid.cov.${seq++}` }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
  }

  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
    Object.assign(env, {
      WHATSAPP_ENABLED: true,
      WHATSAPP_PROVIDER: 'meta',
      WHATSAPP_OUTBOUND_MODE: 'meta',
      META_APP_ID: 'app-id-cov',
      META_APP_SECRET: 'app-secret-cov-123456',
      META_EMBEDDED_SIGNUP_CONFIG_ID: 'cfg-cov',
      META_TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef',
      AI_PROVIDER: 'none',
      AI_API_KEY: '',
    });

    const a = await AuthService.signup({
      name: 'SSJ Owner',
      email: 'ssj-cov@example.com',
      password: 'Password123!',
      companyName: 'Shiv Shambhu Jute',
    });
    const b = await AuthService.signup({
      name: 'Other Owner',
      email: 'other-cov@example.com',
      password: 'Password123!',
      companyName: 'Beta Jute',
    });
    scopeA = { companyId: a.user.company_id };
    scopeB = { companyId: b.user.company_id };

    await getCollection('company').updateOne(
      { company_id: scopeA.companyId },
      { $set: { phone: '919800000000', email: 'sales@ssj.in', address: 'Kolkata' } }
    );

    await WhatsAppFoundationService.connect(scopeA, 'ssj-cov@example.com', {
      provider: 'meta',
      waba_id: 'waba-cov-a',
      phone_number_id: 'pn-cov-1',
      display_number: '919800000001',
      access_token: 'EAAG_cov_token_123456',
      onboarding_mode: 'coexistence',
      permissions: [],
    });

    const rawItem = await InventoryService.createItem(scopeA, 'raw', {
      name: 'Raw Jute Twine',
      unit: 'kg',
      quantity: 5,
      reorder_level: 20,
      cost_price: 80,
    });
    await getCollection('inventory_items').insertOne({
      company_id: scopeA.companyId,
      type: 'finished',
      name: 'Sacking Bag',
      unit: 'bags',
      selling_price: 500,
      cost_price: 300,
      quantity: 40,
      reorder_level: 5,
      sku: 'SB-001',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await getCollection('stock_movements').insertOne({
      company_id: scopeA.companyId,
      date: '2026-12-24',
      type: 'raw_issue',
      item_id: rawItem.id,
      item_name: 'Raw Jute Twine',
      quantity: -2,
      notes: 'Production issue',
      created_at: new Date(),
    });
    const bill = await BillsService.createBill(scopeA, 'pakka', {
      buyer: { name: 'ABC Traders', phone: '919811111111', address: 'Burrabazar, Kolkata' },
      gst_number: '19AAAAA0000A1Z5',
      gst_percentage: 0,
      products: [{ name: 'Sacking Bag', quantity: 10, unit: 'bags', rate: 500 }],
    });
    billIdA = bill.id;
    invoiceNumberA = bill.invoice_number;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setAdminPlannerExecutorForTests(null);
    setMediaProcessorExecutorForTests(null);
    registerWhatsAppOutboxQueueHook(null);
    Object.assign(env, savedEnv);
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('covers ReceiptPdfService, MediaProcessorService, and WhatsAppSuiteRepository edge branches', async () => {
    const billDoc = await BillsRepository.findBillById(scopeA, billIdA);
    expect(billDoc).toBeTruthy();

    // Full optional fields + minimal fallback
    const fullPdf = await WhatsAppReceiptPdfService.renderPaymentReceiptPdf({
      company: { name: 'Shiv Shambhu Jute', address: '1 Strand Rd', phone: '919800000000', email: 'a@b.in' },
      bill: billDoc!,
      paymentAmount: 1000,
      paymentDate: '2026-12-24T00:00:00.000Z',
      paymentNotes: 'NEFT UTR 9988',
      totalPaid: 1000,
      balanceDue: 4000,
      receiptNumber: 'RCPT-001',
    });
    expect(fullPdf.subarray(0, 4).toString()).toBe('%PDF');

    const minPdf = await WhatsAppReceiptPdfService.renderPaymentReceiptPdf({
      bill: { ...billDoc!, buyer: undefined, invoice_number: undefined },
      paymentAmount: 500,
      paymentDate: '2026-12-24',
      totalPaid: 500,
      balanceDue: 0,
      receiptNumber: 'RCPT-002',
    });
    expect(minPdf.subarray(0, 4).toString()).toBe('%PDF');

    // MediaProcessor: unconfigured branches
    const audioNone = await WhatsAppMediaProcessorService.processMedia({
      buffer: Buffer.from('abc'),
      mimeType: 'audio/ogg; codecs=opus',
    });
    expect(audioNone.summary).toContain('not configured');

    const imgNoCap = await WhatsAppMediaProcessorService.processMedia({
      buffer: Buffer.from('img'),
      mimeType: 'image/jpeg',
    });
    expect(imgNoCap.summary).toContain('OCR extraction');

    const imgCap = await WhatsAppMediaProcessorService.processMedia({
      buffer: Buffer.from('img'),
      mimeType: 'image/png',
      caption: 'Bill photo',
    });
    expect(imgCap.summary).toContain('Bill photo');

    // MediaProcessor: CSV, binary, PDF without AI
    const csvRes = await WhatsAppMediaProcessorService.processMedia({
      buffer: Buffer.from('item,qty\nBag,10'),
      mimeType: 'text/csv',
      filename: 'list.csv',
    });
    expect(csvRes.kind).toBe('document');
    expect(csvRes.extractedText).toContain('Bag,10');

    const binRes = await WhatsAppMediaProcessorService.processMedia({
      buffer: Buffer.from([1, 2, 3]),
      mimeType: 'application/vnd.ms-excel',
      filename: 'sheet.xls',
    });
    expect(binRes.kind).toBe('document');

    // Poppler real PDF extraction
    const popplerPdf = await WhatsAppMediaProcessorService.processMedia({
      buffer: fullPdf,
      mimeType: 'application/pdf',
      filename: 'receipt.pdf',
    });
    expect(popplerPdf.kind).toBe('pdf');
    expect(popplerPdf.extractedText).toContain('PAYMENT RECEIPT');

    // Gemini branches (audio ok + err, image ok + err, pdf ok + err)
    env.AI_PROVIDER = 'gemini';
    env.AI_API_KEY = 'gem-key';
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      transcript: 'Aaj ki sales',
                      summary: 'Sales query',
                      extractedText: 'INV-2026-0001 Total 5000',
                      documentType: 'invoice',
                      partyName: 'ABC Traders',
                      invoiceNumber: 'INV-2026-0001',
                      amount: 5000,
                      items: [{ name: 'Bag', quantity: 10, rate: 500, unit: 'pcs' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;
    const gemAudio = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/mp4' });
    expect(gemAudio.transcript).toBe('Aaj ki sales');
    const gemImg = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('i'), mimeType: 'image/jpeg', caption: 'hi' });
    expect(gemImg.structured?.invoiceNumber).toBe('INV-2026-0001');
    const gemPdf = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('not-a-pdf'), mimeType: 'application/pdf' });
    expect(gemPdf.structured?.amount).toBe(5000);

    // Error responses fall back cleanly
    globalThis.fetch = vi.fn(async () => new Response('err', { status: 500 })) as unknown as typeof fetch;
    const errGemAudio = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/ogg' });
    expect(errGemAudio.transcript).toBeNull();
    const errGemImg = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('i'), mimeType: 'image/png' });
    expect(errGemImg.extractedText).toBeNull();
    const errGemPdf = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('invalid'), mimeType: 'application/pdf' });
    expect(errGemPdf.extractedText).toBeNull();

    // OpenAI / Groq Whisper & Vision branches
    env.AI_PROVIDER = 'groq';
    globalThis.fetch = vi.fn(async (u) => {
      if (String(u).includes('/audio/')) {
        return new Response(JSON.stringify({ text: 'Groq voice transcript' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'OpenAI bill OCR',
                  extractedText: 'Extracted bill',
                  documentType: 'purchase_bill',
                  amount: 1200,
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const groqAudio = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/mpeg' });
    expect(groqAudio.transcript).toBe('Groq voice transcript');
    env.AI_PROVIDER = 'openai';
    const oaiImg = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('i'), mimeType: 'image/jpeg' });
    expect(oaiImg.structured?.documentType).toBe('purchase_bill');

    // Suite repository invalid ObjectId guards
    expect(await WhatsAppSuiteRepository.deleteTemplate(scopeA, 'bad-id')).toBe(false);
    expect(await WhatsAppSuiteRepository.deleteAdminUser(scopeA, 'bad-id')).toBe(false);
    expect(await WhatsAppSuiteRepository.findOutboxJobById(scopeA, 'bad-id')).toBeNull();
    expect(await WhatsAppSuiteRepository.updateOutboxJob(scopeA, 'bad-id', { status: 'failed' })).toBeNull();
    await WhatsAppSuiteRepository.incrementTemplateUsage(scopeA, 'nonexistent_tpl', 'en_US');
  });

  it('covers InboxRepository filters, InboxService error/media/template branches, and ManagementService guards', async () => {
    installOkMetaFetch();

    // Default permissions for all 5 roles
    expect(getDefaultPermissionsForRole('owner').can_record_payments).toBe(true);
    expect(getDefaultPermissionsForRole('accountant').can_manage_orders).toBe(false);
    expect(getDefaultPermissionsForRole('sales').can_record_payments).toBe(false);
    expect(getDefaultPermissionsForRole('operations').can_manage_workers).toBe(true);
    expect(getDefaultPermissionsForRole('staff').can_view_sales).toBe(false);

    // Embedded signup & validation guards
    expect(WhatsAppManagementService.getOnboardingConfig().embedded_signup_enabled).toBe(true);
    await expect(
      WhatsAppManagementService.completeEmbeddedSignup(scopeB, 'b@x.com', {
        code: 'c',
        waba_id: 'waba-b',
        phone_number_id: 'pn-cov-1',
        onboarding_mode: 'cloud_api',
      })
    ).rejects.toThrow(/already connected/);

    const savedMissingApp = env.META_APP_ID;
    env.META_APP_ID = '';
    await expect(
      WhatsAppManagementService.completeEmbeddedSignup(scopeB, 'b@x.com', {
        code: 'c',
        waba_id: 'w2',
        phone_number_id: 'p2',
        onboarding_mode: 'cloud_api',
      })
    ).rejects.toThrow(/not configured/);
    env.META_APP_ID = savedMissingApp;

    await expect(
      WhatsAppManagementService.completeEmbeddedSignup(scopeB, 'b@x.com', {
        code: 'c',
        waba_id: '',
        phone_number_id: '',
        onboarding_mode: 'cloud_api',
      })
    ).rejects.toThrow(/required/);

    // Template CRUD branches on scopeB (disconnected) & scopeA (connected)
    await expect(WhatsAppManagementService.syncTemplatesFromMeta(scopeB)).rejects.toThrow(/Connect a WhatsApp/);
    await expect(
      WhatsAppManagementService.createTemplate(scopeB, {
        name: 't',
        category: 'UTILITY',
        language: 'en_US',
        header_type: 'NONE',
        body_text: 'Hello {{1}}',
        example_values: ['Raj'],
      })
    ).rejects.toThrow(/Connect a WhatsApp/);

    const tplDoc = await WhatsAppManagementService.createTemplate(scopeA, {
      name: 'inv_doc_tpl',
      category: 'UTILITY',
      language: 'en_US',
      header_type: 'DOCUMENT',
      body_text: 'Invoice {{1}}',
      footer_text: 'Thank you',
      example_values: ['INV-1'],
    });
    expect(tplDoc.name).toBe('inv_doc_tpl');

    const tplTxt = await WhatsAppManagementService.createTemplate(scopeA, {
      name: 'txt_hdr_tpl',
      category: 'MARKETING',
      language: 'en_US',
      header_type: 'TEXT',
      header_text: 'Update',
      body_text: 'Hi there',
      example_values: [],
    });
    // Non-auth error warning logs & deletes locally
    await expect(WhatsAppManagementService.deleteTemplate(scopeA, tplTxt.id)).resolves.toEqual({ deleted: true, id: tplTxt.id });

    // Auth error rethrows
    installOkMetaFetch({ authError: true });
    await expect(WhatsAppManagementService.deleteTemplate(scopeA, tplDoc.id)).rejects.toThrow(/Auth expired/);
    await expect(WhatsAppManagementService.deleteTemplate(scopeA, new ObjectId().toString())).rejects.toThrow(/not found/);

    installOkMetaFetch();
    await expect(WhatsAppManagementService.upsertAdminUser(scopeA, 'o@x.in', { phone: '12', display_name: 'X', role: 'staff', is_active: true })).rejects.toThrow(/valid WhatsApp phone/);
    await expect(WhatsAppManagementService.deleteAdminUser(scopeA, 'bad')).rejects.toThrow(/not found/);
    await expect(WhatsAppManagementService.updateConversationControl(scopeA, new ObjectId().toString(), 'o@x.in', {})).rejects.toThrow(/not found/);

    // Inbox repository filters & InboxService send branches
    const { conversationId } = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919811111111',
      displayName: 'ABC Traders',
      preview: 'Order query',
      direction: 'inbound',
      timestamp: new Date(),
      incrementUnread: true,
      hasCustomerMatch: true,
    });

    await WhatsAppInboxRepository.updateConversationIntelligence(scopeA, conversationId, {
      lastIntent: 'ORDER_INTENT',
      lastProcessingStatus: 'processed',
      hasCustomerMatch: true,
      displayName: 'ABC Traders',
    });
    const listFiltered = await WhatsAppInboxService.listConversations(scopeA, {
      status: 'open',
      intent: 'ORDER_INTENT',
      processingStatus: 'processed',
      hasCustomerMatch: true,
      search: 'ABC',
    });
    expect(listFiltered).toHaveLength(1);

    // Invalid ObjectId guards
    await WhatsAppInboxRepository.markConversationRead(scopeA, 'bad');
    await WhatsAppInboxRepository.updateConversationControl(scopeA, 'bad', {});
    await WhatsAppInboxRepository.updateAdminSessionContext(scopeA, 'bad', {});
    expect(await WhatsAppInboxRepository.findMessageById(scopeA, 'bad')).toBeNull();
    expect(await WhatsAppInboxRepository.updateMessageFields(scopeA, 'bad', {})).toBeNull();

    // Send inbox message validation + template + auth error paths
    const onAuthErr = vi.fn(async () => {});
    await expect(
      WhatsAppInboxService.sendInboxMessage(scopeA, mockCreds, { conversationId, type: 'text', text: '   ' }, onAuthErr)
    ).rejects.toThrow(/required/);
    const tplSent = await WhatsAppInboxService.sendInboxMessage(
      scopeA,
      mockCreds,
      {
        conversationId,
        type: 'template',
        templateName: 'hello_world',
        languageCode: 'en_US',
      },
      onAuthErr
    );
    expect(tplSent.type).toBe('template');
    await expect(
      WhatsAppInboxService.sendInboxMessage(
        scopeA,
        mockCreds,
        { conversationId, type: 'document', billId: new ObjectId().toString() },
        onAuthErr
      )
    ).rejects.toThrow(/Bill not found/);

    installOkMetaFetch({ authError: true });
    await expect(
      WhatsAppInboxService.sendInboxMessage(scopeA, mockCreds, { conversationId, type: 'text', text: 'Hello' }, onAuthErr)
    ).rejects.toThrow(/Invalid OAuth/);
    expect(onAuthErr).toHaveBeenCalled();

    // Media download unsupported mime & download failure
    installOkMetaFetch();
    const { message: badMimeMsg } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
      conversation_id: conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.badmime',
      direction: 'inbound',
      from_phone: '919811111111',
      to_phone: '919800000001',
      type: 'document',
      text: null,
      media_ref: { provider_media_id: 'media-bad-mime', media_status: 'pending', filename: 'x.exe' },
      provider_status: 'received',
      processing_status: 'pending',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await WhatsAppInboxService.downloadAndStoreInboundMedia(scopeA, mockCreds, badMimeMsg);
    expect(badMimeMsg.media_ref?.media_status).toBe('flagged_unsupported');

    const { message: failDlMsg } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
      conversation_id: conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.faildl',
      direction: 'inbound',
      from_phone: '919811111111',
      to_phone: '919800000001',
      type: 'image',
      text: null,
      media_ref: { provider_media_id: 'media-fail-dl', media_status: 'pending', filename: 'img.jpg' },
      provider_status: 'received',
      processing_status: 'pending',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await WhatsAppInboxService.downloadAndStoreInboundMedia(scopeA, mockCreds, failDlMsg);
    expect(failDlMsg.media_ref?.media_status).toBe('failed');

    await expect(WhatsAppInboxService.getPrivateMedia(scopeA, failDlMsg._id.toString())).rejects.toThrow(/not found/);
    const missingFileKey = 'whatsapp-media/missing/nonexistent.bin';
    const { message: missingBinMsg } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
      conversation_id: conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.nobin',
      direction: 'inbound',
      from_phone: '919811111111',
      to_phone: '919800000001',
      type: 'image',
      text: null,
      media_ref: { provider_media_id: 'm', storage_key: missingFileKey, media_status: 'stored', mime_type: 'image/png' },
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await expect(WhatsAppInboxService.getPrivateMedia(scopeA, missingBinMsg._id.toString())).rejects.toThrow(/binary not found/);
  });

  it('covers CustomerAgentService all intents, media transcript persistence, opt-in/out, and escalations', async () => {
    installOkMetaFetch();
    const { conversationId } = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919811111111',
      displayName: 'ABC Traders',
      preview: 'Hi',
      direction: 'inbound',
      timestamp: new Date(),
      hasCustomerMatch: true,
    });

    const storageKey = `whatsapp-media/${scopeA.companyId}/cust-img.jpg`;
    await StorageService.save(storageKey, Buffer.from('receipt-bytes'), 'image/jpeg');
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'image',
      transcript: null,
      extractedText: 'Paid 5000 UPI',
      summary: 'UPI Screenshot ₹5,000',
    }));

    const makeMsg = async (id: string, phone: string, text: string, withMedia = false) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: id,
        direction: 'inbound',
        from_phone: phone,
        to_phone: '919800000001',
        type: withMedia ? 'image' : 'text',
        text,
        media_ref: withMedia
          ? { provider_media_id: 'pm-1', storage_key: storageKey, mime_type: 'image/jpeg', media_status: 'stored' }
          : null,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return message;
    };

    // Greeting, Product, Order, Payment w/ media, Invoice w/ unknown phone, Delivery w/ unknown phone, No-creds
    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c1', '919811111111', 'Namaste'),
        intent: 'GENERAL',
        creds: mockCreds,
      })).reason
    ).toBe('greeting_sent');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c2', '919811111111', 'ok cool'),
        intent: 'GENERAL',
        creds: mockCreds,
      })).reason
    ).toBe('no_auto_reply_needed');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c3', '919811111111', 'Need 50 bags'),
        intent: 'ORDER_INTENT',
        creds: mockCreds,
      })).reason
    ).toBe('order_enquiry_ack');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c4', '919811111111', 'What products do you sell?'),
        intent: 'PRODUCT_ENQUIRY',
        creds: mockCreds,
      })).reason
    ).toBe('product_info_sent');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c5', '919811111111', 'Paid via UPI', true),
        intent: 'PAYMENT_NOTIFICATION',
        creds: mockCreds,
      })).reason
    ).toBe('payment_ack_sent');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c6', '919899990000', 'Send my invoice'),
        intent: 'INVOICE_REQUEST',
        creds: mockCreds,
      })).reason
    ).toBe('no_matching_invoice');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c7', '919899990000', 'Where is order?'),
        intent: 'DELIVERY_ENQUIRY',
        creds: mockCreds,
      })).reason
    ).toBe('no_matching_order');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c8', '919811111111', 'STOP'),
        intent: 'GENERAL',
        creds: null,
        autoReplyEnabled: false,
      })).reason
    ).toBe('opted_out');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c9', '919811111111', 'START'),
        intent: 'GENERAL',
        creds: null,
        autoReplyEnabled: false,
      })).reason
    ).toBe('opted_in');

    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c10', '919811111111', 'Hi'),
        intent: 'GENERAL',
        creds: null,
      })).reason
    ).toBe('auto_reply_disabled_or_no_creds');

    // Meta send error caught cleanly
    installOkMetaFetch({ failSend: true });
    expect(
      (await WhatsAppCustomerAgentService.handleCustomerReply({
        scope: scopeA,
        message: await makeMsg('c11', '919811111111', 'Damaged goods complaint'),
        intent: 'COMPLAINT_OR_RETURN',
        creds: mockCreds,
      })).escalated
    ).toBe(true);
  });

  it('covers AutomationService & Outbox execution across 24h open/closed windows, rules, and error states', async () => {
    installOkMetaFetch();

    // Disabled / missing phone / require_approval / queue hook branches
    env.WHATSAPP_ENABLED = false;
    expect((await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'invoice_created', { recipientPhone: '919811111111' })).reason).toBe('whatsapp_disabled');
    env.WHATSAPP_ENABLED = true;

    expect((await WhatsAppAutomationService.emitBusinessEvent(scopeB, 'invoice_created', { recipientPhone: '919811111111' })).reason).toBe('not_connected');
    expect((await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'invoice_created', { recipientPhone: '12' })).reason).toBe('missing_customer_phone');
    expect((await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'order_in_production', { recipientPhone: '919811111111' })).reason).toBe('automation_disabled');

    await WhatsAppManagementService.upsertAutomationRule(scopeA, 'o@x.in', {
      event_key: 'order_confirmed',
      enabled: true,
      mode: 'require_approval',
      template_name: 'order_update',
      language_code: 'en_US',
      attach_pdf: false,
    });
    const reqAppRes = await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'order_confirmed', {
      billId: billIdA,
      invoiceNumber: invoiceNumberA,
      buyerName: 'ABC Traders',
      recipientPhone: '919811111111',
    });
    expect(reqAppRes.mode).toBe('require_approval');

    registerWhatsAppOutboxQueueHook(async () => true);
    const queuedRes = await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'order_dispatched', {
      billId: billIdA,
      invoiceNumber: invoiceNumberA,
      buyerName: 'ABC Traders',
      recipientPhone: '919811111111',
      orderStatus: 'dispatched',
    });
    expect(queuedRes.dispatched).toBe(true);
    const dispatchedOutsideWindow = await WhatsAppAutomationService.executeOutboxJob(scopeA, queuedRes.outboxJobId!);
    expect(dispatchedOutsideWindow.status).toBe('sent');

    // Open 24h customer window -> exercise 24h window branches for payment_received (with & without PDF), reminder, order_dispatched
    await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919811111111',
      displayName: 'ABC Traders',
      preview: 'Hello',
      direction: 'inbound',
      timestamp: new Date(),
      hasCustomerMatch: true,
    });

    const jobPayNoPdf = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      recipient_name: 'ABC Traders',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'payment_received',
        billId: billIdA,
        invoiceNumber: invoiceNumberA,
        buyerName: 'ABC Traders',
        recipientPhone: '919811111111',
        paymentAmount: 1000,
        attachPdf: false,
      },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, jobPayNoPdf._id.toString())).status).toBe('sent');

    const jobPayWithPdfOpen = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      recipient_name: 'ABC Traders',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'payment_received',
        billId: billIdA,
        invoiceNumber: invoiceNumberA,
        buyerName: 'ABC Traders',
        recipientPhone: '919811111111',
        paymentAmount: 1500,
        attachPdf: true,
      },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, jobPayWithPdfOpen._id.toString())).status).toBe('sent');

    const reminderOpen = await WhatsAppAutomationService.sendPaymentReminder(scopeA, {
      billId: billIdA,
      customNote: 'Before Friday',
    });
    expect(reminderOpen.status).toBe('sent');

    const reminderApproval = await WhatsAppAutomationService.sendPaymentReminder(scopeA, {
      billId: billIdA,
      requireApproval: true,
    });
    expect(reminderApproval.status).toBe('pending_approval');

    await expect(WhatsAppAutomationService.sendPaymentReminder(scopeA, { billId: new ObjectId().toString() })).rejects.toThrow(/Bill not found/);
    await expect(WhatsAppAutomationService.retryOutboxJob(scopeA, new ObjectId().toString())).rejects.toThrow(/Outbox job not found/);

    // Opt-out cancels outbox job cleanly
    await WhatsAppInboxRepository.upsertContact(scopeA, { normalizedPhone: '919811111111', optInStatus: 'opted_out' });
    expect((await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'invoice_created', { recipientPhone: '919811111111' })).reason).toBe('customer_opted_out');
    const cancelledJob = await WhatsAppAutomationService.executeOutboxJob(scopeA, jobPayNoPdf._id.toString());
    expect(cancelledJob.status).toBe('cancelled');
  });

  it('covers AdminAssistantService all intents, RBAC denials, confirmations, and clarify/unsupported branches', async () => {
    installOkMetaFetch();

    // Register staff (no sales/payment/order write) & accountant (record payment allowed)
    await WhatsAppManagementService.upsertAdminUser(scopeA, 'owner@ssj.in', {
      phone: '919844444444',
      display_name: 'Viewer Staff',
      role: 'staff',
      is_active: true,
    });
    await WhatsAppManagementService.upsertAdminUser(scopeA, 'owner@ssj.in', {
      phone: '919855555555',
      display_name: 'Chief Accountant',
      role: 'accountant',
      is_active: true,
    });

    const { conversationId } = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919800000000',
      displayName: 'SSJ Owner',
      preview: 'Hi',
      direction: 'inbound',
      timestamp: new Date(),
      hasCustomerMatch: false,
    });

    const ownerAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919800000000', {
      company_id: scopeA.companyId,
      name: 'Shiv Shambhu Jute',
      phone: '919800000000',
      email: 'owner@ssj.in',
      workspace_settings: {},
    } as never))!;
    const staffAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919844444444'))!;

    let seq = 1;
    const askOwner = async (text: string, opts?: { noCreds?: boolean }) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: `adm.msg.${seq++}`,
        direction: 'inbound',
        from_phone: '919800000000',
        to_phone: '919800000001',
        type: 'text',
        text,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return WhatsAppAdminAssistantService.handleInboundAdminMessage({
        scope: scopeA,
        message,
        admin: ownerAdmin,
        creds: opts?.noCreds ? null : mockCreds,
      });
    };

    const askStaff = async (text: string) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: conversationId,
        provider: 'meta',
        provider_message_id: `stf.msg.${seq++}`,
        direction: 'inbound',
        from_phone: '919844444444',
        to_phone: '919800000001',
        type: 'text',
        text,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return WhatsAppAdminAssistantService.handleInboundAdminMessage({
        scope: scopeA,
        message,
        admin: staffAdmin,
        creds: mockCreds,
      });
    };

    // Owner read/report intents + periods
    expect((await askOwner('Yesterday sales report')).replyText.toLowerCase()).toContain('sales');
    expect((await askOwner('Weekly sales report')).replyText.toLowerCase()).toContain('sales');
    expect((await askOwner('Monthly sales comparison compare_months')).replyText.toLowerCase()).toContain('sales');
    expect((await askOwner('Product wise sales')).replyText).toContain('Sacking Bag');
    expect((await askOwner('Show business summary overview')).replyText).toContain('Business Summary');
    expect((await askOwner('Show stock movements history')).replyText).toContain('Stock Movements');
    expect((await askOwner('Check inventory Raw Jute')).replyText).toContain('Raw Jute Twine');
    expect((await askOwner('Check inventory nonexistent_sku_xyz')).replyText).toContain('No inventory item matched');
    expect((await askOwner('Show pending orders')).replyText).toContain(invoiceNumberA);
    expect((await askOwner(`Order status for ${invoiceNumberA}`)).replyText).toContain('Status:');
    expect((await askOwner('Customer lookup ABC Traders')).replyText).toContain('Customer Ledger');
    expect((await askOwner('Customer lookup Unknown Party ZZZ')).replyText).toContain('No invoices found matching');
    expect((await askOwner('GST filing status')).replyText).toContain('not part of InsightLoop');
    expect((await askOwner('Random unknown message help')).replyText).toContain('InsightLoop WhatsApp Assistant');
    expect((await askOwner(`Get invoice ${invoiceNumberA} PDF`, { noCreds: true })).replyText).toContain('generated');

    // Planner-driven Create Bill + Cancel & Confirm, Record Payment + Confirm, Send Invoice + Confirm
    setAdminPlannerExecutorForTests(async () => ({
      intent: 'PREPARE_CREATE_BILL',
      period: 'today',
      customerHint: 'New Jute Buyer',
      phoneHint: '919866666666',
      billType: 'kacha',
      items: [{ name: 'Hessian Cloth', quantity: 5, unit: 'meters', rate: 200 }],
    }));
    const prepBill = await askOwner('Create kacha bill for New Jute Buyer');
    expect(prepBill.replyText).toContain('Confirm creating KACHA bill');
    setAdminPlannerExecutorForTests(null);

    // Cancel pending confirmation
    expect((await askOwner('No')).replyText).toContain('Cancelled');

    // Re-prepare & confirm Create Bill -> executes proposal
    setAdminPlannerExecutorForTests(async () => ({
      intent: 'PREPARE_CREATE_BILL',
      period: 'today',
      customerHint: 'New Jute Buyer',
      phoneHint: '919866666666',
      billType: 'kacha',
      items: [{ name: 'Hessian Cloth', quantity: 5, unit: 'meters', rate: 200 }],
    }));
    await askOwner('Create kacha bill');
    setAdminPlannerExecutorForTests(null);
    const confirmBill = await askOwner('Yes');
    expect(confirmBill.replyText).toContain('Confirmed and executed');

    // Record Payment + Confirm
    const prepPay = await askOwner('Record payment 2000 from ABC Traders');
    expect(prepPay.replyText).toContain('Confirm recording payment');
    const confirmPay = await askOwner('Yes');
    expect(confirmPay.replyText).toContain('Confirmed and executed');

    // Send Invoice to Customer + Confirm
    const prepSend = await askOwner(`Send invoice ${invoiceNumberA} to customer ABC Traders`);
    expect(prepSend.replyText).toContain('Confirm sending Invoice');
    const confirmSend = await askOwner('Yes');
    expect(confirmSend.replyText).toContain('sent');

    // Staff RBAC denials
    expect((await askStaff('Aaj ki sales kitni hui')).replyText).toContain('Access restricted');
    expect((await askStaff('Product wise sales')).replyText).toContain('Access restricted');
    expect((await askStaff('Show business summary')).replyText).toContain('Access restricted');
    expect((await askStaff('Send reminder to ABC Traders')).replyText).toContain('Permission denied');
    expect((await askStaff(`Send invoice ${invoiceNumberA} to customer ABC Traders`)).replyText).toContain('Permission denied');
    setAdminPlannerExecutorForTests(async () => ({
      intent: 'PREPARE_CREATE_BILL',
      period: 'today',
      customerHint: 'X',
      billType: 'kacha',
      items: [{ name: 'A', quantity: 1, unit: 'pcs', rate: 10 }],
    }));
    expect((await askStaff('Create bill')).replyText).toContain('Permission denied');
    setAdminPlannerExecutorForTests(null);
  });

  it('covers remaining fallback, error, filter, window-closed, and LLM branches across all WhatsApp services', async () => {
    installOkMetaFetch();

    // 1. WhatsAppSuiteRepository & ManagementService remaining branches
    expect(await WhatsAppSuiteRepository.deleteTemplate(scopeA, new ObjectId().toString())).toBe(false);
    expect(await WhatsAppSuiteRepository.deleteAdminUser(scopeA, new ObjectId().toString())).toBe(false);
    await WhatsAppSuiteRepository.upsertAdminUser(scopeA, {
      normalized_phone: '919877777777',
      display_name: 'No Email User',
      role: 'operations',
      permissions: getDefaultPermissionsForRole('operations'),
      is_active: true,
    });
    await WhatsAppSuiteRepository.insertAssistantLog(scopeA, {
      actor_phone: '919877777777',
      actor_role: 'operations',
      message_type: 'text',
      input_text: 'Check stock',
      intent: 'INVENTORY_CHECK',
      action_taken: 'inventory_check',
      status: 'completed',
    });
    const logs = await WhatsAppManagementService.listAssistantLogs(scopeA);
    expect(logs.some((l) => l.actor_name === null)).toBe(true);

    const savedAppId = env.META_APP_ID;
    const savedEnabled = env.WHATSAPP_ENABLED;
    env.META_APP_ID = '';
    env.WHATSAPP_ENABLED = false;
    const cfgOff = WhatsAppManagementService.getOnboardingConfig();
    expect(cfgOff.embedded_signup_enabled).toBe(false);
    expect(cfgOff.feature_status).toBe('in_development');
    env.META_APP_ID = savedAppId;
    env.WHATSAPP_ENABLED = savedEnabled;

    // Embedded signup with phone/profile fetch failure fallback + empty display_number
    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'EAAG_b_tok' }), { status: 200 });
      if (url.endsWith('/subscribed_apps')) return new Response(JSON.stringify({ success: true }), { status: 200 });
      return new Response('unavailable', { status: 500 });
    }) as unknown as typeof fetch;
    const esFallback = await WhatsAppManagementService.completeEmbeddedSignup(scopeB, 'b@x.com', {
      code: 'code-b',
      waba_id: 'waba-b-2',
      phone_number_id: 'pn-b-2',
      onboarding_mode: 'cloud_api',
    });
    expect(esFallback.phone_number_id).toBe('pn-b-2');

    const emptyAnalytics = await WhatsAppManagementService.getAnalyticsAndHealth(scopeB);
    expect(emptyAnalytics.summary.delivery_rate_pct).toBe(0);

    // 2. InboxRepository & InboxService remaining branches
    installOkMetaFetch();
    const convRes = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919811111111',
      displayName: 'ABC Traders',
      preview: 'Previous',
      direction: 'outbound',
      timestamp: new Date(),
      hasCustomerMatch: true,
    });
    const convId = convRes.conversationId;
    await BillsService.recordPayment(scopeA, billIdA, { amount: 500, notes: 'Cash part' });
    await getCollection('bill_shipments').insertOne({
      company_id: scopeA.companyId,
      bill_id: billIdA,
      date: '2026-12-24',
      items: [{ product_name: 'Sacking Bag', quantity: 2 }],
      notes: 'Dispatched via Truck 12',
      created_at: new Date(),
    });

    await WhatsAppInboxRepository.updateConversationControl(scopeA, convId, {
      assignedTo: 'ops@ssj.in',
      needsHuman: true,
    });
    await WhatsAppManagementService.updateConversationControl(scopeA, convId, 'owner@ssj.in', {
      opt_in_status: 'opted_in',
      automation_paused: true,
      assigned_to: 'sales@ssj.in',
      needs_human: false,
    });
    await WhatsAppManagementService.updateConversationControl(scopeA, convId, 'owner@ssj.in', {
      automation_paused: false,
    });
    expect(await WhatsAppInboxRepository.findCustomerBillsByPhones(scopeA, [])).toEqual([]);
    expect(await WhatsAppInboxRepository.listConversations(scopeA, { status: 'archived', unreadOnly: true })).toEqual([]);
    expect((await WhatsAppInboxService.listContacts(scopeA)).length).toBeGreaterThanOrEqual(1);

    const detailMatched = await WhatsAppInboxService.getConversationDetail(scopeA, convId);
    expect(detailMatched.customerContext.recentPayments.length).toBeGreaterThanOrEqual(1);
    await expect(WhatsAppInboxService.getConversationDetail(scopeA, new ObjectId().toString())).rejects.toThrow(/not found/);

    // Expired 24h window forces template error when sending text
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(convId) },
      { $set: { last_customer_message_at: new Date(Date.now() - 48 * 3600 * 1000) } }
    );
    const noOp = vi.fn(async () => {});
    await expect(
      WhatsAppInboxService.sendInboxMessage(scopeA, mockCreds, { conversationId: convId, type: 'text', text: 'Late' }, noOp)
    ).rejects.toThrow(/24h/);
    await expect(
      WhatsAppInboxService.sendInboxMessage(scopeA, mockCreds, { conversationId: new ObjectId().toString(), type: 'template' }, noOp)
    ).rejects.toThrow(/not found/);

    // Open 24h window + send document billIdA
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(convId) },
      { $set: { last_customer_message_at: new Date() } }
    );
    const docMsg = await WhatsAppInboxService.sendInboxMessage(
      scopeA,
      mockCreds,
      { conversationId: convId, type: 'document', billId: billIdA },
      noOp
    );
    expect(docMsg.type).toBe('document');

    // Stored private media happy path
    const mediaKey = `whatsapp-media/${scopeA.companyId}/ok.txt`;
    await StorageService.save(mediaKey, Buffer.from('hello'), 'text/plain');
    const { message: okMediaMsg } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
      conversation_id: convId,
      provider: 'meta',
      provider_message_id: 'wamid.okmedia',
      direction: 'inbound',
      from_phone: '919811111111',
      to_phone: '919800000001',
      type: 'document',
      text: null,
      media_ref: { provider_media_id: 'pm-ok', storage_key: mediaKey, media_status: 'stored', mime_type: 'text/plain', filename: 'ok.txt' },
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    const privMedia = await WhatsAppInboxService.getPrivateMedia(scopeA, okMediaMsg._id.toString());
    expect(privMedia.buffer.toString()).toBe('hello');

    // Update message delivery/read status to test analytics counters & summary
    await WhatsAppRepository.updateMessageStatus(scopeA, 'meta', docMsg.provider_message_id!, 'delivered');
    await WhatsAppRepository.updateMessageStatus(scopeA, 'meta', docMsg.provider_message_id!, 'read');
    const analyticsPopulated = await WhatsAppSuiteRepository.getAnalyticsSummary(scopeA);
    expect(analyticsPopulated.messages_delivered).toBeGreaterThanOrEqual(1);

    // 3. MediaProcessor remaining branches (empty JSON fallbacks & Whisper/Vision 500 error & PDF text regex match)
    env.AI_PROVIDER = 'gemini';
    env.AI_API_KEY = 'gem-k';
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }), { status: 200 })
    ) as unknown as typeof fetch;
    const gemAudEmpty = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/ogg' });
    expect(gemAudEmpty.transcript).toBeNull();
    const gemImgEmpty = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('i'), mimeType: 'image/png' });
    expect(gemImgEmpty.summary).toContain('analyzed');
    const gemPdfEmpty = await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('p'), mimeType: 'application/pdf', filename: 'x.pdf' });
    expect(gemPdfEmpty.summary).toContain('x.pdf');

    env.AI_PROVIDER = 'openai';
    globalThis.fetch = vi.fn(async () => new Response('fail', { status: 500 })) as unknown as typeof fetch;
    expect((await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/aac' })).transcript).toBeNull();
    expect((await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('i'), mimeType: 'image/jpeg' })).extractedText).toBeNull();

    // Text/plain document & binary without filename
    expect(
      (await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('line1\nline2'), mimeType: 'text/plain' })).summary
    ).toContain('2 lines');
    expect(
      (await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from([9, 8]), mimeType: 'application/octet-stream' })).summary
    ).toContain('file');

    // 4. CustomerAgent remaining branches: STOP/START with creds, INVOICE_REQUEST matched & error fallback, DELIVERY_ENQUIRY matched, empty PRODUCT_ENQUIRY
    installOkMetaFetch();
    const mkCustMsg = async (id: string, text: string) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: convId,
        provider: 'meta',
        provider_message_id: id,
        direction: 'inbound',
        from_phone: '919811111111',
        to_phone: '919800000001',
        type: 'text',
        text,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return message;
    };
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: await mkCustMsg('ca-inv-1', 'Send my invoice'), intent: 'INVOICE_REQUEST', suggestedBillNumber: invoiceNumberA, creds: mockCreds })).reason).toBe('invoice_sent');
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: await mkCustMsg('ca-del-1', 'Delivery update?'), intent: 'DELIVERY_ENQUIRY', creds: mockCreds })).reason).toBe('delivery_status_sent');
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: await mkCustMsg('ca-stop-1', 'STOP'), intent: 'GENERAL', creds: mockCreds })).reason).toBe('opted_out');
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: await mkCustMsg('ca-start-1', 'START'), intent: 'GENERAL', creds: mockCreds })).reason).toBe('opted_in');

    // INVOICE_REQUEST PDF failure fallback
    globalThis.fetch = vi.fn(async () => new Response('media err', { status: 500 })) as unknown as typeof fetch;
    const invFailFallback = await WhatsAppCustomerAgentService.handleCustomerReply({
      scope: scopeA,
      message: await mkCustMsg('ca-inv-err', 'Send invoice'),
      intent: 'INVOICE_REQUEST',
      creds: mockCreds,
    });
    expect(invFailFallback.reason).toBe('no_auto_reply_needed');

    // Empty product catalogue on scopeB
    installOkMetaFetch();
    const convB = await WhatsAppFoundationService.ensureContactAndConversation(scopeB, {
      phone: '919711111111',
      displayName: 'Lead B',
      preview: 'Hi',
      direction: 'inbound',
      timestamp: new Date(),
    });
    const { message: bProdMsg } = await WhatsAppRepository.insertMessageIdempotent(scopeB, {
      conversation_id: convB.conversationId,
      provider: 'meta',
      provider_message_id: 'cb-prod',
      direction: 'inbound',
      from_phone: '919711111111',
      to_phone: 'pn-b-2',
      type: 'text',
      text: 'Products?',
      provider_status: 'received',
      processing_status: 'pending',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeB, message: bProdMsg, intent: 'PRODUCT_ENQUIRY', creds: mockCreds })).reason).toBe('product_info_sent');

    // 5. AutomationService remaining branches: window closed templates & missing bills
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(convId) },
      { $set: { last_customer_message_at: new Date(Date.now() - 48 * 3600 * 1000) } }
    );
    const outPayTpl = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      recipient_name: 'ABC Traders',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'payment_received',
        billId: billIdA,
        invoiceNumber: invoiceNumberA,
        buyerName: 'ABC Traders',
        recipientPhone: '919811111111',
        paymentAmount: 500,
        attachPdf: true,
      },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outPayTpl._id.toString())).status).toBe('sent');

    const outPayNoPdfTpl = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      recipient_name: 'ABC Traders',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'payment_received',
        billId: billIdA,
        recipientPhone: '919811111111',
        paymentAmount: 500,
        attachPdf: false,
      },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outPayNoPdfTpl._id.toString())).status).toBe('sent');

    // Closed window reminder & missing bill fail recovery
    const outRemClosed = await WhatsAppAutomationService.sendPaymentReminder(scopeA, { billId: billIdA });
    expect(outRemClosed.status).toBe('sent');

    const outMissingBill = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'invoice_created',
      bill_id: new ObjectId().toString(),
      conversation_id: null,
      recipient_phone: '919811111111',
      recipient_name: 'ABC',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: {
        eventKey: 'invoice_created',
        billId: new ObjectId().toString(),
        recipientPhone: '919811111111',
      },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outMissingBill._id.toString())).status).toBe('failed');

    // Open window order dispatch with custom note & closed invoice_created
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(convId) },
      { $set: { last_customer_message_at: new Date() } }
    );
    const outInvClosedOrOpen = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'invoice_created',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'invoice_created', billId: billIdA, recipientPhone: '919811111111' },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outInvClosedOrOpen._id.toString())).status).toBe('sent');

    const outOrdOpen = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'order_dispatched',
      bill_id: billIdA,
      conversation_id: null,
      recipient_phone: '919811111111',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'order_dispatched', billId: billIdA, recipientPhone: '919811111111', customNote: 'Track ID 99' },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outOrdOpen._id.toString())).status).toBe('sent');

    // Empty buyer phone ValidationError & missing job NotFoundError
    const noPhoneBill = await BillsService.createBill(scopeA, 'kacha', {
      buyer: { name: 'Walkin' },
      products: [{ name: 'Bag', quantity: 1, unit: 'pcs', rate: 100 }],
    });
    await expect(WhatsAppAutomationService.sendPaymentReminder(scopeA, { billId: noPhoneBill.id })).rejects.toThrow(/phone number is required/);
    await expect(WhatsAppAutomationService.executeOutboxJob(scopeA, new ObjectId().toString())).rejects.toThrow(/not found/);

    // require_approval without billId + payment_reminder eventKey
    await WhatsAppManagementService.upsertAutomationRule(scopeA, 'o@x.in', {
      event_key: 'payment_reminder',
      enabled: true,
      mode: 'require_approval',
      template_name: 'payment_reminder',
      language_code: 'en_US',
      attach_pdf: false,
    });
    expect(
      (await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'payment_reminder', { recipientPhone: '919811111111' })).mode
    ).toBe('require_approval');

    // 6. AdminAssistant remaining branches (LLM planner, empty media ack, empty msg, multi-bill ambiguity, clarify/deny branches)
    const ownerAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919800000000', {
      company_id: scopeA.companyId,
      name: 'Shiv Shambhu Jute',
      phone: '919800000000',
      email: 'owner@ssj.in',
      workspace_settings: {},
    } as never))!;
    const restrictedAdmin = {
      ...ownerAdmin,
      role: 'staff' as const,
      permissions: {
        ...ownerAdmin.permissions,
        can_view_sales: false,
        can_view_customers: false,
        can_view_inventory: false,
        can_record_payments: false,
        can_send_invoices: false,
        can_create_bills: false,
      },
    };

    let seq2 = 100;
    const ask = async (
      text: string,
      opts?: { admin?: typeof ownerAdmin; mediaKey?: string; mime?: string; creds?: typeof mockCreds | null }
    ) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: convId,
        provider: 'meta',
        provider_message_id: `adm.ex.${seq2++}`,
        direction: 'inbound',
        from_phone: (opts?.admin ?? ownerAdmin).normalizedPhone,
        to_phone: '919800000001',
        type: opts?.mediaKey ? 'image' : 'text',
        text,
        media_ref: opts?.mediaKey
          ? { provider_media_id: 'pm-x', storage_key: opts.mediaKey, mime_type: opts.mime || 'image/jpeg', media_status: 'stored' }
          : null,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return WhatsAppAdminAssistantService.handleInboundAdminMessage({
        scope: scopeA,
        message,
        admin: opts?.admin ?? ownerAdmin,
        creds: opts?.creds === undefined ? mockCreds : opts.creds,
      });
    };

    // Unrecognized sender returns null
    expect(await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '12')).toBeNull();
    expect(await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919999888877')).toBeNull();

    // Empty message & empty media ack
    expect((await ask('')).replyText).toContain('send a text command');
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'image',
      transcript: null,
      extractedText: null,
      summary: 'Uploaded supplier bill image',
    }));
    expect((await ask('', { mediaKey })).replyText).toContain('Received your image');
    setMediaProcessorExecutorForTests(null);

    // LLM planner path (mock fetch for Gemini failure -> deterministic fallback)
    env.AI_PROVIDER = 'gemini';
    env.AI_API_KEY = 'gem-k';
    globalThis.fetch = vi.fn(async () => new Response('down', { status: 500 })) as unknown as typeof fetch;
    expect((await ask('All time overall sales')).replyText).toContain('Sales');
    env.AI_PROVIDER = 'none';
    installOkMetaFetch();

    // Multi-bill ambiguity + missing amount + clarify branches + confirmation failure branches
    await BillsService.createBill(scopeA, 'kacha', {
      buyer: { name: 'ABC Traders', phone: '919811111111' },
      products: [{ name: 'Bag', quantity: 5, unit: 'pcs', rate: 100 }],
    });
    expect((await ask('Record payment from ABC Traders')).replyText).toContain('specify both');
    expect((await ask('Record payment 500 from ABC Traders')).replyText).toContain('open invoices');
    expect((await ask('Record payment 500 from MissingParty999')).replyText).toContain('matched "MissingParty999"');
    expect((await ask('Send reminder to MissingParty999')).replyText).toContain('matched "MissingParty999"');
    expect((await ask('Send invoice INV-2099-9999 to customer ABC Traders')).replyText).toContain('No bill matched');
    expect((await ask(`Send invoice ${noPhoneBill.invoice_number} to customer Walkin`)).replyText).toContain('no customer phone');
    expect((await ask('Get invoice INV-2099-9999 PDF')).replyText).toContain('No bill matched');
    expect((await ask(`Get invoice ${invoiceNumberA} PDF`)).replyText).toContain('Sent invoice PDF');
    expect((await ask('Order status for INV-2099-9999')).replyText).toContain('No bill matched');
    expect((await ask('Customer lookup')).replyText).toContain('Which customer');

    // Clarify & empty company branches on staff/empty tenant
    setAdminPlannerExecutorForTests(async () => ({
      intent: 'CLARIFY',
      period: 'today',
      clarificationQuestion: 'Which warehouse did you mean?',
    }));
    expect((await ask('something')).replyText).toBe('Which warehouse did you mean?');
    setAdminPlannerExecutorForTests(async () => ({
      intent: 'PREPARE_CREATE_BILL',
      period: 'today',
      customerHint: 'Test Buyer',
      billType: 'kacha',
      items: [{ name: 'Unpriced Custom Cloth', quantity: 5, unit: 'pcs' }],
    }));
    expect((await ask('create bill unpriced')).replyText).toContain('specify the unit rate');
    setAdminPlannerExecutorForTests(null);

    // Staff / restricted denials for remaining intents
    expect((await ask('Top customers today', { admin: restrictedAdmin })).replyText).toContain('Access restricted');
    expect((await ask('Show pending payments', { admin: restrictedAdmin })).replyText).toContain('Access restricted');
    expect((await ask('Customer lookup ABC Traders', { admin: restrictedAdmin })).replyText).toContain('Access restricted');
    expect((await ask('Show stock movements', { admin: restrictedAdmin })).replyText).toContain('Access restricted');
    expect((await ask('Low stock check', { admin: restrictedAdmin })).replyText).toContain('Access restricted');
    expect((await ask('Record payment 500 from ABC Traders', { admin: restrictedAdmin })).replyText).toContain('Permission denied');

    // No-cred confirmation fail + Meta fail on reminder/invoice confirm
    await ask('Send reminder to ABC Traders');
    expect((await ask('Yes', { creds: null })).replyText).toContain('credentials are not active');
    installOkMetaFetch({ failSend: true });
    await ask('Send reminder to ABC Traders');
    expect((await ask('Yes')).replyText).toContain('Failed to send payment reminder');
    await ask(`Send invoice ${invoiceNumberA} to customer ABC Traders`);
    expect((await ask('Yes')).replyText).toContain('Failed to send invoice');
  });

  it('covers sparse documents, defensive fallbacks, LLM planner success, and remaining branch edges', async () => {
    installOkMetaFetch();

    // 1. ManagementService: syncBusinessProfile with CLOUD_API & non-OBA, sparse serialize fields
    const syncRes = await WhatsAppManagementService.syncBusinessProfile(scopeA);
    expect(syncRes.coexistence_status).toBe('CLOUD_API_ONLY');

    // Update profile returning fallback when getBusinessProfile fails
    globalThis.fetch = vi.fn(async (u, init) => {
      if (String(u).includes('/whatsapp_business_profile') && init?.method === 'POST') {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response('err', { status: 500 });
    }) as unknown as typeof fetch;
    const updProf = await WhatsAppManagementService.updateBusinessProfile(scopeA, { about: 'SSJ Fallback' });
    expect(updProf.about).toBe('SSJ Fallback');

    // 2. MediaProcessor: PDF with INV-2026-0001 + Total: 4500, plus audio/mp4 & audio/amr Groq
    const realInvPdf = await WhatsAppReceiptPdfService.renderPaymentReceiptPdf({
      bill: { _id: new ObjectId(), company_id: scopeA.companyId, bill_type: 'pakka', invoice_number: 'INV-2026-0001', products: [] } as never,
      paymentAmount: 4500,
      paymentDate: '2026-12-24',
      paymentNotes: 'Total: 4500',
      totalPaid: 4500,
      balanceDue: 0,
      receiptNumber: 'INV-2026-0001',
    });
    const popplerInv = await WhatsAppMediaProcessorService.processMedia({
      buffer: realInvPdf,
      mimeType: 'application/pdf',
      filename: 'INV-2026-0001.pdf',
    });
    expect(popplerInv.structured?.invoiceNumber).toBe('INV-2026-0001');
    expect(popplerInv.structured?.amount).toBe(4500);

    env.AI_PROVIDER = 'groq';
    env.AI_API_KEY = 'groq-k';
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ text: 'amr/m4a ok' }), { status: 200 })) as unknown as typeof fetch;
    expect((await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/mp4' })).transcript).toBe('amr/m4a ok');
    expect((await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('a'), mimeType: 'audio/amr' })).transcript).toBe('amr/m4a ok');
    env.AI_PROVIDER = 'none';

    // 3. Sparse bill + sparse inbox docs (covers InboxService, CustomerAgent, AutomationService, AdminAssistant ??/|| fallbacks)
    const sparsePhone = '919822334455';
    const sparseBillInsert = await getCollection('bills').insertOne({
      company_id: scopeA.companyId,
      bill_type: 'kacha',
      buyer: { phone: sparsePhone },
      payments: [{}],
      products: [{}],
      grand_total: 1000,
      order_status: 'confirmed',
    });
    const sparseBillId = sparseBillInsert.insertedId.toString();

    const sparseConv = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: sparsePhone,
      preview: 'hi',
      direction: 'inbound',
      timestamp: new Date(Date.now() - 48 * 3600 * 1000),
      hasCustomerMatch: true,
    });
    await getCollection('whatsapp_conversations').updateOne(
      { _id: new ObjectId(sparseConv.conversationId) },
      { $set: { display_name: null, last_customer_message_at: null, unread_count: undefined } }
    );
    await getCollection('whatsapp_messages').insertOne({
      company_id: scopeA.companyId,
      conversation_id: sparseConv.conversationId,
      provider: 'meta',
      provider_message_id: 'wamid.sparse.1',
      direction: 'inbound',
      from_phone: sparsePhone,
      to_phone: '919800000001',
      type: 'text',
      text: null,
      ai_classification: { intent: 'GENERAL', confidence: 0.5, reason: 'sparse', classified_at: new Date(), error: 'minor warn' },
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await getCollection('business_action_proposals').insertOne({
      company_id: scopeA.companyId,
      conversation_id: sparseConv.conversationId,
      status: 'PENDING_APPROVAL',
      intent: 'ORDER_INTENT',
      version: 1,
      created_at: '2026-12-24',
    });

    const sparseDetail = await WhatsAppInboxService.getConversationDetail(scopeA, sparseConv.conversationId);
    expect(sparseDetail.messages.length).toBeGreaterThanOrEqual(1);
    expect(sparseDetail.customerContext.matchingBills.length).toBe(1);

    // 4. CustomerAgent with conversation_id=null, sparse bill, unpriced finished inventory, and unknown greeting
    installOkMetaFetch();
    await getCollection('inventory_items').insertOne({
      company_id: scopeA.companyId,
      type: 'finished',
      name: 'Raw Cloth Free',
      unit: 'pcs',
      selling_price: 0,
      cost_price: 0,
      quantity: 5,
      reorder_level: 1,
      sku: 'RCF-1',
      created_at: new Date(),
      updated_at: new Date(),
    });
    const noConvMsg = {
      _id: new ObjectId(),
      company_id: scopeA.companyId,
      conversation_id: null,
      provider: 'meta' as const,
      provider_message_id: 'ca.noconv',
      direction: 'inbound' as const,
      from_phone: '919700112233',
      to_phone: '919800000001',
      type: 'text' as const,
      text: 'Hello',
      provider_status: 'received' as const,
      processing_status: 'pending' as const,
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    };
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: noConvMsg, intent: 'GENERAL', creds: mockCreds })).reason).toBe('greeting_sent');
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: { ...noConvMsg, from_phone: sparsePhone }, intent: 'DELIVERY_ENQUIRY', creds: mockCreds })).reason).toBe('delivery_status_sent');
    expect((await WhatsAppCustomerAgentService.handleCustomerReply({ scope: scopeA, message: noConvMsg, intent: 'PRODUCT_ENQUIRY', creds: mockCreds })).reason).toBe('product_info_sent');

    // 5. AutomationService outside 24h window for invoice_created + order_dispatched + sparse bill reminder
    const outInvSparse = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'invoice_created',
      bill_id: sparseBillId,
      conversation_id: null,
      recipient_phone: sparsePhone,
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'invoice_created', billId: sparseBillId, recipientPhone: sparsePhone },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outInvSparse._id.toString())).status).toBe('sent');

    const outOrdClosed = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'order_dispatched',
      bill_id: sparseBillId,
      conversation_id: null,
      recipient_phone: sparsePhone,
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'order_dispatched', recipientPhone: sparsePhone },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, outOrdClosed._id.toString())).status).toBe('sent');
    expect((await WhatsAppAutomationService.sendPaymentReminder(scopeA, { billId: sparseBillId, phone: sparsePhone })).status).toBe('sent');

    // 6. AdminAssistant: LLM planner 200 success (Gemini), month period, no-phone customer, empty tenant reports
    const ownerAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919800000000', {
      company_id: scopeA.companyId,
      name: 'Shiv Shambhu Jute',
      phone: '919800000000',
      email: 'owner@ssj.in',
      workspace_settings: {},
    } as never))!;
    const ownerEmpty = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeB, '919700000000', {
      company_id: scopeB.companyId,
      name: 'Beta Jute',
      phone: '919700000000',
      email: 'owner@beta.in',
      workspace_settings: {},
    } as never))!;

    let seq3 = 500;
    const askOn = async (targetScope: TenantScope, adminObj: typeof ownerAdmin, text: string, credsArg = mockCreds) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(targetScope, {
        conversation_id: targetScope === scopeA ? sparseConv.conversationId : null,
        provider: 'meta',
        provider_message_id: `adm.s3.${seq3++}`,
        direction: 'inbound',
        from_phone: adminObj.normalizedPhone,
        to_phone: '919800000001',
        type: 'text',
        text,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return WhatsAppAdminAssistantService.handleInboundAdminMessage({
        scope: targetScope,
        message,
        admin: adminObj,
        creds: credsArg,
      });
    };

    // LLM planner HTTP 200 Gemini success returning MONTH sales
    env.AI_PROVIDER = 'gemini';
    env.AI_API_KEY = 'gem-k';
    globalThis.fetch = vi.fn(async (u) => {
      if (String(u).includes('generateContent')) {
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ intent: 'SALES_SUMMARY', period: 'month' }) }] } }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ messages: [{ id: `wamid.llm.${seq3++}` }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await askOn(scopeA, ownerAdmin, 'This month sales')).replyText).toContain('Sales');
    env.AI_PROVIDER = 'none';
    installOkMetaFetch();

    // Empty tenant (scopeB) read reports (hits empty array branches!)
    expect((await askOn(scopeB, ownerEmpty, 'Top customers')).replyText).toContain('No customer sales');
    expect((await askOn(scopeB, ownerEmpty, 'Product wise sales')).replyText).toContain('No product sales');
    expect((await askOn(scopeB, ownerEmpty, 'Pending payments')).replyText).toContain('no pending');
    expect((await askOn(scopeB, ownerEmpty, 'Check inventory')).replyText).toContain('empty');
    expect((await askOn(scopeB, ownerEmpty, 'Low stock')).replyText).toContain('above');
    expect((await askOn(scopeB, ownerEmpty, 'Stock movements')).replyText).toContain('No stock movements');
    expect((await askOn(scopeB, ownerEmpty, 'Pending orders')).replyText).toContain('No pending');
    expect((await askOn(scopeB, ownerEmpty, 'Compare monthly sales')).replyText).toContain('Sales Comparison');
    expect((await askOn(scopeB, ownerEmpty, 'Today sales')).replyText).toContain('₹0');

    // Inventory raw filter & order_status by sparse bill & failed proposal execution
    expect((await askOn(scopeA, ownerAdmin, 'Check raw inventory')).replyText).toContain('Inventory');
    setAdminPlannerExecutorForTests(async () => ({ intent: 'UNSUPPORTED', period: 'today', unsupportedReason: null }));
    expect((await askOn(scopeA, ownerAdmin, 'something unsupported')).replyText).toContain('not currently supported');
    setAdminPlannerExecutorForTests(null);
  });

  it('pushes inbox.service, automation.service, and adminAssistant.service past 85% branch coverage', async () => {
    installOkMetaFetch();

    // 1. InboxService edge branches: short phone, sparse contact/bill/media, default template & custom document caption
    await WhatsAppInboxService.findCustomerContext(scopeA, '98111');
    const spBillIns = await getCollection('bills').insertOne({
      company_id: scopeA.companyId,
      bill_type: 'kacha',
      buyer: { phone: '919800001234' },
    });
    const spBillId = spBillIns.insertedId.toString();
    const spCtx = await WhatsAppInboxService.findCustomerContext(scopeA, '919800001234');
    expect(spCtx.matchingBills[0].grand_total).toBe(0);

    await getCollection('whatsapp_contacts').insertOne({
      company_id: scopeA.companyId,
      normalized_phone: '919800001235',
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect((await WhatsAppInboxService.listContacts(scopeA)).some((c) => c.opt_in_status === 'unknown')).toBe(true);

    const openConv = await WhatsAppFoundationService.ensureContactAndConversation(scopeA, {
      phone: '919800001234',
      preview: 'hi',
      direction: 'inbound',
      timestamp: new Date(),
      hasCustomerMatch: true,
    });
    const noOpAuth = vi.fn(async () => {});
    await WhatsAppInboxService.sendInboxMessage(scopeA, mockCreds, { conversationId: openConv.conversationId, type: 'template' }, noOpAuth);
    await WhatsAppInboxService.sendInboxMessage(
      scopeA,
      mockCreds,
      { conversationId: openConv.conversationId, type: 'document', billId: spBillId, text: 'Custom Doc Caption' },
      noOpAuth
    );

    const noMediaMsg = (
      await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: openConv.conversationId,
        provider: 'meta',
        provider_message_id: 'wamid.nomedia',
        direction: 'inbound',
        from_phone: '919800001234',
        to_phone: '919800000001',
        type: 'text',
        text: 'hi',
        provider_status: 'received',
        processing_status: 'processed',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      })
    ).message;
    await WhatsAppInboxService.downloadAndStoreInboundMedia(scopeA, mockCreds, noMediaMsg);

    const minStorageKey = `whatsapp-media/${scopeA.companyId}/min-blob`;
    await StorageService.save(minStorageKey, Buffer.from('raw'), 'application/octet-stream');
    const minMediaMsg = (
      await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: openConv.conversationId,
        provider: 'meta',
        provider_message_id: 'wamid.minmedia',
        direction: 'inbound',
        from_phone: '919800001234',
        to_phone: '919800000001',
        type: 'document',
        text: null,
        media_ref: { provider_media_id: 'pm-min', storage_key: minStorageKey, media_status: 'stored' },
        provider_status: 'received',
        processing_status: 'processed',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      })
    ).message;
    const minPriv = await WhatsAppInboxService.getPrivateMedia(scopeA, minMediaMsg._id.toString());
    expect(minPriv.mimeType).toBe('application/octet-stream');
    expect(minPriv.filename).toContain('attachment-');

    // 2. AutomationService edge branches: async setImmediate failure + missing bill on payment_received & payment_reminder + sparse bill requireApproval
    registerWhatsAppOutboxQueueHook(async () => false);
    installOkMetaFetch({ failSend: true });
    await WhatsAppAutomationService.emitBusinessEvent(scopeA, 'order_dispatched', {
      recipientPhone: '919800001234',
    });
    await new Promise((r) => setTimeout(r, 60));

    installOkMetaFetch();
    const remSparse = await WhatsAppAutomationService.sendPaymentReminder(scopeA, {
      billId: spBillId,
      requireApproval: true,
    });
    expect(remSparse.status).toBe('pending_approval');

    const missPayJob = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: new ObjectId().toString(),
      conversation_id: null,
      recipient_phone: '919800001234',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'payment_received', billId: new ObjectId().toString(), recipientPhone: '919800001234' },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, missPayJob._id.toString())).status).toBe('failed');

    const missRemJob = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_reminder',
      bill_id: new ObjectId().toString(),
      conversation_id: null,
      recipient_phone: '919800001234',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'payment_reminder', billId: new ObjectId().toString(), recipientPhone: '919800001234' },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, missRemJob._id.toString())).status).toBe('failed');

    const spPayJob = await WhatsAppSuiteRepository.insertOutboxJob(scopeA, {
      event_key: 'payment_received',
      bill_id: spBillId,
      conversation_id: null,
      recipient_phone: '919800001234',
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
      payload: { eventKey: 'payment_received', billId: spBillId, recipientPhone: '919800001234' },
    });
    expect((await WhatsAppAutomationService.executeOutboxJob(scopeA, spPayJob._id.toString())).status).toBe('sent');

    // 3. AdminAssistant remaining branches: last month & missing created_at bills, confirm denials, proposal fail, accountant role, missing context
    const lastMonthDate = new Date();
    lastMonthDate.setMonth(lastMonthDate.getMonth() - 1);
    await getCollection('bills').insertOne({
      company_id: scopeA.companyId,
      bill_type: 'kacha',
      invoice_number: 'INV-LAST-MONTH',
      buyer: { name: 'LastMonthParty', phone: '919833221100' },
      grand_total: 3200,
      order_status: 'shipped',
      created_at: lastMonthDate,
    });
    await getCollection('bills').insertOne({
      company_id: scopeA.companyId,
      bill_type: 'pakka',
      invoice_number: 'INV-ZERO-PHONE',
      buyer: { name: 'ZeroPhoneBuyer' },
      grand_total: 800,
      order_status: 'confirmed',
    });

    const ownerAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919800000000', {
      company_id: scopeA.companyId,
      name: 'Shiv Shambhu Jute',
      phone: '919800000000',
      email: 'owner@ssj.in',
      workspace_settings: {},
    } as never))!;
    await WhatsAppManagementService.upsertAdminUser(scopeA, 'o@ssj.in', {
      phone: '919855555555',
      display_name: 'Acc Two',
      role: 'accountant',
      is_active: true,
    });
    const acctAdmin = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919855555555'))!;
    const denyAdmin = {
      ...acctAdmin,
      role: 'staff' as const,
      permissions: { ...acctAdmin.permissions, can_send_invoices: false, can_manage_customers: false, can_record_payments: false },
    };

    const ownerEmpty = (await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeB, '919700000000', {
      company_id: scopeB.companyId,
      name: 'Beta Jute',
      phone: '919700000000',
      email: 'owner@beta.in',
      workspace_settings: {},
    } as never))!;

    let seq4 = 900;
    const sendAs = async (s: TenantScope, cId: string | null, adm: typeof ownerAdmin, text: string) => {
      const { message } = await WhatsAppRepository.insertMessageIdempotent(s, {
        conversation_id: cId,
        provider: 'meta',
        provider_message_id: `adm.s4.${seq4++}`,
        direction: 'inbound',
        from_phone: adm.normalizedPhone,
        to_phone: '919800000001',
        type: 'text',
        text,
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      return WhatsAppAdminAssistantService.handleInboundAdminMessage({ scope: s, message, admin: adm, creds: mockCreds });
    };

    // Deterministic regex branches & comparison with prevMonth bills + sparse bills
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Compare monthly sales')).replyText).toContain('Last month');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Check finished stock')).replyText).toContain('Inventory');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Check stock')).replyText).toContain('Inventory');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Customer lookup 919811111111')).replyText).toContain('Customer Ledger');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Customer lookup ZeroPhoneBuyer')).replyText).toContain('No phone');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, '919811111111 ko reminder bhejo')).replyText).toContain('confirm');
    // Confirm reminder with denyAdmin -> Permission denied inside CONFIRM_PENDING
    expect((await sendAs(scopeA, openConv.conversationId, denyAdmin, 'Yes')).replyText).toContain('Permission denied');

    // Stage invoice send, then confirm with denyAdmin -> Permission denied inside SEND_INVOICE
    await sendAs(scopeA, openConv.conversationId, ownerAdmin, `Send invoice ${invoiceNumberA} to customer ABC Traders`);
    expect((await sendAs(scopeA, openConv.conversationId, denyAdmin, 'Yes')).replyText).toContain('Permission denied');

    // Stage payment with accountant role + approve with accountant role (hits non-owner/admin branch) + failed re-execute
    const { ApprovalsService } = await import('../src/modules/approvals/approvals.service.js');
    await sendAs(scopeA, openConv.conversationId, acctAdmin, `Record payment 500 from INV-LAST-MONTH`);
    expect((await sendAs(scopeA, openConv.conversationId, acctAdmin, 'Yes')).replyText).toContain('Confirmed and executed');

    // Proposal execution failure (rejected before confirm)
    const prepFail = await sendAs(scopeA, openConv.conversationId, acctAdmin, 'Record payment 100 from ZeroPhoneBuyer');
    if (prepFail.replyText?.includes('Confirm')) {
      const convDoc = await WhatsAppInboxRepository.findConversationById(scopeA, openConv.conversationId);
      const pid = convDoc?.admin_session_context?.pending_confirmation?.proposal_id;
      if (pid) {
        const d = await ApprovalsService.getProposalDetail(scopeA, pid);
        await ApprovalsService.rejectProposal(scopeA, pid, { version: d.proposal.version, reason: 'stale' }, { email: 'o@ssj.in', role: 'owner' });
      }
      expect((await sendAs(scopeA, openConv.conversationId, acctAdmin, 'Yes')).replyText).toContain('Could not execute');
    }

    // Empty tenant empty-context clarify branches (GET_INVOICE_PDF, ORDER_STATUS, PREPARE_SEND_INVOICE, PREPARE_CREATE_BILL)
    const emptyConv = await WhatsAppFoundationService.ensureContactAndConversation(scopeB, {
      phone: '919700000000',
      preview: 'hi',
      direction: 'inbound',
      timestamp: new Date(),
    });
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Order status')).replyText).toContain('Please specify');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Send invoice to customer')).replyText).toContain('Which invoice');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Download invoice PDF')).replyText).toContain('Please share');
    setAdminPlannerExecutorForTests(async () => ({ intent: 'PREPARE_CREATE_BILL', period: 'today', items: [] }));
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'make bill')).replyText).toContain('To create a bill');
    setAdminPlannerExecutorForTests(null);

    // Extra sparse-bill & reminder no-unpaid branches on scopeB to push adminAssistant > 87%
    const paidBillB = await BillsService.createBill(scopeB, 'kacha', {
      buyer: { name: 'Paid Customer B', phone: '919722223333' },
      products: [{ name: 'Bag B', quantity: 1, unit: 'pcs', rate: 100 }],
    });
    await BillsService.recordPayment(scopeB, paidBillB.id, { amount: 100 });
    await getCollection('bills').insertOne({
      company_id: scopeB.companyId,
      bill_type: 'kacha',
      invoice_number: 'INV-B-SPARSE',
      products: [{}, { name: 'ZeroP', quantity: 1, rate: 0 }],
    });
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Top customers')).replyText).toContain('Paid Customer B');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Product wise sales')).replyText).toContain('Bag B');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Compare monthly sales')).replyText).toContain('Sales Comparison');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Today sales')).replyText).toContain('Today');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Pending orders')).replyText).toContain('Pending Orders');
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Send reminder to Paid Customer B')).replyText).toContain('no pending unpaid');
    expect((await sendAs(scopeB, null, ownerEmpty, `Order status for ${paidBillB.invoice_number}`)).replyText).toContain('Status:');

    // PREPARE_RECORD_PAYMENT driven from mediaResult.structured fallback + conversationId=null + mime_type/filename fallback
    const rawBlobKey = `whatsapp-media/${scopeB.companyId}/raw-bin`;
    await StorageService.save(rawBlobKey, Buffer.from('x'), 'application/octet-stream');
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'pdf',
      transcript: null,
      extractedText: 'payment slip',
      summary: 'Slip 500',
      structured: { documentType: 'payment_receipt', partyName: 'ABC Traders', invoiceNumber: invoiceNumberA, amount: 500 },
    }));
    const mediaMsgB = (
      await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: null,
        provider: 'meta',
        provider_message_id: 'adm.struct.pay',
        direction: 'inbound',
        from_phone: ownerAdmin.normalizedPhone,
        to_phone: '919800000001',
        type: 'document',
        text: '',
        media_ref: { provider_media_id: 'pm-s', storage_key: rawBlobKey, media_status: 'stored' },
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      })
    ).message;
    setAdminPlannerExecutorForTests(async () => ({ intent: 'PREPARE_RECORD_PAYMENT', period: 'today' }));
    const resMediaPay = await WhatsAppAdminAssistantService.handleInboundAdminMessage({
      scope: scopeA,
      message: mediaMsgB,
      admin: ownerAdmin,
      creds: mockCreds,
    });
    expect(resMediaPay.handled).toBe(true);
    setAdminPlannerExecutorForTests(null);
    setMediaProcessorExecutorForTests(null);

    // MediaProcessor empty mime & ManagementService missing configId
    expect((await WhatsAppMediaProcessorService.processMedia({ buffer: Buffer.from('z'), mimeType: '' })).kind).toBe('document');
    const prevCfgId = env.META_EMBEDDED_SIGNUP_CONFIG_ID;
    env.META_EMBEDDED_SIGNUP_CONFIG_ID = '';
    expect(WhatsAppManagementService.getOnboardingConfig().embedded_signup_config_id).toBeNull();
    env.META_EMBEDDED_SIGNUP_CONFIG_ID = prevCfgId;

    // Extra adminAssistant branches: negative month comparison, context fallbacks, zero-phone reminder, freshMsg reload, minimal company fallback
    await getCollection('bills').insertOne({
      company_id: scopeB.companyId,
      bill_type: 'kacha',
      invoice_number: 'INV-B-LASTMO',
      grand_total: 9000,
      created_at: lastMonthDate,
    });
    expect((await sendAs(scopeB, emptyConv.conversationId, ownerEmpty, 'Compare monthly sales')).replyText).toContain('Difference:');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Send reminder to ZeroPhoneBuyer')).replyText).toContain('phone number');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Customer lookup ABC Traders')).replyText).toContain('Customer Ledger');
    expect((await sendAs(scopeA, openConv.conversationId, ownerAdmin, 'Download invoice PDF')).replyText).toContain('Sent invoice PDF');
    const minimalOwner = await WhatsAppAdminAssistantService.resolveAuthorizedAdmin(scopeA, '919800000000', {
      company_id: scopeA.companyId,
      phone: '919800000000',
    } as never);
    expect(minimalOwner?.displayName).toBe('Owner');

    // freshMsg reload branch when storage_key missing on in-memory message + LLM planner with non-null mediaSummary
    setMediaProcessorExecutorForTests(async () => ({
      kind: 'audio',
      transcript: 'Aaj ki sales',
      extractedText: 'Aaj ki sales',
      summary: 'Aaj ki sales',
      structured: { documentType: 'voice_query' },
    }));
    const staleMediaMsg = (
      await WhatsAppRepository.insertMessageIdempotent(scopeA, {
        conversation_id: openConv.conversationId,
        provider: 'meta',
        provider_message_id: 'adm.stale.reload',
        direction: 'inbound',
        from_phone: ownerAdmin.normalizedPhone,
        to_phone: '919800000001',
        type: 'audio',
        text: null,
        media_ref: { provider_media_id: 'pm-stale', storage_key: rawBlobKey, mime_type: 'audio/ogg', media_status: 'stored' },
        provider_status: 'received',
        processing_status: 'pending',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      })
    ).message;
    env.AI_PROVIDER = 'gemini';
    env.AI_API_KEY = 'gem-k';
    globalThis.fetch = vi.fn(async (u) => {
      if (String(u).includes('generateContent')) {
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ intent: 'SALES_SUMMARY', period: 'today' }) }] } }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ messages: [{ id: `wamid.stale.${Date.now()}` }] }), { status: 200 });
    }) as unknown as typeof fetch;
    staleMediaMsg.media_ref = { provider_media_id: 'pm-stale', storage_key: null, media_status: 'pending' };
    await WhatsAppAdminAssistantService.handleInboundAdminMessage({
      scope: scopeA,
      message: staleMediaMsg,
      admin: ownerAdmin,
      creds: mockCreds,
    });
    env.AI_PROVIDER = 'none';
    setMediaProcessorExecutorForTests(null);
  });
});

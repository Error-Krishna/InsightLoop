import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Collection } from 'mongodb';
import request from 'supertest';
import { app } from '../src/app.js';
import { getCollection } from '../src/db/mongo.js';
import { encryptSecret, decryptSecret } from '../src/utils/tokenCrypto.js';
import { createTestUser, setupTestDb, teardownTestDb } from './testHelper.js';

function signPayload(rawBody: string, secret: string): string {
  const hex = crypto.createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return `sha256=${hex}`;
}

describe('M1: Meta WhatsApp Foundation (Connections, Encryption, Signed Webhooks, Dedup & Status)', () => {
  let companyAId: string;
  let tokenA: string;
  let companyBId: string;
  let tokenB: string;
  const oldEnv = { ...process.env };

  beforeAll(async () => {
    process.env.META_APP_SECRET = 'test-meta-app-secret-for-hmac-verification';
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'test-meta-verify-token-123';
    process.env.META_GRAPH_API_VERSION = 'v24.0';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'test-encryption-key-at-least-32-chars-long';

    await setupTestDb();
    const userA = await createTestUser();
    companyAId = userA.companyId;
    tokenA = userA.token;

    const userB = await createTestUser();
    companyBId = userB.companyId;
    tokenB = userB.token;
  });

  afterAll(async () => {
    process.env = oldEnv;
    await teardownTestDb();
  });

  it('encrypts and decrypts secrets with AES-256-GCM and rejects tampering', () => {
    const token = 'EAAB_super_secret_meta_token_value';
    const key = 'another-32-character-encryption-key-01';
    const encrypted = encryptSecret(token, key);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain(token);
    expect(decryptSecret(encrypted, key)).toBe(token);

    const tampered = encrypted.slice(0, -2) + (encrypted.endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('verifies Meta GET webhook challenge and rejects mismatched tokens', async () => {
    const okRes = await request(app)
      .get('/api/v1/webhooks/whatsapp')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'test-meta-verify-token-123',
        'hub.challenge': 'challenge_987654',
      });
    expect(okRes.status).toBe(200);
    expect(okRes.text).toBe('challenge_987654');

    const badRes = await request(app)
      .get('/api/v1/webhooks/whatsapp')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'wrong-token',
        'hub.challenge': 'challenge_987654',
      });
    expect(badRes.status).toBe(403);
  });

  it('returns NOT_CONNECTED initially, connects safely without leaking tokens, and enforces phone_number_id uniqueness', async () => {
    const initial = await request(app)
      .get('/api/v1/whatsapp/connection')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(initial.status).toBe(200);
    expect(initial.body.status).toBe('NOT_CONNECTED');
    expect(initial.body.connected).toBe(false);
    expect(initial.body.token_configured).toBe(false);

    const secretToken = 'EAAB_company_a_secret_access_token_xyz';
    const connectRes = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        provider: 'meta',
        onboarding_mode: 'manual_pilot',
        waba_id: 'waba-m1-a',
        phone_number_id: 'pn-m1-a',
        display_number: '9876543210',
        access_token: secretToken,
        permissions: ['whatsapp_business_messaging'],
      });

    expect(connectRes.status).toBe(200);
    expect(connectRes.body.status).toBe('CONNECTED');
    expect(connectRes.body.connected).toBe(true);
    expect(connectRes.body.display_number).toBe('919876543210');
    expect(connectRes.body.token_configured).toBe(true);
    expect(JSON.stringify(connectRes.body)).not.toContain(secretToken);
    expect(connectRes.body.encrypted_access_token).toBeUndefined();

    // Stored record in MongoDB must have encrypted token, never plaintext
    const stored = await getCollection('whatsapp_connections').findOne({ company_id: companyAId });
    expect(stored).toBeTruthy();
    expect(stored?.encrypted_access_token).toBeTruthy();
    expect(stored?.encrypted_access_token).not.toBe(secretToken);

    // Company B cannot claim the same active phone_number_id
    const conflictRes = await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        provider: 'meta',
        onboarding_mode: 'manual_pilot',
        waba_id: 'waba-m1-b',
        phone_number_id: 'pn-m1-a',
        display_number: '9876543210',
        access_token: 'EAAB_company_b_token_value_12345',
      });
    expect(conflictRes.status).toBe(409);
  });

  it('rejects unsigned or tampered POST webhooks, quarantines unknown tenants, and deduplicates valid inbound & echo events', async () => {
    const rawPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-m1-a',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '919876543210',
                  phone_number_id: 'pn-m1-a',
                },
                contacts: [{ profile: { name: 'Ramesh Textiles' }, wa_id: '919811112222' }],
                messages: [
                  {
                    from: '919811112222',
                    id: 'wamid.INBOUND_001',
                    timestamp: '1733090000',
                    type: 'text',
                    text: { body: 'Need 200 jute bags size 16x20' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    // 1. Missing signature rejected
    const noSig = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .send(rawPayload);
    expect(noSig.status).toBe(401);

    // 2. Wrong signature rejected
    const badSig = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawPayload, 'wrong-secret'))
      .send(rawPayload);
    expect(badSig.status).toBe(401);

    // 3. Valid signature accepted and stored under Company A only
    const validRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawPayload, process.env.META_APP_SECRET!))
      .send(rawPayload);
    expect(validRes.status).toBe(200);
    expect(validRes.body.duplicate).toBe(false);
    expect(validRes.body.processedMessages).toBe(1);

    // 4. Duplicate webhook replay is ignored idempotently
    const dupRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawPayload, process.env.META_APP_SECRET!))
      .send(rawPayload);
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.duplicate).toBe(true);
    expect(dupRes.body.processedMessages).toBe(0);

    const companyAMsgs = await getCollection('whatsapp_messages').find({ company_id: companyAId }).toArray();
    const companyBMsgs = await getCollection('whatsapp_messages').find({ company_id: companyBId }).toArray();
    expect(companyAMsgs).toHaveLength(1);
    expect(companyAMsgs[0].direction).toBe('inbound');
    expect(companyAMsgs[0].text).toBe('Need 200 jute bags size 16x20');
    expect(companyBMsgs).toHaveLength(0);

    // 5. Owner echo webhook stores distinct direction = 'owner_echo'
    const echoPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-m1-a',
          changes: [
            {
              field: 'smb_message_echoes',
              value: {
                metadata: { phone_number_id: 'pn-m1-a', display_phone_number: '919876543210' },
                message_echoes: [
                  {
                    from: '919876543210',
                    to: '919811112222',
                    id: 'wamid.ECHO_001',
                    timestamp: '1733090100',
                    type: 'text',
                    text: { body: 'Confirmed rate Rs 45' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const echoRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(echoPayload, process.env.META_APP_SECRET!))
      .send(echoPayload);
    expect(echoRes.status).toBe(200);
    expect(echoRes.body.processedMessages).toBe(1);

    const echoDoc = await getCollection('whatsapp_messages').findOne({
      company_id: companyAId,
      provider_message_id: 'wamid.ECHO_001',
    });
    expect(echoDoc?.direction).toBe('owner_echo');

    // 6. Unknown phone_number_id is quarantined and never assigned to Company A or B
    const unknownPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-unknown',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-unknown-999' },
                messages: [
                  {
                    from: '919900000000',
                    id: 'wamid.UNKNOWN_001',
                    timestamp: '1733090200',
                    type: 'text',
                    text: { body: 'Should be quarantined' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const unknownRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(unknownPayload, process.env.META_APP_SECRET!))
      .send(unknownPayload);
    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.quarantinedEvents).toBe(1);
    expect(unknownRes.body.processedMessages).toBe(0);

    const quarantinedEvent = await getCollection('whatsapp_webhook_events').findOne({
      phone_number_id: 'pn-unknown-999',
    });
    expect(quarantinedEvent?.company_id).toBeNull();
    expect(quarantinedEvent?.processing_state).toBe('quarantined_unknown_tenant');
  });

  it('sends outbound test message via Meta Graph API, tracks delivery status updates, flags REAUTH_REQUIRED on auth error, and preserves history on disconnect', async () => {
    const originalFetch = global.fetch;
    global.fetch = (async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.OUTBOUND_TEST_001' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const sendRes = await request(app)
        .post('/api/v1/whatsapp/test-send')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          to_phone: '9811112222',
          mode: 'text',
          text: 'Hello from Meta test setup',
        });
      expect(sendRes.status).toBe(200);
      expect(sendRes.body.providerMessageId).toBe('wamid.OUTBOUND_TEST_001');
      expect(sendRes.body.status).toBe('sent');
    } finally {
      global.fetch = originalFetch;
    }

    // Webhook status update: delivered
    const deliveredPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-m1-a',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-m1-a' },
                statuses: [
                  {
                    id: 'wamid.OUTBOUND_TEST_001',
                    status: 'delivered',
                    timestamp: '1733090300',
                    recipient_id: '919811112222',
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const deliveredRes = await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(deliveredPayload, process.env.META_APP_SECRET!))
      .send(deliveredPayload);
    expect(deliveredRes.status).toBe(200);
    expect(deliveredRes.body.processedStatuses).toBe(1);

    const outMsg = await getCollection('whatsapp_messages').findOne({
      company_id: companyAId,
      provider_message_id: 'wamid.OUTBOUND_TEST_001',
    });
    expect(outMsg?.provider_status).toBe('delivered');

    // Auth error (OAuth code 190) marks connection REAUTH_REQUIRED and stops further sends
    global.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const revokedSend = await request(app)
        .post('/api/v1/whatsapp/test-send')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ to_phone: '9811112222', mode: 'text', text: 'Should trigger reauth' });
      expect(revokedSend.status).toBe(400);
    } finally {
      global.fetch = originalFetch;
    }

    const statusAfterRevoke = await request(app)
      .get('/api/v1/whatsapp/connection')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(statusAfterRevoke.body.status).toBe('REAUTH_REQUIRED');

    const blockedSend = await request(app)
      .post('/api/v1/whatsapp/test-send')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ to_phone: '9811112222', mode: 'text', text: 'Should be blocked' });
    expect(blockedSend.status).toBe(400);
    expect(blockedSend.body.detail).toMatch(/expired or was revoked/i);

    // Controlled disconnect preserves historical messages
    const disconnectRes = await request(app)
      .post('/api/v1/whatsapp/disconnect')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(disconnectRes.status).toBe(200);
    expect(disconnectRes.body.status).toBe('DISCONNECTED');
    expect(disconnectRes.body.connected).toBe(false);

    const retainedMessages = await getCollection('whatsapp_messages').countDocuments({ company_id: companyAId });
    expect(retainedMessages).toBeGreaterThanOrEqual(3);
  });

  it('covers MetaWhatsAppAdapter message/media/interactive/button/status parsing and error handling branches', async () => {
    const { MetaWhatsAppAdapter, MetaApiError } = await import('../src/modules/whatsapp/meta.adapter.js');

    // Invalid payloads return []
    expect(MetaWhatsAppAdapter.parseWebhook(null)).toEqual([]);
    expect(MetaWhatsAppAdapter.parseWebhook({ object: 'other' })).toEqual([]);

    // Document, image, button, interactive, unknown, and status variants (failed + auth error + unknown status)
    const parsed = MetaWhatsAppAdapter.parseWebhook({
      object: 'whatsapp_business_account',
      entry: [
        null,
        {
          id: 'waba-1',
          changes: [
            null,
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-1', display_phone_number: '919876543210' },
                contacts: [{ wa_id: '9811112222', profile: { name: 'Buyer One' } }],
                messages: [
                  null,
                  { id: '' },
                  {
                    id: 'wamid.DOC_1',
                    from: '9811112222',
                    timestamp: '1733090500',
                    type: 'document',
                    document: { id: 'media-doc-1', mime_type: 'application/pdf', filename: 'po.pdf', caption: 'PO attached' },
                  },
                  {
                    id: 'wamid.IMG_1',
                    from: '9811112222',
                    type: 'image',
                    image: { id: 'media-img-1', mime_type: 'image/jpeg' },
                  },
                  {
                    id: 'wamid.BTN_1',
                    from: '9811112222',
                    type: 'button',
                    button: { text: 'Confirm Order' },
                  },
                  {
                    id: 'wamid.INT_BTN',
                    from: '9811112222',
                    type: 'interactive',
                    interactive: { button_reply: { title: 'Yes' } },
                  },
                  {
                    id: 'wamid.INT_LIST',
                    from: '9811112222',
                    type: 'interactive',
                    interactive: { list_reply: { title: 'Option A' } },
                  },
                  {
                    id: 'wamid.UNK_1',
                    from: '9811112222',
                    type: 'sticker',
                  },
                ],
                statuses: [
                  null,
                  { id: '' },
                  {
                    id: 'wamid.ST_FAILED',
                    status: 'failed',
                    recipient_id: '9811112222',
                    timestamp: '1733090600',
                    errors: [{ code: 190, title: 'Token expired' }],
                  },
                  {
                    id: 'wamid.ST_OTHER',
                    status: 'unknown_state',
                    recipient_id: '9811112222',
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(parsed).toHaveLength(1);
    expect(parsed[0].messages).toHaveLength(6);
    expect(parsed[0].messages[0]).toMatchObject({ type: 'document', mediaId: 'media-doc-1', filename: 'po.pdf', text: 'PO attached' });
    expect(parsed[0].messages[1]).toMatchObject({ type: 'image', mediaId: 'media-img-1', text: null });
    expect(parsed[0].messages[2]).toMatchObject({ type: 'text', text: 'Confirm Order' });
    expect(parsed[0].messages[3]).toMatchObject({ type: 'text', text: 'Yes' });
    expect(parsed[0].messages[4]).toMatchObject({ type: 'text', text: 'Option A' });
    expect(parsed[0].messages[5]).toMatchObject({ type: 'unknown', text: null });
    expect(parsed[0].statuses[0]).toMatchObject({ status: 'failed', isAuthError: true, errorCode: 190 });
    expect(parsed[0].statuses[1]).toMatchObject({ status: 'queued', isAuthError: false });

    // API error paths: non-JSON text(), throwing text(), missing id, HTTP 403
    const originalFetch = global.fetch;
    try {
      global.fetch = (async () => ({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: async () => {
          throw new Error('stream closed');
        },
      })) as unknown as typeof fetch;
      await expect(MetaWhatsAppAdapter.sendText({ phoneNumberId: 'p', accessToken: 't' }, '9876543210', 'hi')).rejects.toThrow(MetaApiError);

      global.fetch = (async () =>
        new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
      await expect(MetaWhatsAppAdapter.uploadMedia({ phoneNumberId: 'p', accessToken: 't' }, Buffer.from('x'), 'application/pdf', 'a.pdf')).rejects.toThrow(/without returning a media id/i);

      global.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: {
              message: '(#132001) Template name does not exist in the translation',
              type: 'OAuthException',
              code: 132001,
            },
          }),
          { status: 400 }
        )) as typeof fetch;
      let capturedErr: unknown;
      try {
        await MetaWhatsAppAdapter.sendTemplate({ phoneNumberId: 'p', accessToken: 't' }, '9876543210', 'tmpl', 'en_US');
      } catch (e) {
        capturedErr = e;
      }
      expect(capturedErr).toBeInstanceOf(MetaApiError);
      expect((capturedErr as InstanceType<typeof MetaApiError>).message).toMatch(/Template name does not exist/);
      expect((capturedErr as InstanceType<typeof MetaApiError>).message).not.toMatch(/OAuth token expired/i);
      expect((capturedErr as InstanceType<typeof MetaApiError>).isAuthError).toBe(false);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('covers WhatsAppRepository, WhatsAppFoundationService edge cases, and legacy WhatsAppService fallbacks', async () => {
    const { WhatsAppRepository } = await import('../src/modules/whatsapp/whatsapp.repository.js');
    const { WhatsAppFoundationService } = await import('../src/modules/whatsapp/whatsapp.service.js');
    const { WhatsAppService } = await import('../src/modules/bills/whatsapp.service.js');

    const scopeA = { companyId: companyAId };
    const scopeB = { companyId: companyBId };

    // Repository helpers
    expect(await WhatsAppRepository.findActiveConnectionByPhoneNumberId('meta', '')).toBeNull();
    const quarantined = await WhatsAppRepository.findQuarantinedWebhookEvents(10);
    expect(quarantined.length).toBeGreaterThanOrEqual(1);
    const existingMsg = await WhatsAppRepository.findMessageByProviderId(scopeA, 'meta', 'wamid.INBOUND_001');
    expect(existingMsg?.text).toBe('Need 200 jute bags size 16x20');
    const msgList = await WhatsAppRepository.listMessages(scopeA, 10);
    expect(msgList.length).toBeGreaterThanOrEqual(3);

    // Service disconnect when not connected & blocked states
    const discB = await WhatsAppFoundationService.disconnect(scopeB, 'userb@example.com');
    expect(discB.status).toBe('NOT_CONNECTED');

    await expect(WhatsAppFoundationService.getActiveMetaCredentials(scopeB)).rejects.toThrow(/not connected/i);
    await expect(WhatsAppFoundationService.getActiveMetaCredentials(scopeA)).rejects.toThrow(/not connected/i);

    // PENDING_SETUP and missing encrypted token checks
    await WhatsAppRepository.upsertConnection(scopeB, {
      provider: 'meta',
      onboarding_mode: 'coexistence',
      waba_id: 'waba-b',
      phone_number_id: 'pn-b-pending',
      display_number: '919800000001',
      encrypted_access_token: '',
      permissions: [],
      status: 'PENDING_SETUP',
      connected_by: 'b@example.com',
      last_error: null,
    });
    await expect(WhatsAppFoundationService.getActiveMetaCredentials(scopeB)).rejects.toThrow(/PENDING_SETUP/);

    await WhatsAppRepository.updateConnectionFields(scopeB, { status: 'CONNECTED', encrypted_access_token: '' });
    await expect(WhatsAppFoundationService.getActiveMetaCredentials(scopeB)).rejects.toThrow(/credentials are missing/i);

    // Reconnect Company B with valid token, test template send + non-auth error + invalid phone + status webhook REAUTH_REQUIRED
    await request(app)
      .post('/api/v1/whatsapp/connect')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        provider: 'meta',
        onboarding_mode: 'coexistence',
        waba_id: 'waba-b',
        phone_number_id: 'pn-b-live',
        display_number: '9800000001',
        access_token: 'EAAB_company_b_live_token_12345',
      })
      .expect(200);

    await expect(
      WhatsAppFoundationService.sendTestMessage(scopeB, { to_phone: '---', mode: 'text', text: 'hi' })
    ).rejects.toThrow(/Valid recipient phone/i);

    const originalFetch = global.fetch;
    try {
      global.fetch = (async () =>
        new Response(JSON.stringify({ messages: [{ id: 'wamid.TMPL_B_1' }] }), { status: 200 })) as typeof fetch;
      const tmplRes = await WhatsAppFoundationService.sendTestMessage(scopeB, {
        to_phone: '9811112222',
        mode: 'template',
        template_name: 'hello_world',
        language_code: 'en_US',
      });
      expect(tmplRes.providerMessageId).toBe('wamid.TMPL_B_1');

      global.fetch = (async () =>
        new Response(JSON.stringify({ error: { message: 'Temporary rate limit', code: 130429 } }), { status: 429 })) as typeof fetch;
      await expect(
        WhatsAppFoundationService.sendTestMessage(scopeB, { to_phone: '9811112222', mode: 'text', text: 'hi' })
      ).rejects.toThrow(/Temporary rate limit/);
    } finally {
      global.fetch = originalFetch;
    }

    // Webhook status with auth error sets REAUTH_REQUIRED
    const authStatusPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-b',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-b-live' },
                statuses: [
                  {
                    id: 'wamid.TMPL_B_1',
                    status: 'failed',
                    errors: [{ code: 190, message: 'OAuth token revoked' }],
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawAuthStr = JSON.stringify(authStatusPayload);
    const webhookRes = await WhatsAppFoundationService.ingestWebhook(
      undefined,
      signPayload(rawAuthStr, process.env.META_APP_SECRET!),
      authStatusPayload
    );
    expect(webhookRes.processedStatuses).toBe(1);
    const statusB = await WhatsAppFoundationService.getConnectionStatus(scopeB);
    expect(statusB.status).toBe('REAUTH_REQUIRED');
    expect(statusB.last_webhook_at).not.toBeNull();
    expect(statusB.last_send_at).not.toBeNull();

    // Missing verify token / app secret guards
    const savedVerify = process.env.META_WEBHOOK_VERIFY_TOKEN;
    const savedSecret = process.env.META_APP_SECRET;
    process.env.META_WEBHOOK_VERIFY_TOKEN = '';
    expect(() => WhatsAppFoundationService.verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': 'c' })).toThrow(/not configured/i);
    process.env.META_WEBHOOK_VERIFY_TOKEN = savedVerify;

    process.env.META_APP_SECRET = '';
    await expect(WhatsAppFoundationService.ingestWebhook(Buffer.from('{}'), 'sha256=abc', {})).rejects.toThrow(/not configured/i);
    process.env.META_APP_SECRET = savedSecret;

    // Legacy WhatsAppService fallback branches (missing invoice_number, empty OPENWA_BASE_URL, non-Error throw)
    const billNoInv = {
      bill_type: 'kacha',
      buyer: { name: 'Buyer', phone: '9876543210' },
      products: [{ name: 'Item', quantity: 1, unit: 'pcs', rate: 100, total: 100 }],
      subtotal: 100,
      grand_total: 100,
    } as unknown as import('../src/modules/bills/bills.repository.js').BillDoc;

    process.env.WHATSAPP_PROVIDER = 'openwa';
    process.env.OPENWA_API_KEY = 'key-123';
    process.env.OPENWA_BASE_URL = '';
    try {
      global.fetch = (async () => {
        throw 'raw-string-error';
      }) as unknown as typeof fetch;
      await expect(WhatsAppService.shareBillPdf(billNoInv, undefined)).rejects.toThrow(/raw-string-error/);

      process.env.WHATSAPP_PROVIDER = 'meta';
      process.env.WHATSAPP_PHONE_NUMBER_ID = 'pn-legacy';
      process.env.WHATSAPP_ACCESS_TOKEN = 'tok-legacy';
      process.env.WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR = 'true';
      await expect(WhatsAppService.shareBillPdf(billNoInv, {})).rejects.toThrow(/raw-string-error/);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('covers remaining whatsapp.repository and whatsapp.service branches (non-dup errors, media webhook, defaults)', async () => {
    const { WhatsAppRepository } = await import('../src/modules/whatsapp/whatsapp.repository.js');
    const { WhatsAppFoundationService } = await import('../src/modules/whatsapp/whatsapp.service.js');

    const scopeA = { companyId: companyAId };

    // 1. Repository optional diagnostic/failureReason undefined branches + duplicate message idempotency
    await WhatsAppRepository.updateMessageStatus(scopeA, 'meta', 'wamid.INBOUND_001', 'read');
    const readMsg = await WhatsAppRepository.findMessageByProviderId(scopeA, 'meta', 'wamid.INBOUND_001');
    expect(readMsg?.provider_status).toBe('read');

    const dupMsg = await WhatsAppRepository.insertMessageIdempotent(scopeA, {
      provider: 'meta',
      provider_message_id: 'wamid.INBOUND_001',
      direction: 'inbound',
      from_phone: '919811112222',
      to_phone: '919876543210',
      type: 'text',
      text: 'dup',
      provider_status: 'received',
      processing_status: 'processed',
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect(dupMsg.inserted).toBe(false);

    // Non-duplicate-key DB errors must rethrow
    const insertSpy = vi.spyOn(Collection.prototype, 'insertOne');
    insertSpy.mockRejectedValueOnce(new Error('E11000 forced dup message without code'));
    await expect(
      WhatsAppRepository.insertWebhookEventIdempotent({
        company_id: null,
        provider: 'meta',
        event_key: 'nonexistent-key-for-rethrow',
        event_type: 'messages',
        phone_number_id: null,
        waba_id: null,
        processing_state: 'pending',
        retries: 0,
        received_at: new Date(),
      })
    ).rejects.toThrow(/E11000/);

    insertSpy.mockRejectedValueOnce(new Error('WriteConcernFailure'));
    await expect(
      WhatsAppRepository.insertMessageIdempotent(scopeA, {
        provider: 'meta',
        provider_message_id: 'wamid.ERR_1',
        direction: 'inbound',
        from_phone: '919811112222',
        to_phone: '919876543210',
        type: 'text',
        text: 'x',
        provider_status: 'received',
        processing_status: 'processed',
        timestamp: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      })
    ).rejects.toThrow(/WriteConcernFailure/);
    insertSpy.mockRestore();

    // 2. Service connect non-dup error + empty normalized display_number fallback
    const findUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
    findUpdateSpy.mockRejectedValueOnce(new Error('ConnectionPoolCleared'));
    await expect(
      WhatsAppFoundationService.connect(scopeA, 'owner@example.com', {
        provider: 'meta',
        onboarding_mode: 'manual_pilot',
        waba_id: 'waba-x',
        phone_number_id: 'pn-x',
        display_number: 'business-alpha',
        access_token: 'EAAB_valid_token_123456',
        permissions: [],
      })
    ).rejects.toThrow(/ConnectionPoolCleared/);
    findUpdateSpy.mockRestore();

    // Connect with non-numeric display_number + missing permissions array in DB -> DTO fallback
    const db = (await import('../src/db/mongo.js')).getDb();
    const connCol = db.collection('whatsapp_connections');
    await WhatsAppFoundationService.connect(scopeA, 'owner@example.com', {
      provider: 'meta',
      onboarding_mode: 'manual_pilot',
      waba_id: 'waba-a-2',
      phone_number_id: 'pn-a-2',
      display_number: 'alpha-line',
      access_token: 'EAAB_valid_token_123456',
      permissions: [],
    });
    await connCol.updateOne(
      { company_id: companyAId },
      { $unset: { permissions: '', connected_by: '', updated_at: '' } }
    );
    const dtoWithUnset = await WhatsAppFoundationService.getConnectionStatus(scopeA);
    expect(dtoWithUnset.permissions).toEqual([]);
    expect(dtoWithUnset.connected_by).toBeNull();

    // 3. sendTestMessage defaults + non-Error throw
    const originalFetch = global.fetch;
    try {
      global.fetch = (async () =>
        new Response(JSON.stringify({ messages: [{ id: 'wamid.DEF_1' }] }), { status: 200 })) as typeof fetch;
      const defText = await WhatsAppFoundationService.sendTestMessage(scopeA, {
        to_phone: '9811112222',
        mode: 'text',
        language_code: 'en_US',
      });
      expect(defText.providerMessageId).toBe('wamid.DEF_1');

      const defTmpl = await WhatsAppFoundationService.sendTestMessage(scopeA, {
        to_phone: '9811112222',
        mode: 'template',
        language_code: 'en_US',
      });
      expect(defTmpl.providerMessageId).toBe('wamid.DEF_1');

      global.fetch = (async () => {
        throw 'non-error-string-reject';
      }) as unknown as typeof fetch;
      await expect(
        WhatsAppFoundationService.sendTestMessage(scopeA, {
          to_phone: '9811112222',
          mode: 'text',
          text: 'boom',
          language_code: 'en_US',
        })
      ).rejects.toBe('non-error-string-reject');
    } finally {
      global.fetch = originalFetch;
    }

    // 4. verifyWebhookChallenge non-string query + ingestWebhook media message + empty entries + missing phoneNumberId
    expect(() => WhatsAppFoundationService.verifyWebhookChallenge({})).toThrow(/Invalid WhatsApp webhook/);

    const emptyEntriesBody = JSON.stringify({ object: 'other' });
    const emptyRes = await WhatsAppFoundationService.ingestWebhook(
      Buffer.from(emptyEntriesBody),
      signPayload(emptyEntriesBody, process.env.META_APP_SECRET!),
      { object: 'other' }
    );
    expect(emptyRes.processedMessages).toBe(0);

    const mediaAndMissingPnBody = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-a-2',
          changes: [
            { field: 'messages', value: { metadata: {} } },
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-a-2' },
                messages: [
                  {
                    id: 'wamid.MEDIA_IN_1',
                    from: '919811112222',
                    type: 'document',
                    document: { id: 'm-123', mime_type: 'application/pdf', filename: 'order.pdf' },
                  },
                ],
                statuses: [
                  {
                    id: 'wamid.DEF_1',
                    status: 'failed',
                    errors: [{ code: 190 }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const mediaRes = await WhatsAppFoundationService.ingestWebhook(
      Buffer.from(mediaAndMissingPnBody),
      signPayload(mediaAndMissingPnBody, process.env.META_APP_SECRET!),
      JSON.parse(mediaAndMissingPnBody)
    );
    expect(mediaRes.processedMessages).toBe(1);
    expect(mediaRes.quarantinedEvents).toBe(1);
    const storedMediaMsg = await WhatsAppRepository.findMessageByProviderId(scopeA, 'meta', 'wamid.MEDIA_IN_1');
    expect(storedMediaMsg?.media_ref?.provider_media_id).toBe('m-123');
    const finalStatusA = await WhatsAppFoundationService.getConnectionStatus(scopeA);
    expect(finalStatusA.last_receive_at).not.toBeNull();
    expect(finalStatusA.status).toBe('REAUTH_REQUIRED');
  });
});

import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
});

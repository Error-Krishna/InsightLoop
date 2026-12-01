import { createServer, type Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import { setupTestDb, teardownTestDb, clearDatabase, createTestUser, app } from './testHelper.js';
import { setupWebSocketGateway, closeWebSockets, wsEvents } from '../src/ws/gateway.js';
import { env } from '../src/config/env.js';

describe('WebSocket Gateway Suite: Auth, Scoping & Close Codes', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    await setupTestDb();
    server = createServer(app);
    setupWebSocketGateway(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (typeof addr === 'object' && addr) {
          port = addr.port;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    closeWebSockets();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  it('closes with code 4001 when token query parameter is missing', async () => {
    const user = await createTestUser();
    const wsUrl = `ws://127.0.0.1:${port}/ws/dashboard/${user.companyId}/`;

    const ws = new WebSocket(wsUrl);

    const closeEvent = await new Promise<{ code: number; reason: string }>((resolve) => {
      ws.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });

    expect(closeEvent.code).toBe(4001);
    expect(closeEvent.reason).toBe('Authentication token required');
  });

  it('closes with code 4001 when token is invalid or corrupted', async () => {
    const user = await createTestUser();
    const wsUrl = `ws://127.0.0.1:${port}/ws/dashboard/${user.companyId}/?token=gibberish.invalid.jwt`;

    const ws = new WebSocket(wsUrl);

    const closeEvent = await new Promise<{ code: number; reason: string }>((resolve) => {
      ws.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });

    expect(closeEvent.code).toBe(4001);
    expect(closeEvent.reason).toBe('Invalid or expired token');
  });

  it('closes with code 4001 when token is expired (matching Django)', async () => {
    const user = await createTestUser();

    // Sign an already expired token
    const expiredToken = jwt.sign(
      {
        token_type: 'access',
        user_id: user.userId,
        email: user.email,
        company_id: user.companyId,
        name: 'Test Expired',
      },
      env.JWT_SECRET,
      { expiresIn: -10 }
    );

    const wsUrl = `ws://127.0.0.1:${port}/ws/dashboard/${user.companyId}/?token=${expiredToken}`;
    const ws = new WebSocket(wsUrl);

    const closeEvent = await new Promise<{ code: number; reason: string }>((resolve) => {
      ws.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });

    expect(closeEvent.code).toBe(4001);
    expect(closeEvent.reason).toBe('Invalid or expired token');
  });

  it('authenticates valid token, delivers initial snapshot, and strictly scopes real-time events to tenant', async () => {
    const userA = await createTestUser({ email: 'ws_tenant_a@example.com' });
    const userB = await createTestUser({ email: 'ws_tenant_b@example.com' });

    const wsUrlA = `ws://127.0.0.1:${port}/ws/dashboard/${userA.companyId}/?token=${userA.token}`;
    const wsUrlB = `ws://127.0.0.1:${port}/ws/dashboard/${userB.companyId}/?token=${userB.token}`;

    const wsA = new WebSocket(wsUrlA);
    const pSnapshotA = new Promise<string>((resolve) => wsA.once('message', (d) => resolve(d.toString())));

    const wsB = new WebSocket(wsUrlB);
    const pSnapshotB = new Promise<string>((resolve) => wsB.once('message', (d) => resolve(d.toString())));

    const [snapshotA, snapshotB] = await Promise.all([pSnapshotA, pSnapshotB]);

    expect(JSON.parse(snapshotA)).toBeDefined();
    expect(JSON.parse(snapshotB)).toBeDefined();

    // Now test tenant event scoping: emit update for tenant A
    const messagesA: string[] = [];
    const messagesB: string[] = [];

    wsA.on('message', (d) => messagesA.push(d.toString()));
    wsB.on('message', (d) => messagesB.push(d.toString()));

    wsEvents.emit('dashboard.update', {
      companyId: userA.companyId,
      data: { notification: 'Exclusive Tenant A Alert' },
    });

    // Allow event loop cycle
    await new Promise((r) => setTimeout(r, 100));

    // Tenant A client MUST receive the update
    expect(messagesA.some((m) => m.includes('Exclusive Tenant A Alert'))).toBe(true);

    // Tenant B client MUST NOT receive Tenant A's message
    expect(messagesB.some((m) => m.includes('Exclusive Tenant A Alert'))).toBe(false);

    wsA.close();
    wsB.close();
  });

  it('connects to /ws/ai-assistant/ and processes real-time commands', async () => {
    const user = await createTestUser();
    const wsUrl = `ws://127.0.0.1:${port}/ws/ai-assistant/?token=${user.token}`;

    const ws = new WebSocket(wsUrl);

    // Initial status frame
    const statusMsg = await new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    const status = JSON.parse(statusMsg);
    expect(status.type).toBe('session_status');
    expect(status.authenticated).toBe(true);

    // Send AI command
    const pResponse = new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    ws.send(JSON.stringify({ command: 'go to dashboard' }));

    const responseMsg = await pResponse;
    const response = JSON.parse(responseMsg);
    expect(response.action).toBe('navigate');
    expect(response.url).toBe('/dashboard');

    ws.close();
  });

  it('supports deferred first-message authentication on /ws/ai-assistant/', async () => {
    const user = await createTestUser();
    const wsUrl = `ws://127.0.0.1:${port}/ws/ai-assistant/`;

    const ws = new WebSocket(wsUrl);

    // Initial unauthenticated status
    const statusMsg = await new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    const status = JSON.parse(statusMsg);
    expect(status.type).toBe('session_status');
    expect(status.authenticated).toBe(false);

    // Send command without auth -> error
    const pErr = new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    ws.send(JSON.stringify({ command: 'help' }));
    const err = JSON.parse(await pErr);
    expect(err.content).toContain('Authentication required');

    // Authenticate with valid token in message
    const pAuth = new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    ws.send(JSON.stringify({ token: user.token }));
    const authStatus = JSON.parse(await pAuth);
    expect(authStatus.authenticated).toBe(true);

    ws.close();
  });

  it('FIX 6: emits dashboard.update on bill and worker mutations', async () => {
    const user = await createTestUser({ email: 'ws_mutations@example.com' });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/dashboard/${user.companyId}/?token=${user.token}`);

    // Drain initial snapshot
    const initialMsg = await new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
    const initialData = JSON.parse(initialMsg);
    expect(initialData.billsCount).toBe(0);

    const waitNextUpdate = () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for dashboard WS update')), 3000);
        ws.once('message', (d) => {
          clearTimeout(timer);
          resolve(JSON.parse(d.toString()) as Record<string, unknown>);
        });
      });

    // Bill creation emits dashboard.update with incremented billsCount
    const billUpdatePromise = waitNextUpdate();
    await request(app)
      .post('/api/v1/bills/kacha')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        buyer: { name: 'WS Buyer' },
        products: [{ name: 'Item A', quantity: 2, rate: 500, unit: 'pcs' }],
      })
      .expect(201);
    const billUpdate = await billUpdatePromise;
    expect(billUpdate.billsCount).toBe(1);

    // Worker creation emits dashboard.update with active_workers: 1
    const workerUpdatePromise = waitNextUpdate();
    const workerRes = await request(app)
      .post('/api/v1/workers')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'WS Worker', phone: '9998887776' })
      .expect(201);
    const workerUpdate = await workerUpdatePromise;
    expect((workerUpdate.summary as { active_workers: number }).active_workers).toBe(1);

    // Worker payment creation emits dashboard.update with worker_payments
    const paymentUpdatePromise = waitNextUpdate();
    await request(app)
      .post(`/api/v1/workers/${workerRes.body.id}/payments`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ product_name: 'Piecework', units_produced: 2, rate_per_unit: 150, amount_paid: 300 })
      .expect(201);
    const paymentUpdate = await paymentUpdatePromise;
    expect((paymentUpdate.summary as { worker_payments: number }).worker_payments).toBe(300);

    ws.close();
  });
});

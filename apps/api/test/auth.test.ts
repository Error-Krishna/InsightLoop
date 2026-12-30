import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { setupTestDb, teardownTestDb, clearDatabase, createTestUser, app } from './testHelper.js';

describe('Auth Module Integration Suite', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  it('disables public signup and supports one-time owner bootstrap for Shiv Shambhu Jute', async () => {
    const blockedSignup = await request(app)
      .post('/api/v1/auth/signup')
      .send({
        name: 'Public User',
        email: 'public@example.com',
        password: 'StrongPassword123!',
        company_name: 'Public Corp',
      });

    expect(blockedSignup.status).toBe(403);
    expect(blockedSignup.body.code).toBe('PUBLIC_SIGNUP_DISABLED');

    const statusBefore = await request(app).get('/api/v1/auth/setup/status');
    expect(statusBefore.status).toBe(200);
    expect(statusBefore.body.initialized).toBe(false);

    const bootstrapRes = await request(app)
      .post('/api/v1/auth/setup/bootstrap')
      .send({
        owner_name: 'Priya Sharma',
        owner_email: 'priya@shivshambhujute.com',
        owner_username: 'priya_owner',
        password: 'StrongPassword123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      });

    expect(bootstrapRes.status).toBe(201);
    expect(bootstrapRes.body.tokens.access).toBeDefined();
    expect(bootstrapRes.body.tokens.refresh).toBeDefined();
    expect(bootstrapRes.body.user.email).toBe('priya@shivshambhujute.com');
    expect(bootstrapRes.body.user.role).toBe('owner');
    expect(bootstrapRes.body.user.company_name).toBe('Shiv Shambhu Jute');

    const statusAfter = await request(app).get('/api/v1/auth/setup/status');
    expect(statusAfter.status).toBe(200);
    expect(statusAfter.body.initialized).toBe(true);

    // Subsequent bootstrap attempt must fail
    const dupRes = await request(app)
      .post('/api/v1/auth/setup/bootstrap')
      .send({
        owner_name: 'Intruder',
        owner_email: 'intruder@example.com',
        password: 'StrongPassword123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      });

    expect(dupRes.status).toBe(403);
    expect(dupRes.body.code).toBe('SETUP_ALREADY_COMPLETED');

    // Login with assigned username works
    const usernameLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({
        identifier: 'priya_owner',
        password: 'StrongPassword123!',
      });
    expect(usernameLogin.status).toBe(200);
    expect(usernameLogin.body.user.email).toBe('priya@shivshambhujute.com');
  });

  it('authenticates a registered user with correct credentials and rejects invalid credentials', async () => {
    const user = await createTestUser({ email: 'login_test@example.com', password: 'SecretPassword987!' });

    // Valid login
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'login_test@example.com',
        password: 'SecretPassword987!',
      });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.tokens.access).toBeDefined();
    expect(loginRes.body.tokens.refresh).toBeDefined();
    expect(loginRes.body.user.email).toBe('login_test@example.com');

    // Invalid password
    const badPassRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'login_test@example.com',
        password: 'WrongPassword!',
      });

    expect(badPassRes.status).toBe(401);
    expect(badPassRes.body.detail).toContain('Invalid');

    // Non-existent email
    const noUserRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'nonexistent@example.com',
        password: 'AnyPassword!',
      });

    expect(noUserRes.status).toBe(401);
  });

  it('refreshes an access token using a valid refresh token', async () => {
    const user = await createTestUser();

    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refresh: user.refreshToken });

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.access).toBeDefined();

    // Invalid refresh token
    const badRefreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refresh: 'invalid.refresh.token' });

    expect(badRefreshRes.status).toBe(401);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { setupTestDb, teardownTestDb, clearDatabase, getDb, app } from './testHelper.js';
import { env } from '../src/config/env.js';
import { AuthService } from '../src/modules/auth/auth.service.js';

describe('B10: Bootstrap Race Conditions & Refresh Token Rotation Suite', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  // (a) Public signup permanently disabled + concurrent owner bootstrap race safety
  it('blocks public signup with 403 and handles 2 concurrent bootstrap calls: one 201, one 403, zero orphan companies', async () => {
    const blockedSignup = await request(app).post('/api/v1/auth/signup/').send({
      name: 'Public Attacker',
      email: 'attacker@example.com',
      password: 'StrongPassword123!',
      company_name: 'Attacker LLC',
    });
    expect(blockedSignup.status).toBe(403);
    expect(blockedSignup.body.code).toBe('PUBLIC_SIGNUP_DISABLED');

    const bootstrapData = {
      owner_name: 'Racer Alex',
      owner_email: 'racer.alex@shivshambhujute.com',
      owner_username: 'racer_alex',
      password: 'StrongPassword123!',
      company_name: 'Shiv Shambhu Jute',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    };

    const [res1, res2] = await Promise.all([
      request(app).post('/api/v1/auth/setup/bootstrap').send(bootstrapData),
      request(app).post('/api/v1/auth/setup/bootstrap').send(bootstrapData),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 403]);

    const failRes = res1.status === 403 ? res1 : res2;
    const successRes = res1.status === 201 ? res1 : res2;

    expect(successRes.body.user.email).toBe(bootstrapData.owner_email);
    expect(successRes.body.tokens.access).toBeDefined();
    expect(failRes.body.code).toBe('SETUP_ALREADY_COMPLETED');

    const db = getDb();
    const userCount = await db.collection('user').countDocuments({ email: bootstrapData.owner_email });
    expect(userCount).toBe(1);

    const companyCount = await db.collection('company').countDocuments({});
    expect(companyCount).toBe(1);
  });

  // (b) Refresh token edge cases and secure rotation
  describe('(b) Refresh token edge cases & rotation', () => {
    it('returns 401 "Token is invalid or expired" when refresh token is expired', async () => {
      const expiredRefreshToken = jwt.sign(
        {
          token_type: 'refresh',
          user_id: '666666666666666666666666',
          email: 'test@example.com',
          company_id: 'test-comp',
          name: 'Test',
          jti: 'exp123',
        },
        env.JWT_SECRET,
        { expiresIn: -10 }
      );

      const res = await request(app).post('/api/v1/auth/refresh/').send({ refresh: expiredRefreshToken });

      expect(res.status).toBe(401);
      expect(res.body.detail).toMatch(/Token is invalid or expired/i);
    });

    it('returns 401 "Token is invalid or expired" when token string is malformed or invalid', async () => {
      const res = await request(app).post('/api/v1/auth/refresh/').send({ refresh: 'invalid.jwt.token' });

      expect(res.status).toBe(401);
      expect(res.body.detail).toMatch(/Token is invalid or expired/i);
    });

    it('returns 400 when refresh token is missing from request body', async () => {
      const res = await request(app).post('/api/v1/auth/refresh/').send({});

      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/Refresh token is required/i);
    });

    it('rotates session refresh tokens and revokes the session if a stale refresh token is reused', async () => {
      const bootRes = await request(app).post('/api/v1/auth/setup/bootstrap').send({
        owner_name: 'Token Rotator',
        owner_email: 'rotator@shivshambhujute.com',
        password: 'StrongPassword123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      });
      expect(bootRes.status).toBe(201);
      const refresh1 = bootRes.body.tokens.refresh;

      // 1. First refresh succeeds and rotates refresh token
      const refreshRes1 = await request(app).post('/api/v1/auth/refresh/').send({ refresh: refresh1 });
      expect(refreshRes1.status).toBe(200);
      expect(refreshRes1.body.access).toBeDefined();
      expect(refreshRes1.body.refresh).toBeDefined();
      expect(refreshRes1.body.refresh).not.toBe(refresh1);

      // 2. Reusing old refresh1 triggers reuse detection & revokes session
      const reuseRes = await request(app).post('/api/v1/auth/refresh/').send({ refresh: refresh1 });
      expect(reuseRes.status).toBe(401);

      // 3. Even refresh2 from the compromised session is now revoked
      const postRevokeRes = await request(app).post('/api/v1/auth/refresh/').send({ refresh: refreshRes1.body.refresh });
      expect(postRevokeRes.status).toBe(401);
    });

    it('rejects access token passed to refresh endpoint with 401', async () => {
      const bootRes = await request(app).post('/api/v1/auth/setup/bootstrap').send({
        owner_name: 'Access User',
        owner_email: 'access@shivshambhujute.com',
        password: 'StrongPassword123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      });
      const accessToken = bootRes.body.tokens.access;

      const res = await request(app).post('/api/v1/auth/refresh/').send({ refresh: accessToken });
      expect(res.status).toBe(401);
      expect(res.body.detail).toMatch(/Token is invalid or expired/i);
    });
  });
});

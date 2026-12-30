import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { createTestUser, clearDatabase } from './testHelper.js';
import { env } from '../src/config/env.js';

describe('Auth Deep Suite: Google OAuth & Token Refresh Boundaries', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('handles Google login for pre-provisioned user when explicitly enabled and rejects unprovisioned emails', async () => {
    const prevToggle = process.env.AUTH_ALLOW_GOOGLE_LOGIN;
    process.env.AUTH_ALLOW_GOOGLE_LOGIN = 'true';
    try {
      // Unprovisioned user rejected with 403
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          aud: env.GOOGLE_CLIENT_ID || 'mock-google-client-id',
          email: 'googleuser@example.com',
          email_verified: 'true',
          name: 'Google User',
        }),
      } as unknown as Response);

      const unprovisionedRes = await request(app)
        .post('/api/v1/auth/google')
        .send({ credential: 'valid-mock-google-credential' });

      expect(unprovisionedRes.status).toBe(403);
      expect(unprovisionedRes.body.code).toBe('USER_NOT_PROVISIONED');

      // Pre-provision the internal user
      await createTestUser({ email: 'googleuser@example.com' });

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          aud: env.GOOGLE_CLIENT_ID || 'mock-google-client-id',
          email: 'googleuser@example.com',
          email_verified: true,
          name: 'Google User',
        }),
      } as unknown as Response);

      const res2 = await request(app)
        .post('/api/v1/auth/google')
        .send({
          id_token: 'valid-mock-google-credential-2',
        });

      expect(res2.status).toBe(200);
      expect(res2.body.user.email).toBe('googleuser@example.com');
      expect(res2.body.tokens).toHaveProperty('access');
      expect(res2.body.tokens).toHaveProperty('refresh');
    } finally {
      if (prevToggle === undefined) delete process.env.AUTH_ALLOW_GOOGLE_LOGIN;
      else process.env.AUTH_ALLOW_GOOGLE_LOGIN = prevToggle;
    }
  });

  it('rejects Google login if Google token is rejected or unverified', async () => {
    const prevToggle = process.env.AUTH_ALLOW_GOOGLE_LOGIN;
    process.env.AUTH_ALLOW_GOOGLE_LOGIN = 'true';
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 400,
      } as unknown as Response);

      const res = await request(app)
        .post('/api/v1/auth/google')
        .send({ credential: 'invalid-token' });

      expect(res.status).toBe(401);

      // Unverified email
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          aud: env.GOOGLE_CLIENT_ID || 'mock-google-client-id',
          email: 'unverified@example.com',
          email_verified: 'false',
        }),
      } as unknown as Response);

      const res2 = await request(app)
        .post('/api/v1/auth/google')
        .send({ credential: 'unverified-token' });

      expect(res2.status).toBe(401);
    } finally {
      if (prevToggle === undefined) delete process.env.AUTH_ALLOW_GOOGLE_LOGIN;
      else process.env.AUTH_ALLOW_GOOGLE_LOGIN = prevToggle;
    }
  });

  it('rejects public signup with 403', async () => {
    const user = await createTestUser({ email: 'dup@example.com', password: 'Pass123!@#' });

    const dupRes = await request(app)
      .post('/api/v1/auth/signup')
      .send({
        name: 'Duplicate',
        email: user.email,
        company_name: 'Dup Corp',
        password: 'AnotherPassword123!',
      });

    expect(dupRes.status).toBe(403);
    expect(dupRes.body.code).toBe('PUBLIC_SIGNUP_DISABLED');
  });
});

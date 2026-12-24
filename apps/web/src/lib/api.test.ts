// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

// Mock localStorage and window for node environment
const store = new Map<string, string>();
(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => store.set(k, String(v)),
  removeItem: (k: string) => store.delete(k),
  clear: () => store.clear(),
};

const replaceMock = vi.fn();
(globalThis as unknown as Record<string, unknown>).window = {
  location: {
    pathname: '/dashboard',
    search: '?tab=overview',
    replace: replaceMock,
    href: 'http://localhost:5173/dashboard?tab=overview',
  },
};

import api from './api';
import * as auth from './auth';

let refreshShouldFail = false;

const server = setupServer(
  http.get('*test-protected*', () => {
    return HttpResponse.json({ detail: 'Token expired' }, { status: 401 });
  }),

  http.post('*auth/refresh*', () => {
    if (refreshShouldFail) {
      return HttpResponse.json({ detail: 'Refresh token invalid' }, { status: 401 });
    }
    return HttpResponse.json({ access: 'new-valid-token' });
  })
);

describe('apps/web api.ts Client Hardening', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());

  beforeEach(() => {
    server.resetHandlers();
    store.clear();
    replaceMock.mockClear();
    refreshShouldFail = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redirects to /login via window.location.replace with next param when no refresh token exists', async () => {
    vi.spyOn(auth, 'getRefreshToken').mockReturnValue(null);
    const clearSpy = vi.spyOn(auth, 'clearSession');

    await expect(api.get('/test-protected')).rejects.toMatchObject({
      response: { status: 401 },
    });

    expect(clearSpy).toHaveBeenCalled();
    expect(replaceMock).toHaveBeenCalledWith('/login?next=%2Fdashboard%3Ftab%3Doverview');
  });

  it('redirects to /login via replace with next param when refresh token request fails', async () => {
    vi.spyOn(auth, 'getRefreshToken').mockReturnValue('bad-refresh-token');
    refreshShouldFail = true;
    const clearSpy = vi.spyOn(auth, 'clearSession');

    await expect(api.get('/test-protected')).rejects.toMatchObject({
      response: { status: 401 },
    });

    expect(clearSpy).toHaveBeenCalled();
    expect(replaceMock).toHaveBeenCalledWith('/login?next=%2Fdashboard%3Ftab%3Doverview');
  });

  it('proactively refreshes expired access JWTs in a single flight before issuing API requests', async () => {
    const expiredPayload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 })).toString('base64url');
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${expiredPayload}.sig`;
    let protectedCalls = 0;
    let refreshCalls = 0;

    server.use(
      http.get('*proactive-endpoint*', ({ request }) => {
        protectedCalls++;
        const authHdr = request.headers.get('authorization');
        if (authHdr === 'Bearer fresh-token') {
          return HttpResponse.json({ ok: true });
        }
        return HttpResponse.json({ detail: 'Token expired' }, { status: 401 });
      }),
      http.post('*auth/refresh*', () => {
        refreshCalls++;
        return HttpResponse.json({ access: 'fresh-token' });
      })
    );

    vi.spyOn(auth, 'getAccessToken').mockReturnValue(expiredJwt);
    vi.spyOn(auth, 'getRefreshToken').mockReturnValue('valid-refresh-token');

    const [r1, r2] = await Promise.all([api.get('/proactive-endpoint'), api.get('/proactive-endpoint')]);
    expect(r1.data.ok).toBe(true);
    expect(r2.data.ok).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(protectedCalls).toBe(2);
  });

  it('does not trigger /auth/refresh or redirect when /auth/login/ returns 401', async () => {
    let refreshCalls = 0;
    server.use(
      http.post('*auth/login*', () => {
        return HttpResponse.json({ detail: 'Invalid email or password.' }, { status: 401 });
      }),
      http.post('*auth/refresh*', () => {
        refreshCalls++;
        return HttpResponse.json({ detail: 'Refresh token invalid' }, { status: 401 });
      })
    );

    vi.spyOn(auth, 'getRefreshToken').mockReturnValue('stale-refresh-token');
    const clearSpy = vi.spyOn(auth, 'clearSession');

    await expect(api.post('/auth/login/', { email: 'a@b.com', password: 'wrong' })).rejects.toMatchObject({
      response: { status: 401, data: { detail: 'Invalid email or password.' } },
    });

    expect(refreshCalls).toBe(0);
    expect(clearSpy).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});

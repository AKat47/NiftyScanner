import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import auth from '../../netlify/functions/auth.mjs';
import { setNetlifyEnv, req } from '../helpers/netlify.mjs';
import { jsonResponse, RFC_TOTP_SECRET, RFC_TOTP_VECTORS } from '../helpers/fixtures.mjs';

const APP_KEY = 'test-app-secret';
const ENV = {
  KITE_API_KEY: 'test-key', KITE_API_SECRET: 'test-secret', KITE_USER_ID: 'AB1234',
  KITE_PASSWORD: 'test-password', KITE_TOTP_SECRET: RFC_TOTP_SECRET, APP_SECRET: APP_KEY,
};
// Every authorised call sends the app key.
const authReq = () => req('/api/auth', { headers: { 'X-App-Key': APP_KEY } });

function happyFetch() {
  fetch.mockImplementation(async (url) => {
    if (url.endsWith('/api/login')) return jsonResponse({ data: { request_id: 'req-1' } });
    if (url.endsWith('/api/twofa')) return jsonResponse({ data: { enc_token: 'enc-1' } });
    if (url.endsWith('/session/token')) return jsonResponse({ data: { access_token: 'acc-1', user_name: 'Test User' } });
    throw new Error('unexpected ' + url);
  });
}

beforeEach(() => setNetlifyEnv(ENV));

describe('netlify auth (Kite TOTP login)', () => {
  it('fails closed when APP_SECRET is not configured', async () => {
    setNetlifyEnv({ ...ENV, APP_SECRET: undefined });
    const res = await auth(authReq());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('APP_SECRET env var not set on the server');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([[undefined], ['wrong'], ['test-app-secreX']])('rejects a bad app key (%s) without contacting Kite', async (k) => {
    const res = await auth(req('/api/auth', { headers: k ? { 'X-App-Key': k } : {} }));
    expect(res.status).toBe(401);
    expect(await res.json()).not.toHaveProperty('access_token');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails fast when env vars are missing', async () => {
    setNetlifyEnv({ ...ENV, KITE_TOTP_SECRET: undefined });
    const res = await auth(authReq());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Kite env vars not configured');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('runs login -> 2FA -> session and returns the access token', async () => {
    happyFetch();
    const res = await auth(authReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ access_token: 'acc-1', user_name: 'Test User' });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      'https://kite.zerodha.com/api/login',
      'https://kite.zerodha.com/api/twofa',
      'https://api.kite.trade/session/token',
    ]);
    const login = new URLSearchParams(fetch.mock.calls[0][1].body.toString());
    expect(login.get('user_id')).toBe('AB1234');
    const sess = new URLSearchParams(fetch.mock.calls[2][1].body.toString());
    expect(sess.get('checksum')).toBe(crypto.createHash('sha256').update('test-key' + 'enc-1' + 'test-secret').digest('hex'));
  });

  it.each(RFC_TOTP_VECTORS)('sends the RFC 6238 TOTP for t=$t', async ({ t, code }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t * 1000);
    happyFetch();
    await auth(authReq());
    const twofa = new URLSearchParams(fetch.mock.calls[1][1].body.toString());
    expect(twofa.get('twofa_value')).toBe(code);
    expect(twofa.get('request_id')).toBe('req-1');
  });

  it('falls back to the user id when no user_name is returned', async () => {
    happyFetch();
    const orig = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) =>
      url.endsWith('/session/token') ? jsonResponse({ data: { access_token: 'acc-1' } }) : orig(url, init));
    expect((await (await auth(authReq())).json()).user_name).toBe('AB1234');
  });

  it.each([
    ['/api/login', { message: 'Invalid credentials' }, 'Login failed: Invalid credentials'],
    ['/api/twofa', { message: 'Invalid TOTP' }, '2FA failed: Invalid TOTP'],
    ['/session/token', {}, 'Session token failed: unknown'],
  ])('reports a failure at %s', async (step, payload, msg) => {
    happyFetch();
    const orig = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => (url.endsWith(step) ? jsonResponse(payload) : orig(url, init)));
    const res = await auth(authReq());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(msg);
  });
});

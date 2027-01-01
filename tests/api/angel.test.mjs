import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { loadApi, call, env } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { ANGEL_ENV, ANGEL_CANDLES } from '../helpers/angel.mjs';
import { RFC_TOTP_SECRET, RFC_TOTP_VECTORS } from '../helpers/fixtures.mjs';

// Independent RFC 4226 HOTP for the retry-window checks.
function hotp(counter) {
  const key = Buffer.from('12345678901234567890');
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return (((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).toString().padStart(6, '0');
}

const MASTER = [
  { exch_seg: 'NSE', symbol: 'RELIANCE-EQ', token: '2885' },
  { exch_seg: 'BSE', symbol: 'TCS', token: 'bse-1' },
  { exch_seg: 'NSE', symbol: 'NIFTY', token: '99926000' },
];

function angelApi({ login = () => ({ body: { data: { jwtToken: 'jwt-v', refreshToken: 'r' } } }) } = {}) {
  return mockHttps((c) => {
    if (c.hostname === 'margincalculator.angelbroking.com') return { body: MASTER };
    if (c.path.endsWith('/loginByPassword')) return login(c);
    if (c.path.endsWith('/getCandleData')) return { body: { data: JSON.parse(c.body).symboltoken === '2885' ? ANGEL_CANDLES : [] } };
    throw new Error('unexpected ' + c.hostname + c.path);
  });
}

let handler;
beforeEach(() => {
  env({ ...ANGEL_ENV, ANGEL_TOTP_SECRET: RFC_TOTP_SECRET });
  handler = loadApi('angel');
});

describe('api/angel', () => {
  it('rejects unknown actions', async () => {
    expect((await call(handler, { query: {} })).statusCode).toBe(400);
  });

  it('rejects a missing or malformed history symbol without logging in', async () => {
    const calls = mockHttps(() => ({ body: {} }));
    for (const symbol of [undefined, 'TCS"}', 'A'.repeat(31)]) {
      const res = await call(handler, { query: { action: 'history', symbol, from: '2025-01-01', to: '2025-01-31' } });
      expect(res.statusCode).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('does not echo the raw broker login response to the caller', async () => {
    angelApi({ login: () => ({ body: { message: 'Invalid password', errorcode: 'AB1011', data: { internal: 'do-not-leak' } } }) });
    const res = await call(handler, { query: { action: 'auth' } });
    expect(res.body.error).toBe('Invalid password (AB1011)');
    expect(res.body.error).not.toContain('do-not-leak');
  });

  it.each(['ANGEL_API_KEY', 'ANGEL_CLIENT_ID', 'ANGEL_PASSWORD', 'ANGEL_TOTP_SECRET'])('names the missing %s', async (k) => {
    env({ [k]: undefined });
    const res = await call(handler, { query: { action: 'auth' } });
    expect(res.body).toEqual({ ok: false, error: `${k} env var not set` });
  });

  it('logs in with the current RFC 6238 TOTP', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(RFC_TOTP_VECTORS[2].t * 1000);
    const calls = angelApi();
    const res = await call(handler, { query: { action: 'auth' } });
    expect(res.body).toEqual({ ok: true, connected: true });
    expect(JSON.parse(calls[0].body).totp).toBe(RFC_TOTP_VECTORS[2].code);
  });

  it('retries the next and previous TOTP windows on an OTP error', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(59_000);
    const calls = angelApi({ login: () => ({ body: { message: 'Invalid totp', errorcode: 'AB1050' } }) });
    const res = await call(handler, { query: { action: 'auth' } });
    expect(calls.map((c) => JSON.parse(c.body).totp)).toEqual([hotp(1), hotp(2), hotp(0)]);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/^Invalid totp \(AB1050\)/);
  });

  it('does not retry non-OTP login errors', async () => {
    const calls = angelApi({ login: () => ({ body: { message: 'Invalid password' } }) });
    await call(handler, { query: { action: 'auth' } });
    expect(calls).toHaveLength(1);
  });

  it('history: resolves the NSE token from the scrip master and returns candles', async () => {
    const calls = angelApi();
    const res = await call(handler, { query: { action: 'history', symbol: 'reliance', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.body).toEqual({ ok: true, candles: ANGEL_CANDLES });
    const hist = calls.find((c) => c.path.endsWith('/getCandleData'));
    expect(JSON.parse(hist.body)).toMatchObject({ symboltoken: '2885', fromdate: '2025-01-01 09:00', todate: '2025-01-31 15:30' });
    expect(hist.headers.Authorization).toBe('Bearer jwt-v');
  });

  it('history: caches the login and the scrip master between calls', async () => {
    const calls = angelApi();
    await call(handler, { query: { action: 'history', symbol: 'RELIANCE', from: 'a', to: 'b' } });
    await call(handler, { query: { action: 'history', symbol: 'RELIANCE-EQ', from: 'a', to: 'b' } });
    expect(calls.filter((c) => c.path.endsWith('/loginByPassword'))).toHaveLength(1);
    expect(calls.filter((c) => c.hostname === 'margincalculator.angelbroking.com')).toHaveLength(1);
  });

  it('history: ignores non-NSE instruments and reports unknown symbols', async () => {
    angelApi();
    const res = await call(handler, { query: { action: 'history', symbol: 'TCS', from: 'a', to: 'b' } });
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/Symbol "TCS" not found/);
  });

  it('history: reports empty candle responses', async () => {
    angelApi();
    const res = await call(handler, { query: { action: 'history', symbol: 'NIFTY', from: 'a', to: 'b' } });
    expect(res.body.error).toMatch(/^No candle data for NIFTY/);
  });
});

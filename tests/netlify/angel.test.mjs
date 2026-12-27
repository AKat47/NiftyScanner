import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setNetlifyEnv, req } from '../helpers/netlify.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { ANGEL_ENV, ANGEL_CANDLES, angelHandler } from '../helpers/angel.mjs';
import { RFC_TOTP_VECTORS } from '../helpers/fixtures.mjs';

let angel;
beforeEach(async () => {
  vi.resetModules(); // reset the module-level token cache
  angel = (await import('../../netlify/functions/angel.mjs')).default;
  setNetlifyEnv(ANGEL_ENV);
});

describe('netlify angel function', () => {
  it('rejects unknown actions', async () => {
    const res = await angel(req('/api/angel?action=nope'));
    expect(res.status).toBe(400);
  });

  it('auth: reports missing env vars', async () => {
    setNetlifyEnv({});
    const res = await angel(req('/api/angel?action=auth'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Angel One env vars not configured');
  });

  it('auth: logs in with client code, password and TOTP', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(RFC_TOTP_VECTORS[1].t * 1000);
    const calls = mockHttps(angelHandler());
    const res = await angel(req('/api/angel?action=auth'));
    expect(await res.json()).toEqual({ ok: true, connected: true });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body)).toEqual({ clientcode: 'T123', password: '1234', totp: RFC_TOTP_VECTORS[1].code });
    expect(calls[0].headers['X-PrivateKey']).toBe('test-angel-key');
  });

  it('auth: surfaces the login error message', async () => {
    mockHttps(angelHandler({ '/rest/auth/angelbroking/user/v1/loginByPassword': () => ({ body: { message: 'Invalid totp' } }) }));
    const res = await angel(req('/api/angel?action=auth'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Invalid totp');
  });

  it('history: picks the exact trading symbol and returns candles', async () => {
    const calls = mockHttps(angelHandler());
    const res = await angel(req('/api/angel?action=history&symbol=TCS&from=2025-01-01&to=2025-01-31'));
    expect(await res.json()).toEqual({ ok: true, candles: ANGEL_CANDLES });
    const hist = calls.find((c) => c.path.endsWith('/getCandleData'));
    expect(JSON.parse(hist.body)).toEqual({
      exchange: 'NSE', symboltoken: '11536', interval: 'ONE_DAY', fromdate: '2025-01-01 09:00', todate: '2025-01-31 15:30',
    });
    expect(hist.headers.Authorization).toBe('Bearer jwt-1');
  });

  it('history: reuses the cached login token across calls', async () => {
    const calls = mockHttps(angelHandler());
    await angel(req('/api/angel?action=history&symbol=TCS&from=2025-01-01&to=2025-01-31'));
    await angel(req('/api/angel?action=history&symbol=INFY&from=2025-01-01&to=2025-01-31'));
    expect(calls.filter((c) => c.path.endsWith('/loginByPassword'))).toHaveLength(1);
  });

  it('history: errors when the symbol is unknown or has no candles', async () => {
    mockHttps(angelHandler({ '/rest/secure/angelbroking/order/v1/searchScrip': () => ({ body: { data: [] } }) }));
    let res = await angel(req('/api/angel?action=history&symbol=ZZZ&from=a&to=b'));
    expect((await res.json()).error).toBe('Symbol not found: ZZZ');

    vi.resetModules();
    angel = (await import('../../netlify/functions/angel.mjs')).default;
    mockHttps(angelHandler({ '/rest/secure/angelbroking/historical/v1/getCandleData': () => ({ body: { data: [] } }) }));
    res = await angel(req('/api/angel?action=history&symbol=TCS&from=a&to=b'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('No candle data for TCS');
  });

  it('returns 500 on a socket error', async () => {
    mockHttps(() => { throw new Error('ETIMEDOUT'); });
    const res = await angel(req('/api/angel?action=auth'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('ETIMEDOUT');
  });
});

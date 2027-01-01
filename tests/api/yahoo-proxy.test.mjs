import { describe, it, expect, beforeEach } from 'vitest';
import { loadApi, call } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { yahooChart, yahooEmpty } from '../helpers/fixtures.mjs';

describe('api/yahoo', () => {
  let handler;
  beforeEach(() => { handler = loadApi('yahoo'); });

  it('answers CORS preflight', async () => {
    const res = await call(handler, { method: 'OPTIONS' });
    expect(res.ended).toBe(true);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('requires a symbol', async () => {
    const res = await call(handler, {});
    expect(res.statusCode).toBe(400);
  });

  it('normalises Yahoo chart data to [ts,o,h,l,c,v]', async () => {
    const calls = mockHttps(() => ({ body: yahooChart({
      timestamp: [1735689600, 1735776000], open: [0, 2], high: [null, 3], low: [1, 1], close: [1.5, 2.5], volume: [10, null],
    }) }));
    const res = await call(handler, { query: { symbol: 'INFY', from: '2025-01-01', to: '2025-01-02' } });
    expect(res.body).toEqual({
      ok: true, ticker: 'INFY.NS',
      candles: [
        ['2025-01-01T00:00:00.000Z', 1.5, 1.5, 1, 1.5, 10], // missing open/high fall back to close
        ['2025-01-02T00:00:00.000Z', 2, 3, 1, 2.5, 0],
      ],
    });
    expect(calls[0].hostname).toBe('query1.finance.yahoo.com');
    expect(calls[0].path).toContain('/v8/finance/chart/INFY.NS?interval=1d&period1=1735689600&period2=1735776000');
  });

  it('rejects malformed symbols without contacting Yahoo', async () => {
    const calls = mockHttps(() => ({ body: yahooEmpty }));
    const res = await call(handler, { query: { symbol: 'TCS/../../v7?x=' } });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('returns 500 when Yahoo has no data', async () => {
    mockHttps(() => ({ body: yahooEmpty }));
    const res = await call(handler, { query: { symbol: 'XX' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toBe('No data from Yahoo for XX.NS');
  });

  it('treats a non-JSON response as no data', async () => {
    mockHttps(() => ({ body: '<html>rate limited</html>' }));
    const res = await call(handler, { query: { symbol: 'TCS' } });
    expect(res.statusCode).toBe(500);
  });
});

describe('api/proxy (Kite reverse proxy)', () => {
  let handler;
  beforeEach(() => { handler = loadApi('proxy'); });

  it('requires a Kite token', async () => {
    const res = await call(handler, { url: '/api/kite/quote' });
    expect(res.statusCode).toBe(401);
  });

  it('strips /api/kite and forwards with the header token', async () => {
    const calls = mockHttps(() => ({ status: 200, body: { status: 'success' } }));
    const res = await call(handler, { url: '/api/kite/quote?i=NSE:TCS', headers: { 'x-access-token': 'k:t' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: 'success' });
    expect(calls[0]).toMatchObject({ hostname: 'api.kite.trade', path: '/quote?i=NSE:TCS', method: 'GET' });
    expect(calls[0].headers.Authorization).toBe('token k:t');
  });

  it('accepts the token as a query param but never forwards it upstream', async () => {
    const calls = mockHttps(() => ({ status: 200, body: { ok: 1 } }));
    const res = await call(handler, { url: '/api/kite/instruments/NSE?kiteToken=k%3Aq&x=1', query: { kiteToken: 'k:q', x: '1' } });
    expect(res.statusCode).toBe(200);
    expect(calls[0].headers.Authorization).toBe('token k:q');
    expect(calls[0].path).toBe('/instruments/NSE?x=1');
    expect(calls[0].path).not.toContain('kiteToken');
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('is read-only: refuses %s without contacting Kite', async (method) => {
    const calls = mockHttps(() => ({ status: 200, body: {} }));
    const res = await call(handler, { method, url: '/api/kite/orders/regular', headers: { 'x-access-token': 'k:t' }, body: { a: 1 } });
    expect(res.statusCode).toBe(405);
    expect(calls).toHaveLength(0);
  });

  it.each(['/api/kite@evil.example/x', '/api/kite.evil.example/x', '/api/kite:8080/x'])(
    'never leaves api.kite.trade (%s)', async (url) => {
      const calls = mockHttps(() => ({ status: 200, body: {} }));
      const res = await call(handler, { url, headers: { 'x-access-token': 'k:t' } });
      expect(res.statusCode).toBe(400);
      expect(calls).toHaveLength(0);
    });

  it('keeps protocol-relative looking paths on api.kite.trade', async () => {
    const calls = mockHttps(() => ({ status: 200, body: {} }));
    await call(handler, { url: '/api/kite//evil.example/x', headers: { 'x-access-token': 'k:t' } });
    expect(calls[0].hostname).toBe('api.kite.trade');
  });

  it('passes through upstream status and non-JSON bodies', async () => {
    mockHttps(() => ({ status: 503, body: 'Service Unavailable' }));
    const res = await call(handler, { url: '/api/kite/quote', headers: { 'x-access-token': 'k:t' } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toBe('Service Unavailable');
  });

  it('returns 502 on a connection error', async () => {
    mockHttps(() => { throw new Error('ECONNREFUSED'); });
    const res = await call(handler, { url: '/api/kite/quote', headers: { 'x-access-token': 'k:t' } });
    expect(res.statusCode).toBe(502);
    expect(res.body.error).toBe('Kite proxy error: ECONNREFUSED');
  });
});

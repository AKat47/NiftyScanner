import { describe, it, expect, beforeEach, vi } from 'vitest';
import yahoo from '../../netlify/functions/yahoo.mjs';
import kite from '../../netlify/functions/kite.mjs';
import { setNetlifyEnv, req } from '../helpers/netlify.mjs';
import { yahooChart, yahooEmpty, jsonResponse } from '../helpers/fixtures.mjs';

beforeEach(() => setNetlifyEnv({ KITE_API_KEY: 'test-kite-key' }));

describe('netlify yahoo function', () => {
  it('requires a symbol', async () => {
    const res = await yahoo(req('/api/yahoo'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'symbol required' });
  });

  it('appends .NS, passes the date range and normalises candles', async () => {
    fetch.mockResolvedValue(jsonResponse(yahooChart({
      timestamp: [1735689600, 1735776000, 1735862400],
      open: [10, null, 12], high: [11, 12, 13], low: [9, 10, 11], close: [10.5, null, 12.5], volume: [100, 200, null],
    })));
    const res = await yahoo(req('/api/yahoo?symbol=TCS&from=2025-01-01&to=2025-01-10'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ticker).toBe('TCS.NS');
    // bar with null close is dropped; missing volume becomes 0
    expect(body.candles).toEqual([
      ['2025-01-01T00:00:00.000Z', 10, 11, 9, 10.5, 100],
      ['2025-01-03T00:00:00.000Z', 12, 13, 11, 12.5, 0],
    ]);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.hostname).toBe('query1.finance.yahoo.com');
    expect(url.pathname).toBe('/v8/finance/chart/TCS.NS');
    expect(url.searchParams.get('period1')).toBe(String(Date.UTC(2025, 0, 1) / 1000));
    expect(url.searchParams.get('period2')).toBe(String(Date.UTC(2025, 0, 10) / 1000));
  });

  it('keeps already-qualified tickers as-is', async () => {
    fetch.mockResolvedValue(jsonResponse(yahooChart({ timestamp: [1], open: [1], high: [1], low: [1], close: [1], volume: [1] })));
    const body = await (await yahoo(req('/api/yahoo?symbol=RELIANCE.BO'))).json();
    expect(body.ticker).toBe('RELIANCE.BO');
  });

  it('returns 500 when Yahoo has no result', async () => {
    fetch.mockResolvedValue(jsonResponse(yahooEmpty));
    const res = await yahoo(req('/api/yahoo?symbol=NOPE'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/No data from Yahoo for NOPE\.NS/);
  });

  it('returns 500 when every bar is empty', async () => {
    fetch.mockResolvedValue(jsonResponse(yahooChart({ timestamp: [1, 2], close: [null, null] })));
    const res = await yahoo(req('/api/yahoo?symbol=TCS'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Empty candle data/);
  });

  it('returns 500 on network failure', async () => {
    fetch.mockRejectedValue(new Error('ECONNRESET'));
    const res = await yahoo(req('/api/yahoo?symbol=TCS'));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('ECONNRESET');
  });
});

describe('netlify kite proxy', () => {
  it('forwards the path and query to api.kite.trade with auth headers', async () => {
    fetch.mockResolvedValue(jsonResponse({ status: 'success', data: { x: 1 } }));
    const res = await kite(req('/api/kite/quote?i=NSE:TCS', { headers: { 'X-Access-Token': 'tok123' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'success', data: { x: 1 } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.kite.trade/quote?i=NSE:TCS');
    expect(init.headers).toEqual({ 'X-Kite-Version': '3', Authorization: 'token test-kite-key:tok123' });
  });

  it('passes upstream error statuses through', async () => {
    fetch.mockResolvedValue(jsonResponse({ status: 'error', message: 'Invalid token' }, 403));
    const res = await kite(req('/api/kite/user/profile'));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('Invalid token');
  });

  it('returns 500 when the upstream call throws', async () => {
    fetch.mockRejectedValue(new Error('boom'));
    const res = await kite(req('/api/kite/quote'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'boom' });
  });
});

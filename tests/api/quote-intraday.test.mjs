import { describe, it, expect, beforeEach } from 'vitest';
import { loadApi, call } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { yahooChart, yahooEmpty } from '../helpers/fixtures.mjs';

const tickerOf = (c) => decodeURIComponent(c.path.split('/')[4].split('?')[0]);

describe('api/quote', () => {
  let handler;
  beforeEach(() => { handler = loadApi('quote'); });

  const yahooFor = {
    '^NSEI': yahooChart({ timestamp: [1, 2], open: [100, 101], high: [102, 104], low: [99, 100], close: [100, 103], volume: [5, 6], meta: { regularMarketPrice: 105 } }),
    'TCS.NS': yahooChart({ timestamp: [1, 2], open: [10, 11], high: [11, 12], low: [9, 10], close: [10, 11], volume: [1, 2], meta: {} }),
    'NOPE.NS': yahooEmpty,
  };

  it('requires symbols', async () => {
    expect((await call(handler, {})).statusCode).toBe(400);
  });

  it('builds Yahoo quotes, mapping NIFTY50 to ^NSEI and skipping unknown symbols', async () => {
    const calls = mockHttps((c) => ({ body: yahooFor[tickerOf(c)] }));
    const res = await call(handler, { query: { symbols: 'NIFTY50, TCS ,NOPE' } });
    expect(calls.map(tickerOf).sort()).toEqual(['NOPE.NS', 'TCS.NS', '^NSEI']);
    expect(res.body.ok).toBe(true);
    expect(Object.keys(res.body.quotes).sort()).toEqual(['NIFTY50', 'TCS']);
    expect(res.body.quotes.NIFTY50).toEqual({
      ltp: 105, open: 101, high: 104, low: 100, pdc: 100, volume: 6, change: 5, source: 'yahoo',
    });
    // no realtime price -> last close; change vs previous close
    expect(res.body.quotes.TCS.ltp).toBe(11);
    expect(res.body.quotes.TCS.change).toBeCloseTo(10, 10);
  });

  it('uses Kite when a token is supplied and back-fills misses from Yahoo', async () => {
    const calls = mockHttps((c) => {
      if (c.hostname === 'api.kite.trade') {
        return { body: { data: { 'NSE:INFY': { last_price: 1500, ohlc: { open: 1490, high: 1510, low: 1480, close: 1495 }, volume: 999, change: 0.33 } } } };
      }
      return { body: yahooFor[tickerOf(c)] };
    });
    const res = await call(handler, { query: { symbols: 'INFY,TCS', kiteToken: 'k:t' } });
    expect(calls[0].path).toBe('/quote?i=NSE:INFY&i=NSE:TCS');
    expect(calls[0].headers.Authorization).toBe('token k:t');
    expect(res.body.quotes.INFY).toEqual({ ltp: 1500, open: 1490, high: 1510, low: 1480, pdc: 1495, volume: 999, change: 0.33, source: 'kite' });
    expect(res.body.quotes.TCS.source).toBe('yahoo');
  });

  it('reads the Kite token from the X-Kite-Token header and encodes symbols', async () => {
    const calls = mockHttps((c) => (c.hostname === 'api.kite.trade'
      ? { body: { data: { 'NSE:M&M': { last_price: 3000, ohlc: {} } } } }
      : { body: yahooFor[tickerOf(c)] }));
    const res = await call(handler, { headers: { 'x-kite-token': 'k:h' }, query: { symbols: 'M&M' } });
    expect(calls[0].headers.Authorization).toBe('token k:h');
    expect(calls[0].path).toBe('/quote?i=NSE:M%26M');
    expect(res.body.quotes['M&M'].source).toBe('kite');
  });

  it.each([
    ['a malformed symbol', 'TCS,../../x'],
    ['too many symbols', Array.from({ length: 501 }, (_, i) => 'S' + i).join(',')],
  ])('rejects %s without any upstream call', async (_, symbols) => {
    const calls = mockHttps(() => ({ body: yahooEmpty }));
    const res = await call(handler, { query: { symbols } });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('falls back entirely to Yahoo when Kite rejects the token', async () => {
    mockHttps((c) => (c.hostname === 'api.kite.trade'
      ? { status: 403, body: { status: 'error', message: 'Incorrect api_key or access_token' } }
      : { body: yahooFor[tickerOf(c)] }));
    const res = await call(handler, { query: { symbols: 'TCS', kiteToken: 'bad' } });
    expect(res.body.quotes.TCS.source).toBe('yahoo');
  });
});

describe('api/intraday', () => {
  let handler;
  beforeEach(() => { handler = loadApi('intraday'); });

  it('requires symbols', async () => {
    expect((await call(handler, {})).statusCode).toBe(400);
  });

  it('computes the opening range, LTP and volume ratio', async () => {
    mockHttps(() => ({ body: yahooChart({
      timestamp: [100, 200, 300, 400],
      open: [100, null, 103, 104], high: [105, 1, 106, 108], low: [98, 1, 102, 103], close: [104, 1, 105, 107], volume: [9000, 1, 1000, 3000],
      meta: { regularMarketChangePercent: 1.25 },
    }) }));
    const res = await call(handler, { query: { symbols: 'TCS' } });
    const d = res.body.data.TCS;
    expect(d.orbH).toBe(105);
    expect(d.orbL).toBe(98);
    expect(d.orbSize).toBe(7);
    expect(d.ltp).toBe(107); // no meta price -> last close
    expect(d.change).toBe(1.25);
    expect(d.candles).toHaveLength(3); // null-open bar dropped
    expect(d.avgVol).toBe(2000); // excludes the opening candle
    expect(d.volRatio).toBe(1.5);
  });

  it('omits symbols that fail or have no bars', async () => {
    mockHttps((c) => (c.path.includes('BAD') ? (() => { throw new Error('x'); })() : { body: yahooEmpty }));
    const res = await call(handler, { query: { symbols: 'BAD,EMPTY' } });
    expect(res.body).toEqual({ ok: true, data: {} });
  });
});

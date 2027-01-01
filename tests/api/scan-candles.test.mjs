import { describe, it, expect, beforeEach, vi } from 'vitest';
import { loadApi, call, env } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { fakeMongo } from '../helpers/mongo.mjs';
import { ANGEL_ENV, ANGEL_CANDLES, angelHandler } from '../helpers/angel.mjs';
import { yahooChart } from '../helpers/fixtures.mjs';

const NOW = new Date('2026-12-28T05:10:00Z'); // 10:40 IST -> hour key 2026-12-28-10
const HOUR = '2026-12-28-10';
const yahooOk = yahooChart({ timestamp: [1735689600], open: [1], high: [2], low: [0.5], close: [1.5], volume: [10] });
const yahooCandles = [['2025-01-01T00:00:00.000Z', 1, 2, 0.5, 1.5, 10]];

// Routes Angel calls to the Angel fake and Yahoo calls to `yahoo(ticker)`.
function providers({ angel = angelHandler(), yahoo = () => ({ body: yahooOk }) } = {}) {
  return mockHttps((c) => (c.hostname === 'query1.finance.yahoo.com'
    ? yahoo(decodeURIComponent(c.path.split('/')[4].split('?')[0]))
    : angel(c)));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fakeMongo.reset();
  env({ MONGODB_URI: 'mongodb://fake', ...ANGEL_ENV });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('api/scan (batch)', () => {
  let handler;
  beforeEach(() => { handler = loadApi('scan'); });

  it('requires symbols', async () => {
    expect((await call(handler, {})).statusCode).toBe(400);
  });

  it.each([
    ['a malformed symbol', 'TCS,{"$gt":""}'],
    ['too many symbols', Array.from({ length: 501 }, (_, i) => 'S' + i).join(',')],
  ])('rejects %s before touching MongoDB or any provider', async (_, symbols) => {
    const calls = providers();
    const res = await call(handler, { query: { symbols, from: '2025-01-01', to: '2025-01-31' } });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
    expect(fakeMongo.clients).toHaveLength(0);
  });

  it('returns cache hits without any provider calls and fetches only misses', async () => {
    await fakeMongo.collection('candles').updateOne({ _id: 'TCS_' + HOUR },
      { $set: { symbol: 'TCS', candles: [[9]], source: 'angel' } }, { upsert: true });
    const calls = providers();
    const res = await call(handler, { query: { symbols: 'TCS,INFY', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.body.ok).toBe(true);
    expect(res.body.date).toBe('2026-12-28');
    expect(res.body.results.TCS).toEqual({ candles: [[9]], source: 'angel', cached: true });
    expect(res.body.results.INFY).toEqual({ candles: ANGEL_CANDLES, source: 'angel', cached: false });
    const searches = calls.filter((c) => c.path.endsWith('/searchScrip')).map((c) => JSON.parse(c.body).searchscrip);
    expect(searches).toEqual(['INFY']);
    expect(fakeMongo.collection('candles').docs.get('INFY_' + HOUR)).toMatchObject({ symbol: 'INFY', source: 'angel' });
  });

  it('sends index symbols straight to Yahoo with their index ticker', async () => {
    const tickers = [];
    const calls = providers({ yahoo: (t) => { tickers.push(t); return { body: yahooOk }; } });
    const res = await call(handler, { query: { symbols: 'NIFTY50,SENSEX', from: '2025-01-01', to: '2025-01-31' } });
    expect(tickers.sort()).toEqual(['^BSESN', '^NSEI']);
    expect(calls.some((c) => c.hostname === 'apiconnect.angelone.in')).toBe(false);
    expect(res.body.results.NIFTY50).toEqual({ candles: yahooCandles, source: 'yahoo', cached: false });
  });

  it('force=1 ignores the cache', async () => {
    await fakeMongo.collection('candles').updateOne({ _id: 'TCS_' + HOUR },
      { $set: { symbol: 'TCS', candles: [[9]], source: 'angel' } }, { upsert: true });
    providers();
    const res = await call(handler, { query: { symbols: 'TCS', from: 'a', to: 'b', force: '1' } });
    expect(res.body.results.TCS.cached).toBe(false);
  });

  it('falls back to Yahoo per symbol when Angel fails', async () => {
    env({ ANGEL_API_KEY: undefined });
    providers();
    const res = await call(handler, { query: { symbols: 'TCS', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.body.results.TCS).toEqual({ candles: yahooCandles, source: 'yahoo', cached: false });
  });

  it('reports a per-symbol error when all sources fail', async () => {
    env({ ANGEL_API_KEY: undefined });
    providers({ yahoo: () => ({ body: { chart: { result: null } } }) });
    const res = await call(handler, { query: { symbols: 'TCS', from: 'a', to: 'b' } });
    expect(res.body.results.TCS.error).toMatch(/All sources failed for TCS/);
  });

  it('keeps other symbols when one fails', async () => {
    env({ ANGEL_API_KEY: undefined });
    providers({ yahoo: (t) => ({ body: t === 'BAD.NS' ? {} : yahooOk }) });
    const res = await call(handler, { query: { symbols: 'TCS,BAD', from: 'a', to: 'b' } });
    expect(res.body.results.TCS.candles).toEqual(yahooCandles);
    expect(res.body.results.BAD.candles).toBeUndefined();
    expect(res.body.results.BAD.error).toBeTruthy();
  });

  it('returns 500 when the database is unavailable', async () => {
    env({ MONGODB_URI: undefined });
    const res = await call(handler, { query: { symbols: 'TCS' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toBe('MONGODB_URI env var not set');
  });
});

describe('api/candles (single symbol)', () => {
  let handler;
  beforeEach(() => { handler = loadApi('candles'); });

  it('requires a symbol', async () => {
    expect((await call(handler, {})).statusCode).toBe(400);
  });

  it('rejects a malformed symbol before touching MongoDB', async () => {
    const calls = providers();
    const res = await call(handler, { query: { symbol: 'TCS_2026-12-28-10\u0000', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
    expect(fakeMongo.clients).toHaveLength(0);
  });

  it('uses an hourly IST cache key', async () => {
    await fakeMongo.collection('candles').updateOne({ _id: 'TCS_' + HOUR },
      { $set: { candles: [[7]], source: 'yahoo' } }, { upsert: true });
    const res = await call(handler, { query: { symbol: 'TCS' } });
    expect(res.body).toEqual({ ok: true, candles: [[7]], source: 'yahoo', cached: true });
  });

  it('fetches from Angel on a miss and stores it under the hourly key', async () => {
    providers();
    const res = await call(handler, { query: { symbol: 'TCS', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.body).toEqual({ ok: true, candles: ANGEL_CANDLES, source: 'angel', cached: false });
    expect(fakeMongo.collection('candles').docs.get('TCS_' + HOUR)).toMatchObject({ date: '2026-12-28', source: 'angel' });
  });

  it('falls back to Yahoo and returns 500 when both fail', async () => {
    env({ ANGEL_API_KEY: undefined });
    providers();
    let res = await call(handler, { query: { symbol: 'TCS', from: '2025-01-01', to: '2025-01-31' } });
    expect(res.body.source).toBe('yahoo');

    handler = loadApi('candles');
    providers({ yahoo: () => ({ body: {} }) });
    res = await call(handler, { query: { symbol: 'TCS', from: '2025-01-01', to: '2025-01-31', force: '1' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toBe('All sources failed for TCS: No Yahoo data for TCS.NS');
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setNetlifyEnv, req } from '../helpers/netlify.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { fakeMongo } from '../helpers/mongo.mjs';
import { ANGEL_ENV, ANGEL_CANDLES, angelHandler } from '../helpers/angel.mjs';
import { yahooChart, jsonResponse } from '../helpers/fixtures.mjs';

vi.mock('mongodb', async () => ({ MongoClient: (await import('../helpers/mongo.mjs')).FakeMongoClient }));

let candles;
const NOW = new Date('2026-12-28T12:00:00Z'); // 17:30 IST, 2026-12-28
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fakeMongo.reset();
  vi.resetModules();
  candles = (await import('../../netlify/functions/candles.mjs')).default;
  setNetlifyEnv({ MONGODB_URI: 'mongodb://fake', ...ANGEL_ENV });
});

const url = '/api/candles?symbol=TCS&from=2025-01-01&to=2025-01-31';

describe('netlify candles function', () => {
  it('requires a symbol', async () => {
    expect((await candles(req('/api/candles'))).status).toBe(400);
  });

  it('rejects a malformed symbol before touching MongoDB', async () => {
    setNetlifyEnv({ MONGODB_URI: 'mongodb://fake', ...ANGEL_ENV });
    const res = await candles(req('/api/candles?symbol=' + encodeURIComponent('TCS/../x')));
    expect(res.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('errors when MONGODB_URI is not set', async () => {
    setNetlifyEnv(ANGEL_ENV);
    const res = await candles(req(url));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('MONGODB_URI env var not set');
  });

  it('serves a cache hit without calling any provider', async () => {
    await fakeMongo.collection('candles').updateOne({ _id: 'TCS_2026-12-28' }, { $set: { candles: [[1]], source: 'angel' } }, { upsert: true });
    const res = await candles(req(url));
    expect(await res.json()).toEqual({ ok: true, candles: [[1]], source: 'angel', cached: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the IST date for the cache key', async () => {
    vi.setSystemTime(new Date('2026-12-28T19:00:00Z')); // already 29th in IST
    mockHttps(angelHandler());
    await candles(req(url));
    expect(fakeMongo.collection('candles').docs.has('TCS_2026-12-29')).toBe(true);
  });

  it('on a miss fetches from Angel and stores the result', async () => {
    mockHttps(angelHandler());
    const res = await candles(req(url));
    expect(await res.json()).toEqual({ ok: true, candles: ANGEL_CANDLES, source: 'angel', cached: false });
    const doc = fakeMongo.collection('candles').docs.get('TCS_2026-12-28');
    expect(doc).toMatchObject({ symbol: 'TCS', date: '2026-12-28', source: 'angel', candles: ANGEL_CANDLES });
  });

  it('falls back to Yahoo when Angel fails', async () => {
    mockHttps(() => { throw new Error('angel down'); });
    fetch.mockResolvedValue(jsonResponse(yahooChart({ timestamp: [1735689600], open: [1], high: [2], low: [0.5], close: [1.5], volume: [10] })));
    const res = await candles(req(url));
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, source: 'yahoo', cached: false });
    expect(body.candles).toEqual([['2025-01-01T00:00:00.000Z', 1, 2, 0.5, 1.5, 10]]);
    expect(new URL(fetch.mock.calls[0][0]).pathname).toBe('/v8/finance/chart/TCS.NS');
  });

  it('force=1 bypasses and overwrites the cache', async () => {
    await fakeMongo.collection('candles').updateOne({ _id: 'TCS_2026-12-28' }, { $set: { candles: [[1]], source: 'yahoo' } }, { upsert: true });
    mockHttps(angelHandler());
    const body = await (await candles(req(url + '&force=1'))).json();
    expect(body.cached).toBe(false);
    expect(fakeMongo.collection('candles').docs.get('TCS_2026-12-28').candles).toEqual(ANGEL_CANDLES);
  });

  it('returns 500 when every source fails', async () => {
    setNetlifyEnv({ MONGODB_URI: 'mongodb://fake' }); // no Angel creds
    fetch.mockResolvedValue(jsonResponse({ chart: { result: null } }));
    const res = await candles(req(url));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('All sources failed for TCS: No Yahoo data for TCS.NS');
  });
});

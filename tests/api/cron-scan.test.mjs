import { describe, it, expect, beforeEach, vi } from 'vitest';
import { loadApi, call, env } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { fakeMongo } from '../helpers/mongo.mjs';

const TWILIO = { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'test-token', TWILIO_FROM: 'whatsapp:+10000000000', TWILIO_TO: 'whatsapp:+10000000001' };
const OPEN = new Date('2026-12-28T05:00:00Z');   // Mon 10:30 IST
const CLOSED = new Date('2026-12-28T12:00:00Z'); // Mon 17:30 IST

function spark(prices) {
  return { spark: { result: Object.entries(prices).map(([s, p]) => ({ symbol: s + '.NS', response: [{ dataPoints: [{ close: p - 1 }, { close: p }] }] })) } };
}

async function savePortfolio(portfolio) {
  await fakeMongo.collection('paper_portfolio').updateOne({ _id: 'default' }, { $set: { portfolio } }, { upsert: true });
}

let handler;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(OPEN);
  fakeMongo.reset();
  env({ MONGODB_URI: 'mongodb://fake', CRON_SECRET: 'test-cron', ...TWILIO });
  handler = loadApi('cron-scan');
});
const cron = () => call(handler, { headers: { authorization: 'Bearer test-cron' } });

describe('api/cron-scan', () => {
  it('rejects requests without the cron secret', async () => {
    const res = await call(handler, { headers: { authorization: 'Bearer nope' } });
    expect(res.statusCode).toBe(401);
  });

  it('fails closed when CRON_SECRET is not configured', async () => {
    env({ CRON_SECRET: undefined });
    await savePortfolio({ cash: 0, positions: [{ id: 'a', sym: 'TCS', entry: 100, stop: 95, qty: 1 }] });
    const calls = mockHttps(() => ({ body: spark({ TCS: 90 }) }));
    const res = await call(handler, { headers: {} });
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe('CRON_SECRET env var not set on the server');
    expect(calls).toHaveLength(0);
    expect(fakeMongo.collection('paper_portfolio').docs.get('default').portfolio.positions).toHaveLength(1);
  });

  it('skips outside market hours', async () => {
    vi.setSystemTime(CLOSED);
    expect((await cron()).body).toEqual({ ok: true, skipped: true, reason: 'Market closed' });
  });

  it('skips when there is no portfolio or no open position', async () => {
    expect((await cron()).body.reason).toBe('No portfolio saved yet');
    await savePortfolio({ positions: [], trades: [], cash: 1 });
    expect((await cron()).body.reason).toBe('No open positions');
  });

  it('closes positions on stop / target, updates cash and sends WhatsApp alerts', async () => {
    await savePortfolio({
      capital: 500000, cash: 1000, trades: [{ id: 'old' }],
      positions: [
        { id: 'a', sym: 'TCS', entry: 100, stop: 95, target: 120, qty: 10, time: 't1' },  // stop hit
        { id: 'b', sym: 'INFY', entry: 200, stop: 190, target: 220, qty: 5, time: 't2' }, // target hit
        { id: 'c', sym: 'WIPRO', entry: 50, stop: 45, target: 60, qty: 2 },               // untouched
      ],
    });
    const calls = mockHttps((c) => (c.hostname === 'query1.finance.yahoo.com'
      ? { body: spark({ TCS: 94, INFY: 225, WIPRO: 52 }) }
      : { status: 201, body: { sid: 'x' } }));

    const res = await cron();
    expect(res.body).toMatchObject({ ok: true, closed: 2, remaining: 1 });

    const spark_ = calls.find((c) => c.hostname === 'query1.finance.yahoo.com');
    expect(decodeURIComponent(spark_.path)).toContain('symbols=TCS.NS,INFY.NS,WIPRO.NS');

    const saved = fakeMongo.collection('paper_portfolio').docs.get('default').portfolio;
    expect(saved.positions).toEqual([{ id: 'c', sym: 'WIPRO', entry: 50, stop: 45, target: 60, qty: 2, ltp: 52 }]);
    // exits are booked at the stop / target level, not the LTP
    expect(saved.cash).toBe(1000 + 95 * 10 + 220 * 5);
    expect(saved.trades.map((t) => [t.id, t.reason, t.exit, t.pnl])).toEqual([
      ['b', 'Target Hit', 220, 100],
      ['a', 'Stop Loss', 95, -50],
      ['old', undefined, undefined, undefined],
    ]);
    expect(saved.capital).toBe(500000);

    const twilio = calls.filter((c) => c.hostname === 'api.twilio.com');
    expect(twilio).toHaveLength(2);
    const bodies = twilio.map((c) => new URLSearchParams(c.body).get('Body'));
    expect(bodies[0]).toContain('Stop Loss — TCS');
    expect(bodies[1]).toContain('Target Hit — INFY');
  });

  it('keeps positions open (using last known LTP) when prices are unavailable', async () => {
    await savePortfolio({ cash: 0, positions: [{ id: 'a', sym: 'TCS', entry: 100, stop: 95, target: 120, qty: 1, ltp: 101 }] });
    mockHttps(() => { throw new Error('yahoo down'); });
    const res = await cron();
    expect(res.body).toMatchObject({ ok: true, closed: 0, remaining: 1 });
    expect(fakeMongo.collection('paper_portfolio').docs.get('default').portfolio.positions[0].ltp).toBe(101);
  });

  it('does not call Twilio when it is not configured', async () => {
    env({ TWILIO_ACCOUNT_SID: undefined });
    await savePortfolio({ cash: 0, positions: [{ id: 'a', sym: 'TCS', entry: 100, stop: 95, qty: 1 }] });
    const calls = mockHttps(() => ({ body: spark({ TCS: 90 }) }));
    expect((await cron()).body.closed).toBe(1);
    expect(calls.some((c) => c.hostname === 'api.twilio.com')).toBe(false);
  });

  it('reports database errors in the body', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeMongo.failConnect = true;
    const res = await cron();
    expect(res.body.ok).toBe(false);
  });
});

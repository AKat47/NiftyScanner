import { describe, it, expect, beforeEach } from 'vitest';
import { loadIndexFunctions } from '../helpers/indexFunctions.mjs';
import { healthyUptrend, steadyDowntrend, series } from '../helpers/candles.mjs';

const S = { results: {} };
const F = loadIndexFunctions(
  ['sma', 'calcRSI', 'calcATR', 'calcADX', 'calcVolatility', 'applyStrategy', 'marketRegime',
    'btScore', 'btSL', 'btSlice', 'runBacktest'],
  { S },
);

beforeEach(() => { S.results = {}; });

// Recompute the score from the component flags the function reports, so any
// drift between the reported breakdown and the total is caught.
function scoreFromParts(r) {
  let s = (r.trendOk ? 20 : 0) + (r.price50Ok ? 10 : 0) + (r.price200Ok ? 10 : 0) + (r.rsiOk ? 10 : 0)
    + r.adxPts + r.rsPts + r.volPts + r.h52Pts + (r.volContr ? 5 : 0)
    - (r.rsiPenalty ? 10 : 0) - (r.wrePenalty ? 10 : 0) - (r.delivPenalty ? 10 : 0) - (r.earnPenalty ? 20 : 0);
  return Math.min(s, 120);
}

describe('applyStrategy', () => {
  it('scores a healthy uptrend with a volume spike as an elite buy', () => {
    const raw = healthyUptrend();
    const r = F.applyStrategy(raw, 'TCS', 'IT', 'yahoo');
    expect(r).toMatchObject({
      symbol: 'TCS', sector: 'IT', source: 'yahoo',
      trendOk: true, price50Ok: true, price200Ok: true, rsiOk: true, adxOk: true,
      adxPts: 15, volPts: 15, h52Pts: 10, rsPts: 0, rs: null,
      rsiPenalty: false, wrePenalty: false, delivPenalty: false, earnPenalty: false,
      classification: 'elite', signal: 'buy', volMultiple: '2.5',
    });
    expect(r.score).toBe(scoreFromParts(r));
    expect(r.score).toBeGreaterThanOrEqual(90);
    expect(r.close).toBe(raw.at(-1)[4]);
    expect(r.chg).toBeCloseTo(-1, 10); // last bar of the pattern is a 1% down day
  });

  it('places the stop at the tighter of the 10-day low and close - 2*ATR', () => {
    const r = F.applyStrategy(healthyUptrend(), 'TCS', 'IT', 'yahoo');
    expect(+r.stopLoss).toBeCloseTo(Math.max(r.low10, r.close - 2 * r.atrVal), 2);
    expect(+r.stopLoss).toBeLessThan(r.close);
  });

  it('redistributes the MQS weights when relative strength is unavailable', () => {
    const r = F.applyStrategy(healthyUptrend(), 'TCS', 'IT', 'yahoo');
    const expected = (0.50 * (r.adxPts / 15) + 0.33 * (r.volPts / 15) + 0.17 * (r.h52Pts / 15)) * 100;
    expect(r.mqs).toBe(expected.toFixed(1));
  });

  it('awards relative-strength points versus NIFTY50', () => {
    S.results.NIFTY50 = { stock6M: 5, close: 120, sma50: 110, sma200: 100 };
    const r = F.applyStrategy(healthyUptrend(), 'TCS', 'IT', 'yahoo');
    expect(r.rs).toBeCloseTo(r.stock6M - 5, 10);
    expect(r.rs).toBeGreaterThan(15);
    expect(r.rsPts).toBe(15);
    const expected = (0.40 * 1 + 0.30 * (r.adxPts / 15) + 0.20 * (r.volPts / 15) + 0.10 * (r.h52Pts / 15)) * 100;
    expect(r.mqs).toBe(expected.toFixed(1));
    expect(r.score).toBe(scoreFromParts(r));
  });

  it('downgrades a buy to watch when the NIFTY50 regime is bearish', () => {
    S.results.NIFTY50 = { stock6M: -10, close: 90, sma50: 95, sma200: 100 };
    expect(F.marketRegime().bullish).toBe(false);
    const r = F.applyStrategy(healthyUptrend(), 'TCS', 'IT', 'yahoo');
    expect(r.classification).toBe('elite');
    expect(r.signal).toBe('watch');
  });

  it('does not apply the regime filter to NIFTY50 itself', () => {
    S.results.NIFTY50 = { stock6M: -10, close: 90, sma50: 95, sma200: 100 };
    const r = F.applyStrategy(healthyUptrend(), 'NIFTY50', 'Index', 'yahoo');
    expect(r.signal).toBe('buy');
  });

  it('classifies a downtrend as weak / sell', () => {
    const r = F.applyStrategy(steadyDowntrend(), 'XYZ', 'Auto', 'angel');
    expect(r.trendOk).toBe(false);
    expect(r.price50Ok).toBe(false);
    expect(r.classification).toBe('weak');
    expect(r.signal).toBe('sell');
    expect(r.score).toBe(scoreFromParts(r));
  });

  it('applies the earnings-miss penalty after a >3% gap down that has not recovered', () => {
    const raw = healthyUptrend();
    const k = raw.length - 20;
    const pc = raw[k - 1][4];
    // gap down 6% and stay there
    for (let i = k; i < raw.length; i++) {
      const c = pc * 0.94;
      raw[i] = [raw[i][0], c, c * 1.002, c * 0.998, c, 1000];
    }
    const r = F.applyStrategy(raw, 'TCS', 'IT', 'yahoo');
    expect(r.earnPenalty).toBe(true);
    expect(r.score).toBe(scoreFromParts(r));
  });

  it('applies the RSI overbought penalty above 80', () => {
    const r = F.applyStrategy(series(260, () => 0.01), 'TCS', 'IT', 'yahoo');
    expect(r.rsiVal).toBeGreaterThan(80);
    expect(r.rsiPenalty).toBe(true);
    expect(r.rsiOk).toBe(false);
  });
});

describe('marketRegime', () => {
  it('assumes bullish while NIFTY50 data is pending', () => {
    expect(F.marketRegime().bullish).toBe(true);
  });
  it('is bullish when NIFTY50 is above its 200 SMA', () => {
    S.results.NIFTY50 = { close: 110, sma50: 90, sma200: 100 };
    expect(F.marketRegime().bullish).toBe(true);
  });
  it('is bullish on a golden cross even if price dips below the 200 SMA', () => {
    S.results.NIFTY50 = { close: 95, sma50: 105, sma200: 100 };
    expect(!!F.marketRegime().bullish).toBe(true);
  });
});

describe('backtest engine', () => {
  it('btScore returns 0 with fewer than 60 bars and caps at 100', () => {
    expect(F.btScore(healthyUptrend(59))).toBe(0);
    const s = F.btScore(healthyUptrend(260));
    expect(s).toBeGreaterThanOrEqual(80);
    expect(s).toBeLessThanOrEqual(100);
    expect(F.btScore(steadyDowntrend(260))).toBeLessThan(65);
  });

  it('btSL is the higher of the 10-bar low and close - 2*ATR', () => {
    const raw = healthyUptrend(100);
    const lows = raw.map((c) => c[3]);
    const low10 = Math.min(...lows.slice(-10));
    const atr = F.calcATR(raw.map((c) => c[2]), lows, raw.map((c) => c[4]), 14);
    expect(F.btSL(raw)).toBeCloseTo(Math.max(low10, raw.at(-1)[4] - 2 * atr), 10);
  });

  it('runBacktest needs at least 220 candles', () => {
    S.results.TCS = { _candles: healthyUptrend(219) };
    expect(F.runBacktest('TCS')).toBeNull();
    expect(F.runBacktest('MISSING')).toBeNull();
  });

  it('holds an open trade through a persistent uptrend and matches buy-and-hold', () => {
    const raw = healthyUptrend(400);
    S.results.TCS = { _candles: raw };
    const bt = F.runBacktest('TCS');
    expect(bt.n).toBe(1);
    expect(bt.trades[0].why).toBe('Open');
    expect(bt.trades[0].ep).toBe(raw[201][1]); // entry at next bar's open
    expect(bt.bhRet).toBeCloseTo((raw.at(-1)[4] - raw[200][4]) / raw[200][4] * 100, 10);
    expect(bt.wr).toBe(0); // open trades are excluded from win-rate
    expect(bt.from).toBe(raw[200][0]);
    expect(bt.to).toBe(raw.at(-1)[0]);
  });

  it('exits on a breakdown and keeps the equity curve consistent with trade returns', () => {
    const raw = series(400, (i) => (i < 300 ? (i % 4 === 3 ? -0.01 : 0.008) : -0.02));
    S.results.TCS = { _candles: raw };
    const bt = F.runBacktest('TCS');
    const closed = bt.trades.filter((t) => t.why !== 'Open');
    expect(closed.length).toBeGreaterThan(0);
    closed.forEach((t) => expect(['Stop', 'Score']).toContain(t.why));
    const compounded = bt.trades.reduce((v, t) => v * (1 + t.ret / 100), 100);
    expect(bt.totalRet).toBeCloseTo(compounded - 100, 8);
    expect(bt.eq.at(-1).v).toBeCloseTo(compounded, 8);
    expect(bt.mdd).toBeGreaterThanOrEqual(0);
    expect(bt.wr).toBeGreaterThanOrEqual(0);
    expect(bt.wr).toBeLessThanOrEqual(100);
  });
});

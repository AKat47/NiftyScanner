import { describe, it, expect } from 'vitest';
import { loadIndexFunctions } from '../helpers/indexFunctions.mjs';

const { sma, calcRSI, calcATR, calcADX, calcVolatility } =
  loadIndexFunctions(['sma', 'calcRSI', 'calcATR', 'calcADX', 'calcVolatility']);

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

describe('sma', () => {
  it('averages the last n values', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
    expect(sma([10, 20], 2)).toBe(15);
  });
  it('returns null when there are fewer than n values', () => {
    expect(sma([1, 2], 3)).toBeNull();
  });
});

describe('calcRSI (Wilder, 14)', () => {
  // Classic worked example (Wilder / StockCharts RSI table). Over the first
  // 14 changes gains sum to 3.34 and losses to 1.40 (StockCharts shows 70.53
  // because its table rounds intermediates; the exact value is 70.46).
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
    45.89, 46.03, 45.61, 46.28, 46.28];

  it('matches the published seed value after 14 changes', () => {
    expect(calcRSI(closes)).toBeCloseTo(100 - 100 / (1 + 3.34 / 1.40), 10);
    expect(calcRSI(closes)).toBeCloseTo(70.46, 2);
  });
  it('applies Wilder smoothing to subsequent closes', () => {
    // next close 46.00 is a 0.28 loss: ag = (ag*13 + 0)/14, al = (al*13 + 0.28)/14
    const ag = (3.34 / 14) * 13 / 14;
    const al = ((1.40 / 14) * 13 + 0.28) / 14;
    expect(calcRSI([...closes, 46.00])).toBeCloseTo(100 - 100 / (1 + ag / al), 10);
    expect(calcRSI([...closes, 46.00])).toBeCloseTo(66.25, 2);
    // then a 0.03 gain
    const ag2 = (ag * 13 + 0.03) / 14, al2 = (al * 13) / 14;
    expect(calcRSI([...closes, 46.00, 46.03])).toBeCloseTo(100 - 100 / (1 + ag2 / al2), 10);
  });
  it('returns null with fewer than 15 closes', () => {
    expect(calcRSI(closes.slice(0, 14))).toBeNull();
  });
  it('is 100 for a series with no losses and 0 with no gains', () => {
    expect(calcRSI(range(30, (i) => 100 + i))).toBe(100);
    expect(calcRSI(range(30, (i) => 100 - i))).toBe(0);
  });
  it('stays near 50 when gains and losses are balanced', () => {
    const rsi = calcRSI(range(31, (i) => (i % 2 ? 101 : 100)));
    expect(rsi).toBeGreaterThan(45);
    expect(rsi).toBeLessThan(55);
  });
});

describe('calcATR', () => {
  it('equals the bar range when there are no gaps', () => {
    const closes = range(30, () => 101);
    expect(calcATR(range(30, () => 102), range(30, () => 100), closes, 14)).toBeCloseTo(2, 10);
  });
  it('uses the previous close when it extends the true range', () => {
    // each bar gaps up by 5 from previous close; high-low is only 1
    const closes = range(16, (i) => 100 + 5 * i);
    const highs = closes.map((c) => c + 0.5);
    const lows = closes.map((c) => c - 0.5);
    // TR = max(1, |h - pc|=5.5, |l - pc|=4.5) = 5.5
    expect(calcATR(highs, lows, closes, 14)).toBeCloseTo(5.5, 10);
  });
  it('defaults to a 14 period and returns null when data is too short', () => {
    expect(calcATR(range(14, () => 2), range(14, () => 1), range(14, () => 1.5))).toBeNull();
    expect(calcATR(range(15, () => 2), range(15, () => 1), range(15, () => 1.5))).toBeCloseTo(1, 10);
  });
});

describe('calcADX', () => {
  it('returns null without at least 2n+1 bars', () => {
    const a = range(28, (i) => i + 1);
    expect(calcADX(a, a, a, 14)).toBeNull();
  });
  it('is high for a persistent one-directional trend', () => {
    const closes = range(80, (i) => 100 + 2 * i);
    const adx = calcADX(closes.map((c) => c + 1), closes.map((c) => c - 1), closes, 14);
    expect(adx).toBeGreaterThan(90);
    expect(adx).toBeLessThanOrEqual(100);
  });
  it('is 0 for completely flat bars', () => {
    const flat = range(60, () => 100);
    expect(calcADX(flat.map((c) => c + 1), flat.map((c) => c - 1), flat, 14)).toBe(0);
  });
  it('is low for a choppy, directionless market', () => {
    const closes = range(120, (i) => 100 + (i % 2 ? 1 : -1));
    const adx = calcADX(closes.map((c) => c + 1), closes.map((c) => c - 1), closes, 14);
    expect(adx).toBeLessThan(20);
  });
});

describe('calcVolatility', () => {
  it('is 0 for constant percentage growth', () => {
    expect(calcVolatility(range(30, (i) => 100 * 1.01 ** i), 20)).toBeCloseTo(0, 10);
  });
  it('is the population std-dev of log returns in percent', () => {
    const r = Math.log(1.02);
    const closes = [100];
    for (let i = 0; i < 20; i++) closes.push(closes.at(-1) * Math.exp(i % 2 ? -r : r));
    // returns alternate +r / -r -> mean 0, std = r
    expect(calcVolatility(closes, 20)).toBeCloseTo(r * 100, 10);
  });
  it('only uses the last n+1 closes', () => {
    const calm = range(21, (i) => 100 * 1.01 ** i);
    const noisy = [5, 500, 7, 300];
    expect(calcVolatility([...noisy, ...calm], 20)).toBeCloseTo(0, 10);
  });
  it('returns null when data is too short', () => {
    expect(calcVolatility([1, 2, 3], 20)).toBeNull();
  });
});

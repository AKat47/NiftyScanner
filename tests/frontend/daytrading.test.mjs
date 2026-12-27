import { describe, it, expect, vi } from 'vitest';
import { loadIndexFunctions } from '../helpers/indexFunctions.mjs';

const F = loadIndexFunctions(['gapPct', 'daySetup', 'orbSignal', 'fmtPct']);

describe('gapPct', () => {
  it('computes the opening gap versus previous close', () => {
    expect(F.gapPct({ open: 103, pdc: 100 })).toBeCloseTo(3, 10);
    expect(F.gapPct({ open: 98, pdc: 100 })).toBeCloseTo(-2, 10);
  });
  it('returns 0 when inputs are missing', () => {
    expect(F.gapPct(null)).toBe(0);
    expect(F.gapPct({ open: 100 })).toBe(0);
    expect(F.gapPct({ pdc: 100 })).toBe(0);
  });
});

describe('daySetup', () => {
  it('Gap Up Play (>2.5%): stop at open, 2R target', () => {
    const r = F.daySetup({ open: 103, pdc: 100, ltp: 105 }, 102, 98);
    expect(r).toMatchObject({ type: 'Gap Up Play', entry: 105, stop: 103, target: 109 });
  });
  it('Gap Up Play with price below the stop has no target', () => {
    const r = F.daySetup({ open: 103, pdc: 100, ltp: 102 }, 102, 98);
    expect(r.target).toBeNull();
  });
  it('Gap Up (0.8%-2.5%): enter above PDH, project PDH-PDC', () => {
    const r = F.daySetup({ open: 101.5, pdc: 100, ltp: 101.8 }, 102, 98);
    expect(r).toMatchObject({ type: 'Gap Up', entry: 102.5, stop: 100, target: 104 });
    expect(r.note).toContain('102');
  });
  it('Gap Up without PDH falls back to LTP entry', () => {
    const r = F.daySetup({ open: 101.5, pdc: 100, ltp: 101.8 });
    expect(r).toMatchObject({ entry: 101.8, target: null });
  });
  it('Gap Down Play (<-2.5%): stop at open, 2R target below', () => {
    const r = F.daySetup({ open: 97, pdc: 100, ltp: 96 }, 102, 98);
    expect(r).toMatchObject({ type: 'Gap Down Play', entry: 96, stop: 97, target: 94 });
  });
  it('Gap Down (-0.8% to -2.5%): projects below PDL', () => {
    const r = F.daySetup({ open: 98.5, pdc: 100, ltp: 98.4 }, 102, 98);
    expect(r).toMatchObject({ type: 'Gap Down', entry: 98.4, stop: 100, target: 96 });
  });
  it('flat open is an inside-range breakout setup', () => {
    const r = F.daySetup({ open: 100.2, pdc: 100, ltp: 100.1 }, 102, 98);
    expect(r).toMatchObject({ type: 'Inside Open', entry: 102, stop: 98, target: 106 });
  });
});

describe('orbSignal', () => {
  const base = { orbH: 110, orbL: 100, volRatio: 1, change: 0 };

  it('reports missing / invalid data', () => {
    expect(F.orbSignal(null, 0).type).toBe('No Data');
    expect(F.orbSignal({ ...base, ltp: 0 }, 0).type).toBe('No Data');
    expect(F.orbSignal({ ...base, orbH: 100, orbL: 100, ltp: 105 }, 0).type).toBe('Invalid ORB');
  });

  it('needs a 10% buffer beyond the range to call a breakout', () => {
    expect(F.orbSignal({ ...base, ltp: 110.5 }, 0).type).toBe('Inside Range');
    expect(F.orbSignal({ ...base, ltp: 111.5 }, 0).type).toBe('Long Breakout');
    expect(F.orbSignal({ ...base, ltp: 99.5 }, 0).type).toBe('Inside Range');
    expect(F.orbSignal({ ...base, ltp: 98.5 }, 0).type).toBe('Short Breakout');
  });

  it('long breakout: entry at ORB high, stop at ORB low, 1.5R target', () => {
    expect(F.orbSignal({ ...base, ltp: 112 }, 0)).toMatchObject({ dir: 'long', entry: 110, stop: 100, target: 125, rr: '1.5R' });
  });

  it('short breakout mirrors the long', () => {
    expect(F.orbSignal({ ...base, ltp: 98 }, 0)).toMatchObject({ dir: 'short', entry: 100, stop: 110, target: 85 });
  });

  it('strength combines volume, score and day change, capped at 4', () => {
    expect(F.orbSignal({ ...base, ltp: 112 }, 0).strength).toBe(0);
    expect(F.orbSignal({ ...base, ltp: 112, volRatio: 1.5 }, 0).strength).toBe(1);
    expect(F.orbSignal({ ...base, ltp: 112, volRatio: 2.5, change: 1 }, 85).strength).toBe(4);
    expect(F.orbSignal({ ...base, ltp: 98, volRatio: 2.5, change: 1 }, 85).strength).toBe(3); // positive change does not help a short
    expect(F.orbSignal({ ...base, ltp: 98, volRatio: 2.5, change: -1 }, 85).strength).toBe(4);
  });

  it('inside range reports position within the range', () => {
    expect(F.orbSignal({ ...base, ltp: 105 }, 0)).toMatchObject({ dir: 'none', orbPct: '50', target: null, rr: 'Wait' });
  });
});

describe('isMarketOpen (IST 09:15-15:30, Mon-Fri)', () => {
  // Load with a fake Date so the vm context sees the mocked clock.
  function at(isoUtc) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(isoUtc));
    return loadIndexFunctions(['istNow', 'isMarketOpen'], { Date }).isMarketOpen();
  }
  it('is open on a weekday inside market hours', () => {
    expect(at('2026-12-28T03:45:00Z')).toBe(true);  // Mon 09:15 IST
    expect(at('2026-12-28T10:00:00Z')).toBe(true);  // Mon 15:30 IST
  });
  it('is closed before the open, after the close, and at weekends', () => {
    expect(at('2026-12-28T03:44:00Z')).toBe(false); // 09:14 IST
    expect(at('2026-12-28T10:01:00Z')).toBe(false); // 15:31 IST
    expect(at('2026-12-26T05:00:00Z')).toBe(false); // Saturday
    expect(at('2026-12-27T05:00:00Z')).toBe(false); // Sunday
  });
  it('uses the IST date, not the UTC date, for the weekday', () => {
    // Fri 22:00 UTC is already Sat 03:30 IST
    expect(at('2026-12-25T22:00:00Z')).toBe(false);
  });
});

describe('formatting helpers', () => {
  it('fmtPct signs and rounds', () => {
    expect(F.fmtPct(1.234)).toBe('+1.23%');
    expect(F.fmtPct(-0.5)).toBe('-0.50%');
    expect(F.fmtPct(0)).toBe('+0.00%');
  });
});

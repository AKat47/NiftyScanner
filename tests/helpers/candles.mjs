// Synthetic daily candles in the app's format: [ts, open, high, low, close, volume].
// `step(i)` returns the fractional close-to-close change for bar i.
export function series(n, step, { start = 100, vol = () => 1000 } = {}) {
  const out = [];
  let c = start;
  const d0 = Date.UTC(2024, 0, 1);
  for (let i = 0; i < n; i++) {
    const o = c;
    c = c * (1 + step(i));
    out.push([new Date(d0 + i * 86400000).toISOString(), o, Math.max(o, c) * 1.005, Math.min(o, c) * 0.995, c, vol(i, n)]);
  }
  return out;
}

// Up 0.8% three days, down 1% the fourth: a healthy trend with RSI in the 60s.
export const healthyUptrend = (n = 260, opts) =>
  series(n, (i) => (i % 4 === 3 ? -0.01 : 0.008), { vol: (i, len) => (i === len - 1 ? 2500 : 1000), ...opts });
export const steadyDowntrend = (n = 260, opts) => series(n, (i) => (i % 4 === 3 ? 0.005 : -0.006), opts);

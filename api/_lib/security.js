// api/_lib/security.js — shared request validation for the Vercel handlers.
// Files under api/_lib are not deployed as functions (leading underscore).

const crypto = require('crypto');

// Constant-time string comparison that tolerates different lengths.
function safeEqual(given, want) {
  const a = Buffer.from(String(given == null ? '' : given));
  const b = Buffer.from(String(want == null ? '' : want));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Returns an error string if the request lacks the right X-App-Key, else null.
// Fails closed: if APP_SECRET isn't set, nobody gets in.
function checkAppKey(req) {
  const secret = process.env.APP_SECRET;
  if (!secret) return 'APP_SECRET env var not set on the server';
  if (!safeEqual(req.headers['x-app-key'] || '', secret)) return 'Invalid or missing app key';
  return null;
}

// NSE tickers (TCS, M&M, BAJAJ-AUTO, MCDOWELL-N), index aliases (NIFTY50),
// Yahoo index tickers (^NSEI) and already-qualified tickers (INFY.NS).
const SYMBOL_RE = /^\^?[A-Z0-9][A-Z0-9&._-]{0,29}$/i;
const MAX_SYMBOLS = 500;

function isValidSymbol(s) {
  return typeof s === 'string' && SYMBOL_RE.test(s);
}

// Parses a comma-separated symbols query param. Returns { symbols } or { error }.
function parseSymbols(param, max = MAX_SYMBOLS) {
  if (Array.isArray(param)) param = param.join(',');
  if (!param || typeof param !== 'string') return { error: 'symbols required' };
  const symbols = [...new Set(param.split(',').map(s => s.trim()).filter(Boolean))];
  if (!symbols.length) return { error: 'symbols required' };
  if (symbols.length > max) return { error: `too many symbols (max ${max})` };
  const bad = symbols.find(s => !isValidSymbol(s));
  if (bad) return { error: 'invalid symbol: ' + bad.slice(0, 40) };
  return { symbols };
}

module.exports = { safeEqual, checkAppKey, isValidSymbol, parseSymbols, MAX_SYMBOLS };

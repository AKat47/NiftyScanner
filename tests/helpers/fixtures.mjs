// Builders for upstream payloads (Yahoo chart API etc.). Shapes mirror what
// the production parsers read; values are synthetic.
export function yahooChart({ timestamp = [], open = [], high = [], low = [], close = [], volume = [], meta = {} } = {}) {
  return { chart: { result: [{ meta, timestamp, indicators: { quote: [{ open, high, low, close, volume }] } }], error: null } };
}

export const yahooEmpty = { chart: { result: null, error: { code: 'Not Found', description: 'No data found' } } };

// RFC 6238 SHA-1 test secret ("12345678901234567890") and vectors truncated to 6 digits.
export const RFC_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
export const RFC_TOTP_VECTORS = [
  { t: 59, code: '287082' },
  { t: 1111111109, code: '081804' },
  { t: 1234567890, code: '005924' },
];

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

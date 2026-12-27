// Fake Angel One SmartAPI endpoints (login, scrip search, historical candles).
export const ANGEL_ENV = {
  ANGEL_API_KEY: 'test-angel-key', ANGEL_CLIENT_ID: 'T123', ANGEL_PASSWORD: '1234', ANGEL_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
};
export const ANGEL_CANDLES = [
  ['2025-01-01T00:00:00+05:30', 100, 105, 99, 104, 12345],
  ['2025-01-02T00:00:00+05:30', 104, 106, 101, 102, 23456],
];

export function angelHandler(overrides = {}) {
  return (call) => {
    if (overrides[call.path]) return overrides[call.path](call);
    if (call.hostname !== 'apiconnect.angelone.in') throw new Error('unexpected host ' + call.hostname);
    if (call.path.endsWith('/loginByPassword')) return { body: { data: { jwtToken: 'jwt-1' } } };
    if (call.path.endsWith('/searchScrip')) {
      const { searchscrip } = JSON.parse(call.body);
      return { body: { data: [{ tradingsymbol: searchscrip + '-BE', symboltoken: '999' }, { tradingsymbol: searchscrip, symboltoken: '11536' }] } };
    }
    if (call.path.endsWith('/getCandleData')) return { body: { data: ANGEL_CANDLES } };
    throw new Error('unexpected path ' + call.path);
  };
}

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { loadApi, call, env } from '../helpers/vercel.mjs';
import { mockHttps } from '../helpers/https.mjs';
import { fakeMongo } from '../helpers/mongo.mjs';

const KEY = 'test-app-secret';
const TWILIO = { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'test-token', TWILIO_FROM: 'whatsapp:+10000000000', TWILIO_TO: 'whatsapp:+10000000001' };

describe('api/notify (Twilio WhatsApp)', () => {
  let handler;
  beforeEach(() => {
    env({ APP_SECRET: KEY, ...TWILIO });
    handler = loadApi('notify');
  });
  const post = (extra = {}) => call(handler, { method: 'POST', headers: { 'x-app-key': KEY }, body: { message: 'hi' }, ...extra });

  it('only accepts POST', async () => {
    expect((await call(handler, { method: 'GET' })).statusCode).toBe(405);
  });

  it('fails closed when APP_SECRET is not configured', async () => {
    env({ APP_SECRET: undefined });
    const res = await post();
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe('APP_SECRET env var not set on the server');
  });

  it.each([[undefined], ['wrong'], ['test-app-secreX']])('rejects a bad app key (%s)', async (k) => {
    const res = await post({ headers: k ? { 'x-app-key': k } : {} });
    expect(res.statusCode).toBe(401);
  });

  it('reports missing Twilio configuration', async () => {
    env({ TWILIO_TO: undefined });
    expect((await post()).body).toEqual({ ok: false, error: 'Twilio env vars not configured' });
  });

  it('validates the body', async () => {
    expect((await post({ body: '{not json' })).statusCode).toBe(400);
    expect((await post({ body: { message: 42 } })).body.error).toBe('Missing message field');
    expect((await post({ body: '{}' })).statusCode).toBe(400);
  });

  it('rejects messages longer than Twilio allows without calling Twilio', async () => {
    const calls = mockHttps(() => ({ status: 201, body: { sid: 'SM1' } }));
    const res = await post({ body: { message: 'x'.repeat(1601) } });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('returns 400 when the request has no body', async () => {
    const res = await post({ body: undefined });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe('Missing message field');
  });

  it('sends the message through the Twilio Messages API', async () => {
    const calls = mockHttps(() => ({ status: 201, body: { sid: 'SM123' } }));
    const res = await post({ body: JSON.stringify({ message: 'Breakout: TCS' }) });
    expect(res.body).toEqual({ ok: true, sid: 'SM123' });
    expect(calls[0]).toMatchObject({ hostname: 'api.twilio.com', path: '/2010-04-01/Accounts/ACtest/Messages.json', method: 'POST' });
    expect(calls[0].headers.Authorization).toBe('Basic ' + Buffer.from('ACtest:test-token').toString('base64'));
    expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toEqual({ From: TWILIO.TWILIO_FROM, To: TWILIO.TWILIO_TO, Body: 'Breakout: TCS' });
  });

  it('surfaces Twilio API errors and socket errors', async () => {
    mockHttps(() => ({ status: 400, body: { message: 'Invalid To number' } }));
    expect((await post()).body).toEqual({ ok: false, error: 'Invalid To number' });
    mockHttps(() => { throw new Error('ENOTFOUND'); });
    expect((await post()).body).toEqual({ ok: false, error: 'ENOTFOUND' });
  });
});

describe('api/portfolio', () => {
  let handler;
  beforeEach(() => {
    fakeMongo.reset();
    env({ APP_SECRET: KEY, MONGODB_URI: 'mongodb://fake' });
    handler = loadApi('portfolio');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  const auth = { 'x-app-key': KEY };

  it('allows CORS preflight without a key', async () => {
    const res = await call(handler, { method: 'OPTIONS' });
    expect(res.ended).toBe(true);
    expect(res.headers['access-control-allow-headers']).toContain('X-App-Key');
  });

  it('requires the app key', async () => {
    expect((await call(handler, {})).statusCode).toBe(401);
  });

  it('returns null before anything is saved', async () => {
    expect((await call(handler, { headers: auth })).body).toEqual({ ok: true, portfolio: null });
  });

  it('saves only the known fields and returns them on GET', async () => {
    const portfolio = { positions: [{ id: 1, sym: 'TCS' }], trades: [], cash: 100, capital: 500000, autoTrade: true, scannerAuto: false };
    const save = await call(handler, { method: 'POST', headers: auth, body: JSON.stringify({ ...portfolio, extra: 'ignored' }) });
    expect(save.body).toEqual({ ok: true });
    const res = await call(handler, { headers: auth });
    expect(res.body).toEqual({ ok: true, portfolio });
  });

  it.each([
    ['a non-object body', '[1,2]'],
    ['invalid JSON', '{nope'],
    ['positions that are not an array', { positions: 'x' }],
    ['trades with non-object entries', { trades: [1] }],
    ['a non-numeric cash value', { cash: '100' }],
    ['a non-boolean autoTrade flag', { autoTrade: 'yes' }],
  ])('rejects %s and leaves the saved portfolio untouched', async (_, body) => {
    const res = await call(handler, { method: 'POST', headers: auth, body });
    expect(res.statusCode).toBe(400);
    expect(fakeMongo.collection('paper_portfolio').docs.get('default')).toBeUndefined();
  });

  it('accepts a null cash value (NaN serialised by the browser)', async () => {
    const res = await call(handler, { method: 'POST', headers: auth, body: JSON.stringify({ positions: [], trades: [], cash: null }) });
    expect(res.body).toEqual({ ok: true });
  });

  it('rejects other methods', async () => {
    expect((await call(handler, { method: 'DELETE', headers: auth })).statusCode).toBe(405);
  });

  it('reports database errors without throwing', async () => {
    fakeMongo.failConnect = true;
    const res = await call(handler, { headers: auth });
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/ECONNREFUSED/);
  });
});

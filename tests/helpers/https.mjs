// Fake for node:https.request used by the Vercel api/*.js handlers and the
// Angel One helpers. `handler(call)` receives { hostname, path, method,
// headers, body } and returns { status, body } (body object or raw string),
// or throws to simulate a socket error.
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

export function mockHttps(handler) {
  const calls = [];
  vi.spyOn(https, 'request').mockImplementation((opts, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (chunk) => { body += chunk; return true; };
    req.end = () => {
      const call = { ...opts, body };
      calls.push(call);
      setImmediate(async () => {
        let r;
        try { r = await handler(call); }
        catch (e) { req.emit('error', e); return; }
        const res = new EventEmitter();
        res.statusCode = r?.status ?? 200;
        cb(res);
        const payload = typeof r?.body === 'string' ? r.body : JSON.stringify(r?.body ?? {});
        res.emit('data', payload);
        res.emit('end');
      });
    };
    return req;
  });
  return calls;
}

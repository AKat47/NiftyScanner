// Helpers for loading and invoking the CommonJS Vercel handlers in api/.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeMongoClient } from './mongo.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Fresh-load api/<name>.js (module-level caches reset) with `mongodb`
// replaced by the in-memory fake.
export function loadApi(name) {
  const mongoPath = require.resolve('mongodb', { paths: [path.join(root, 'api')] });
  require.cache[mongoPath] = {
    id: mongoPath, filename: mongoPath, loaded: true,
    exports: { MongoClient: FakeMongoClient },
  };
  const file = path.join(root, 'api', name + '.js');
  delete require.cache[file];
  return require(file);
}

export function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { this.ended = true; return this; },
  };
}

export async function call(handler, req) {
  const res = mockRes();
  await handler({ method: 'GET', headers: {}, query: {}, ...req }, res);
  return res;
}

// Stub a set of env vars for one test; keys given as undefined are removed so
// the developer's own shell environment can never leak into a test.
import { vi } from 'vitest';
export function env(vars) {
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
}

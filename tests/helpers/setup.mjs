// Global safety net: no test may reach the network. Individual tests replace
// these stubs with explicit fakes (see https.mjs / mockFetch in tests).
import { beforeEach, afterEach, vi } from 'vitest';
import https from 'node:https';
import http from 'node:http';

function blocked(what) {
  return () => { throw new Error(`Network access blocked in tests (${what})`); };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url) => { throw new Error('Network access blocked in tests (fetch ' + url + ')'); }));
  vi.spyOn(https, 'request').mockImplementation(blocked('https.request'));
  vi.spyOn(http, 'request').mockImplementation(blocked('http.request'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

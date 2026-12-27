// Netlify Functions v2 expose env vars through a global `Netlify.env`.
export function setNetlifyEnv(env = {}) {
  globalThis.Netlify = { env: { get: (k) => env[k] } };
}
export function req(url, init) {
  return new Request(new URL(url, 'https://niftyscanner.test'), init);
}

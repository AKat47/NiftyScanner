// api/proxy.js — Kite Connect API reverse proxy
//
// All requests to /api/kite/:path* are rewritten here by vercel.json.
// This proxy strips the /api/kite prefix, forwards the request to
// https://api.kite.trade with the Kite auth headers, and returns the response.
//
// The client must supply one of:
//   - Header:      X-Access-Token: "apiKey:accessToken"
//   - Query param: kiteToken=apiKey:accessToken
//
// Example: GET /api/kite/quote?i=NSE:RELIANCE
//   → GET https://api.kite.trade/quote?i=NSE:RELIANCE
//
// Read-only: only GET is forwarded (the front end only reads instruments and
// candles). Order-placing methods are refused so a leaked page script cannot
// use a stored Kite token to trade through this proxy.

const https = require('https');

const KITE_HOST = 'api.kite.trade';

// Builds the upstream URL from the incoming one, or returns null if the path
// would leave api.kite.trade. The kiteToken query param is never forwarded.
function upstreamUrl(rawUrl) {
  const stripped = String(rawUrl || '/').replace(/^\/api\/kite/, '') || '/';
  if (!stripped.startsWith('/') && !stripped.startsWith('?')) return null;
  let u;
  try { u = new URL('https://' + KITE_HOST + (stripped.startsWith('?') ? '/' + stripped : stripped)); }
  catch { return null; }
  if (u.hostname !== KITE_HOST || u.username || u.password || u.port) return null;
  if (u.searchParams.has('kiteToken')) u.searchParams.delete('kiteToken');
  return u;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if ((req.method || 'GET') !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed: this proxy is read-only' });
  }

  // Resolve the upstream Kite URL by stripping the /api/kite prefix
  const u = upstreamUrl(req.url);
  if (!u) return res.status(400).json({ error: 'Invalid Kite path' });

  // Resolve access token: header first, then query param
  const headerToken = req.headers['x-access-token'];
  const queryToken  = req.query && req.query.kiteToken;
  const token       = headerToken || queryToken;

  if (!token) {
    return res.status(401).json({ error: 'Missing Kite token. Provide X-Access-Token header or kiteToken query param.' });
  }

  try {
    const data = await new Promise((resolve, reject) => {
      const options = {
        hostname: KITE_HOST,
        path:     u.pathname + u.search,
        method:   'GET',
        headers: {
          'X-Kite-Version': '3',
          'Authorization':  'token ' + token,
          'User-Agent':     'NiftyScanner/1.0',
          'Accept':         'application/json'
        }
      };

      const proxyReq = https.request(options, proxyRes => {
        let body = '';
        proxyRes.on('data', chunk => body += chunk);
        proxyRes.on('end', () => {
          try {
            resolve({ status: proxyRes.statusCode, body: JSON.parse(body) });
          } catch {
            resolve({ status: proxyRes.statusCode, body: body });
          }
        });
      });

      proxyReq.on('error', reject);
      proxyReq.end();
    });

    return res.status(data.status).json(data.body);
  } catch (e) {
    return res.status(502).json({ error: 'Kite proxy error: ' + e.message });
  }
};

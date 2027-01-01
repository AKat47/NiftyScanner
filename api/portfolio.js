// api/portfolio.js — Persist paper trading portfolio to MongoDB
// GET  /api/portfolio          → returns saved portfolio
// POST /api/portfolio          → saves portfolio (body: { positions, trades, cash, capital })
//
// Required env vars: MONGODB_URI, APP_SECRET
// Every request must send header  X-App-Key: <APP_SECRET>

const { MongoClient } = require('mongodb');
const { checkAppKey } = require('./_lib/security');

const MAX_ITEMS = 5000; // positions / trades kept per portfolio

// Returns an error string if the portfolio body has the wrong shape, else null.
function validatePortfolio(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Body must be a JSON object';
  for (const k of ['positions', 'trades']) {
    if (body[k] === undefined) continue;
    if (!Array.isArray(body[k])) return k + ' must be an array';
    if (body[k].length > MAX_ITEMS) return k + ' has too many entries (max ' + MAX_ITEMS + ')';
    if (body[k].some(x => !x || typeof x !== 'object' || Array.isArray(x))) return k + ' entries must be objects';
  }
  for (const k of ['cash', 'capital']) {
    if (body[k] != null && !Number.isFinite(body[k])) return k + ' must be a number';
  }
  for (const k of ['autoTrade', 'scannerAuto']) {
    if (body[k] !== undefined && typeof body[k] !== 'boolean') return k + ' must be a boolean';
  }
  return null;
}

let _mongoClient = null;
async function getDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI env var not set');
  if (!_mongoClient) {
    _mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await _mongoClient.connect();
  }
  return _mongoClient.db('niftyscanner');
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-App-Key');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const authError = checkAppKey(req);
  if (authError) return res.status(401).json({ ok: false, error: authError });

  try {
    const db  = await getDb();
    const col = db.collection('paper_portfolio');

    // ── GET: return current portfolio ──────────────────────────────────────
    if (req.method === 'GET') {
      const doc = await col.findOne({ _id: 'default' });
      if (!doc) {
        return res.status(200).json({ ok: true, portfolio: null }); // first time
      }
      return res.status(200).json({ ok: true, portfolio: doc.portfolio });
    }

    // ── POST: save portfolio ───────────────────────────────────────────────
    if (req.method === 'POST') {
      let body;
      try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      } catch {
        return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
      }
      const invalid = validatePortfolio(body);
      if (invalid) return res.status(400).json({ ok: false, error: invalid });
      const { positions, trades, cash, capital, autoTrade, scannerAuto } = body;

      await col.updateOne(
        { _id: 'default' },
        { $set: {
            portfolio: { positions, trades, cash, capital, autoTrade, scannerAuto },
            updatedAt: new Date()
        }},
        { upsert: true }
      );
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });

  } catch (e) {
    console.error('portfolio error:', e);
    return res.status(200).json({ ok: false, error: e.message });
  }
};

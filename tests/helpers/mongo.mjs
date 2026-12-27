// Minimal in-memory stand-in for the parts of the MongoDB driver the app uses.
// State lives on globalThis so it survives vi.resetModules().
const G = (globalThis.__fakeMongo ??= { dbs: {}, clients: [], failConnect: false });

function collection(dbName, name) {
  const db = (G.dbs[dbName] ??= {});
  const docs = (db[name] ??= new Map());
  return {
    docs,
    async findOne(q) { const d = docs.get(q._id); return d ? structuredClone(d) : null; },
    find(q) {
      const ids = q?._id?.$in ?? [...docs.keys()];
      return { toArray: async () => ids.filter((id) => docs.has(id)).map((id) => structuredClone(docs.get(id))) };
    },
    async updateOne(q, update, opts = {}) {
      const existing = docs.get(q._id);
      if (!existing && !opts.upsert) return { matchedCount: 0 };
      docs.set(q._id, { ...(existing ?? { _id: q._id }), ...structuredClone(update.$set) });
      return { matchedCount: existing ? 1 : 0, upsertedCount: existing ? 0 : 1 };
    },
  };
}

export class FakeMongoClient {
  constructor(uri, opts) { this.uri = uri; this.opts = opts; G.clients.push(this); }
  async connect() { if (G.failConnect) throw new Error('connect ECONNREFUSED (fake)'); return this; }
  db(name) { return { collection: (c) => collection(name, c) }; }
}

export const fakeMongo = {
  reset() { G.dbs = {}; G.clients = []; G.failConnect = false; },
  collection: (name, db = 'niftyscanner') => collection(db, name),
  get clients() { return G.clients; },
  set failConnect(v) { G.failConnect = v; },
};

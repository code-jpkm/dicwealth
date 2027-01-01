// Data layer. MongoDB when MONGODB_URI is set, otherwise a JSON file store in .data/ with the same API.
// All ids are strings so both stores behave the same.
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { Query } from 'mingo';
import { uid, now } from '../shared/util.js';

let mongo = null; let mdb = null; let mode = 'file';
const DATA_DIR = path.resolve(process.env.DATA_DIR || '.data');
const mem = new Map(); const dirty = new Set(); let flushTimer = null;

export async function initDb({ preload = false } = {}) {
  const uri = process.env.MONGODB_URI;
  if (uri) {
    if (uri.startsWith('memory://')) mongo = new (await import('./memory-mongo.js')).MemoryMongoClient(uri); // the tests' stand-in for the driver
    else mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 20000, connectTimeoutMS: 45000, ignoreUndefined: true, retryReads: true, retryWrites: true });
    await mongo.connect();
    mdb = mongo.db(process.env.MONGODB_DB || undefined);
    mode = 'mongo';
    await ensureIndexes();
    if (memo()) { await pollRevs(true); pollTimer = setInterval(pollRevs, 5000); pollTimer.unref?.(); if (preload) preloadAll().catch((e) => console.warn(`Loading data into memory: ${e.message}`)); }
  } else {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    mode = 'file';
  }
  if (process.env.SEAL_ON_START !== 'off') await sealExisting();
  return mode;
}
export const dbMode = () => mode;
export async function closeDb() { flushNow(); if (mode === 'mongo') { if (pollTimer) clearInterval(pollTimer); pollTimer = null; if (retryTimer) clearInterval(retryTimer); retryTimer = null; await Promise.allSettled([...locks.values()]); if (revTimer) { clearTimeout(revTimer); revTimer = null; } await pushRevs(); } if (mongo) await mongo.close(); }
export const memoryStatus = () => ({ on: memo(), collections: [...mem.keys()].length, records: [...mem.values()].reduce((n, r) => n + r.length, 0), direct: [...failed.keys()] });

const INDEXES = {
  folios: [['folio'], ['clientId']], push_subs: [['code'], ['clientId'], ['endpoint']], ext_tokens: [['hash']], tx_rejects: [['key'], ['clientId']], folio_balances: [['folio'], ['clientId']], load_journal: [['loadId']],
  users: [['email', { unique: true }]], passkeys: [['credId', { unique: true }], ['ownerId']],
  clients: [['pan_h'], ['mobile'], ['advisorId'], ['acquirerId'], ['householdId'], ['name'], ['tier'], ['owners'], ['key'], ['aumTotal'], ['codes'], ['refCode'], ['email'], ['nextContact']],
  accounts: [['code'], ['clientId'], ['book'], ['advisorId'], ['pan_h']],
  employees: [['code'], ['email']],
  brokerage_lines: [['period'], ['clientCode'], ['book']],
  notes: [['clientId'], ['at']], tasks: [['ownerId'], ['status'], ['due'], ['clientId']], tickets: [['status'], ['ownerId'], ['clientId']],
  messages: [['clientId'], ['at'], ['status']], audit: [['at'], ['userId']],
  campaign_members: [['campaignId'], ['clientCode']], attendance: [['employeeCode'], ['date']], locations: [['employeeCode'], ['at']],
  sales: [['advisorId'], ['status'], ['clientId']], leads: [['status'], ['ownerId']], holdings: [['clientId'], ['via']], transactions: [['clientId'], ['date'], ['key'], ['folio'], ['rta']],
  sips: [['clientId'], ['status']], alerts: [['status'], ['ownerId'], ['clientId']], settings: [['key', { unique: true }]], shares: [['token']], devices: [['key'], ['userId']],
  calls: [['clientId'], ['at']], opportunities: [['clientId'], ['ownerId']], goals: [['clientId']], documents: [['clientId']], orders: [['clientId'], ['status']], nba: [['clientId'], ['ownerId']], consents: [['clientId']], meetings: [['clientId'], ['ownerId']], other_assets: [['clientId']], referrals: [['referrerClientId']], households: [['advisorId']], dq_issues: [['status']], match_queue: [['status']], reveals: [['at']], visits: [['employeeCode'], ['at']], leaves: [['employeeCode'], ['status']], payouts: [['employeeCode'], ['cycleId']], incentive_lines: [['cycleId'], ['employeeCode']], profitability: [['period'], ['clientCode'], ['clientId']], files: [['ownerId']], file_chunks: [['fileId']], feed: [['to'], ['at']], 
};
async function ensureIndexes() {
  for (const [c, list] of Object.entries(INDEXES)) for (const [f, o] of list) { try { await mdb.collection(c).createIndex({ [f]: 1 }, o || {}); } catch { /* index exists with other options */ } }
}

function load(name) {
  if (mode === 'mongo') return mem.get(name) || [];
  if (!mem.has(name)) {
    const f = path.join(DATA_DIR, `${name}.json`);
    let rows = [];
    if (fs.existsSync(f)) { try { rows = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { rows = []; } }
    mem.set(name, rows);
  }
  return mem.get(name);
}
function touch(name) { dirty.add(name); if (!flushTimer) flushTimer = setTimeout(flushNow, 400); }
export function flushNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (mode !== 'file') return;
  for (const name of dirty) {
    const f = path.join(DATA_DIR, `${name}.json`);
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(mem.get(name)));
    fs.renameSync(`${f}.tmp`, f);
  }
  dirty.clear();
}
const sortSpec = (s) => {
  if (!s) return null;
  if (typeof s === 'object') return s;
  const o = {};
  for (const part of String(s).split(',')) { const p = part.trim(); if (p) o[p.replace(/^-/, '')] = p.startsWith('-') ? -1 : 1; }
  return o;
};
const getPath = (o, k) => (k.includes('.') ? k.split('.').reduce((a, p) => (a == null ? a : a[p]), o) : o[k]);
function cmp(a, b) {
  if (a == null && b == null) return 0; if (a == null) return -1; if (b == null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
function fileFind(name, filter = {}, opts = {}) {
  let rows = load(name);
  if (filter && Object.keys(filter).length) { const q = new Query(filter); rows = rows.filter((r) => q.test(r)); } else rows = rows.slice();
  const s = sortSpec(opts.sort);
  if (s) { const keys = Object.entries(s); rows.sort((x, y) => { for (const [k, d] of keys) { const c = cmp(getPath(x, k), getPath(y, k)); if (c) return c * d; } return 0; }); }
  if (opts.skip) rows = rows.slice(opts.skip);
  if (opts.limit) rows = rows.slice(0, opts.limit);
  return opts.fields ? pick(rows, opts.fields) : rows.map((r) => ({ ...r }));
}
// MongoDB does not reliably store field names that begin with $ or contain a dot, and saved filters (segments, data checks)
// have them. In MongoDB they are written with look-alike characters and restored on the way out; nothing else changes.
const needEnc = (k) => k.charCodeAt(0) === 36 || k.includes('.');
const needDec = (k) => k.charCodeAt(0) === 0xff04 || k.includes('\uff0e');
const encKey = (k) => (k.charCodeAt(0) === 36 ? `\uff04${k.slice(1)}` : k).replaceAll('.', '\uff0e');
const decKey = (k) => (k.charCodeAt(0) === 0xff04 ? `$${k.slice(1)}` : k).replaceAll('\uff0e', '.');
function rekey(v, need, map) { // copy-on-write: an object with nothing to rename comes back as it is
  if (v === null || typeof v !== 'object' || v instanceof Date) return v;
  if (Array.isArray(v)) { let out = v; for (let i = 0; i < v.length; i++) { const x = v[i]; if (x !== null && typeof x === 'object') { const y = rekey(x, need, map); if (y !== x) { if (out === v) out = v.slice(); out[i] = y; } } } return out; }
  let out = v;
  for (const k of Object.keys(v)) { const x = v[k]; const y = x !== null && typeof x === 'object' ? rekey(x, need, map) : x; const ren = need(k); if (ren || y !== x) { if (out === v) out = { ...v }; if (ren) { delete out[k]; out[map(k)] = y; } else out[k] = y; } }
  return out;
}
const enc = (d) => rekey(d, needEnc, encKey); const dec = (d) => (d == null ? d : rekey(d, needDec, decKey));
const encSet = (patch) => { const o = {}; for (const [k, v] of Object.entries(patch)) o[k] = enc(v); return o; }; // top-level keys of a patch are field names and stay as they are
const pick = (rows, fields) => { const keys = fields && Object.keys(fields).filter((k) => fields[k]); return keys?.length ? rows.map((r) => { const o = { _id: r._id }; for (const k of keys) if (k in r) o[k] = r[k]; return o; }) : rows; };
const stamp = (d, isNew) => { const t = now(); if (isNew) { if (!d._id) d._id = uid(); if (!d.createdAt) d.createdAt = t; } d.updatedAt = t; return d; };

// ---- MongoDB with the data kept in memory (the default when MONGODB_URI is set).
// A screen reads several collections. Across the internet each read is a round trip, and a database in another region
// turns a 20 ms screen into seconds. So the server reads each collection once, answers every read from memory (the same
// code as the file store), and writes to MongoDB first and then to memory, one write at a time per collection, so memory
// never holds anything the database does not. Logs that only grow and file bytes stay in MongoDB alone. When another
// process writes to the same database (a seed, a second server), a small revision note tells this one within a few
// seconds, and it reads those collections again. MONGODB_CACHE=off asks MongoDB for every read, as before.
const PASS = new Set(['audit', 'load_journal', 'locations', 'file_chunks', 'ai_log', 'vault_log', 'trash', 'sent_tags']);
const memo = () => mode === 'mongo' && process.env.MONGODB_CACHE !== 'off';
const warming = new Map(); const locks = new Map(); const vers = new Map(); const idx = new Map();
const INSTANCE = crypto.randomUUID(); const seenRev = new Map(); const myRevs = new Set(); let revTimer = null; let pollTimer = null;
const bumpVer = (name) => vers.set(name, (vers.get(name) || 0) + 1);
function idIndex(name) { const rows = mem.get(name) || []; const v = vers.get(name) || 0; let e = idx.get(name); if (!e || e.v !== v || e.rows !== rows) { e = { v, rows, map: new Map(rows.map((r) => [r._id, r])) }; idx.set(name, e); } return e.map; }
const netError = (e) => /Network|PoolCleared|ServerSelection|timed out|timeout|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|socket|interrupted/i.test(`${e?.name || ''} ${e?.message || ''}`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms)); // kept referenced: a script waiting on a retry must not end early
// The driver builds records in a way the JavaScript engine keeps as hash tables: a client takes 3 KB, and all the data together did
// not leave enough room on a 512 MB server. The same record as a plain copy takes a third of that, and a word that comes back in many
// records (a code, a date, a status) is kept once.
function packer() {
  const words = new Map(); const word = (s) => { if (s.length > 24) return s; const w = words.get(s); if (w !== undefined) return w; words.set(s, s); return s; };
  return function pack(v) {
    if (typeof v === 'string') return word(v); if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(pack);
    if (Object.getPrototypeOf(v) !== Object.prototype) return v; // a date or binary data stays what it is
    const o = { ...v }; for (const k of Object.keys(o)) { const x = o[k]; const y = pack(x); if (y !== x) o[k] = y; } return o;
  };
}
async function fetchAll(name) {
  let wait = Number(process.env.MONGO_RETRY_MS || 1500);
  for (let i = 0; ; i++) {
    try { const pack = packer(); const rows = []; for await (const d of mdb.collection(name).find({}, { batchSize: 1000 })) rows.push(pack(dec(d))); return rows; }
    catch (e) { if (i >= 4 || !netError(e)) throw e; await pause(wait); wait = Math.min(20000, Math.round(wait * 2.2)); }
  }
}
// A collection that still cannot be read is served straight from MongoDB (as before version 5) and tried again every
// minute in the background, so a bad connection makes the app slower, never broken.
const failed = new Map(); let retryTimer = null;
function giveUp(name, e) {
  if (failed.has(name)) return; failed.set(name, Date.now());
  console.warn(`Could not read ${name} into memory (${e?.message || e}). It is read from MongoDB directly for now; trying again in a minute.`);
  if (!retryTimer) { retryTimer = setInterval(async () => { for (const n of [...failed.keys()]) { try { await warm(n); failed.delete(n); console.log(`${n} is now read from memory.`); } catch { /* next minute */ } } if (!failed.size) { clearInterval(retryTimer); retryTimer = null; } }, 60000); retryTimer.unref?.(); }
}
function warm(name) {
  if (mem.has(name)) return null;
  let p = warming.get(name);
  if (!p) { p = fetchAll(name).then((rows) => { if (!mem.has(name)) { mem.set(name, rows); bumpVer(name); } }).finally(() => warming.delete(name)); warming.set(name, p); }
  return p;
}
async function ready(name) { const w = warm(name); if (w) await w; return mem.get(name); }
function locked(name, fn) { const prev = locks.get(name) || Promise.resolve(); const run = prev.then(fn, fn); locks.set(name, run.then(() => {}, () => {})); return run; }
const setIn = (r, p) => { for (const [k, v] of Object.entries(p)) if (v !== undefined) r[k] = v; }; // the driver leaves undefined values out
function noteWrite(name) { myRevs.add(name); if (!revTimer) { revTimer = setTimeout(pushRevs, 250); revTimer.unref?.(); } }
async function pushRevs() {
  revTimer = null; if (!myRevs.size || !mdb) return;
  const names = [...myRevs]; myRevs.clear(); const m = mdb.collection('_meta');
  for (const n of names) { const t = uid(); seenRev.set(n, t); try { const r = await m.updateOne({ _id: `rev:${n}` }, { $set: { by: INSTANCE, t } }); if (!r.matchedCount) await m.insertOne({ _id: `rev:${n}`, by: INSTANCE, t }); } catch { /* noted again with the next write */ } }
}
async function pollRevs(first = false) {
  try {
    for (const d of await mdb.collection('_meta').find({}).toArray()) {
      if (!String(d._id).startsWith('rev:')) continue; const n = d._id.slice(4);
      if (seenRev.get(n) === d.t) continue; seenRev.set(n, d.t);
      if (!first && d.by !== INSTANCE && mem.has(n)) await locked(n, async () => { mem.set(n, await fetchAll(n)); bumpVer(n); });
    }
  } catch { /* next round */ }
}
async function preloadAll() {
  const t0 = Date.now(); const names = (await mdb.listCollections().toArray()).map((c) => c.name).filter((n) => !PASS.has(n) && !n.startsWith('_') && !n.startsWith('system.'));
  const queue = [...names]; let records = 0;
  await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) { const n = queue.shift(); try { await warm(n); records += mem.get(n)?.length || 0; } catch (e) { giveUp(n, e); } } }));
  console.log(`Data in memory: ${names.length - failed.size} of ${names.length} collections, ${records.toLocaleString('en-IN')} records, read from MongoDB in ${((Date.now() - t0) / 1000).toFixed(1)} s. Screens now read from memory.`);
}
function memoCol(name) {
  const c = mdb.collection(name); const db = directCol(name);
  const rowsOr = async () => { if (failed.has(name)) return null; try { return await ready(name); } catch (e) { giveUp(name, e); return null; } };
  const write = (fn, direct) => locked(name, async () => {
    const rows = await rowsOr(); if (!rows) return direct();
    try { const out = await fn(rows); noteWrite(name); return out; } catch (e) { try { mem.set(name, await fetchAll(name)); bumpVer(name); } catch { mem.delete(name); } throw e; }
  });
  const countIn = (rows, f) => { if (!f || !Object.keys(f).length) return rows.length; const q = new Query(f); let n = 0; for (const r of rows) if (q.test(r)) n++; return n; };
  return {
    name,
    find: async (f = {}, o = {}) => ((await rowsOr()) ? fileFind(name, f, o) : db.find(f, o)),
    findOne: async (f = {}, o = {}) => { if (!(await rowsOr())) return db.findOne(f, o); const r = fileFind(name, f, { ...o, limit: 1 })[0]; return r ? structuredClone(r) : null; },
    get: async (id) => { if (!(await rowsOr())) return db.get(id); const r = idIndex(name).get(id); return r ? structuredClone(r) : null; },
    count: async (f = {}) => { const rows = await rowsOr(); return rows ? countIn(rows, f) : db.count(f); },
    distinct: async (k, f = {}) => { if (!(await rowsOr())) return db.distinct(k, f); return [...new Set(fileFind(name, f).map((r) => getPath(r, k)).flat().filter((v) => v != null && v !== ''))]; },
    insert: (d) => write(async (rows) => { const x = stamp({ ...d }, true); await c.insertOne(enc(x)); rows.push(x); bumpVer(name); return { ...x }; }, () => db.insert(d)),
    insertMany: (ds) => write(async (rows) => { if (!ds.length) return 0; const xs = ds.map((d) => stamp({ ...d }, true)); for (let i = 0; i < xs.length; i += 2000) await c.insertMany(xs.slice(i, i + 2000).map(enc), { ordered: false }); for (const x of xs) rows.push(x); bumpVer(name); return xs.length; }, () => db.insertMany(ds)),
    update: (id, patch) => write(async () => { const r = idIndex(name).get(id); if (!r) return null; const p = { ...patch, updatedAt: now() }; delete p._id; await c.updateOne({ _id: id }, { $set: encSet(p) }); setIn(r, p); return { ...r }; }, () => db.update(id, patch)),
    updateMany: (f, patch) => write(async (rows) => { const q = new Query(f || {}); const hit = rows.filter((r) => q.test(r)); if (!hit.length) return 0; const p = { ...patch, updatedAt: now() }; delete p._id; const list = hit.map((r) => r._id); for (let i = 0; i < list.length; i += 5000) await c.updateMany({ _id: { $in: list.slice(i, i + 5000) } }, { $set: encSet(p) }); for (const r of hit) setIn(r, p); return hit.length; }, () => db.updateMany(f, patch)),
    upsert: (f, d) => write(async (rows) => { const q = new Query(f); const r = rows.find((x) => q.test(x)); if (r) { const p = { ...d, updatedAt: now() }; delete p._id; await c.updateOne({ _id: r._id }, { $set: encSet(p) }); setIn(r, p); return { ...r }; } const x = stamp({ ...f, ...d }, true); await c.insertOne(enc(x)); rows.push(x); bumpVer(name); return { ...x }; }, () => db.upsert(f, d)),
    unset: (id, keys) => write(async () => { const r = idIndex(name).get(id); if (!r || !keys?.length) return; await c.updateOne({ _id: id }, { $unset: Object.fromEntries(keys.map((k) => [k, ''])) }); for (const k of keys) delete r[k]; }, () => db.unset(id, keys)),
    remove: (id) => write(async (rows) => { const r = idIndex(name).get(id); if (!r) return 0; await c.deleteOne({ _id: id }); const i = rows.indexOf(r); if (i >= 0) rows.splice(i, 1); bumpVer(name); return 1; }, () => db.remove(id)),
    removeMany: (f = {}) => write(async (rows) => { const all = !f || !Object.keys(f).length; const q = all ? null : new Query(f); const gone = all ? rows.slice() : rows.filter((r) => q.test(r)); if (!gone.length) return 0; if (all) await c.deleteMany({}); else { const list = gone.map((r) => r._id); for (let i = 0; i < list.length; i += 5000) await c.deleteMany({ _id: { $in: list.slice(i, i + 5000) } }); } const g = new Set(gone); mem.set(name, rows.filter((r) => !g.has(r))); bumpVer(name); return gone.length; }, () => db.removeMany(f)),
    bulkSet: (pairs) => write(async () => { const t = now(); for (let i = 0; i < pairs.length; i += 1000) await c.bulkWrite(pairs.slice(i, i + 1000).map(([id, set]) => ({ updateOne: { filter: { _id: id }, update: { $set: encSet({ ...set, updatedAt: t }) } } })), { ordered: false }); const ix = idIndex(name); for (const [id, set] of pairs) { const r = ix.get(id); if (r) setIn(r, { ...set, updatedAt: t }); } return pairs.length; }, () => db.bulkSet(pairs)),
  };
}
function directCol(name) {
    const c = mdb.collection(name);
    return {
      name,
      find: async (f = {}, o = {}) => { let q = c.find(f); const s = sortSpec(o.sort); if (s) q = q.sort(s); if (o.skip) q = q.skip(o.skip); if (o.limit) q = q.limit(o.limit); if (o.fields) q = q.project(o.fields); return (await q.toArray()).map(dec); },
      findOne: async (f = {}, o = {}) => dec(await c.findOne(f, { sort: sortSpec(o.sort) || undefined })),
      get: async (id) => dec(await c.findOne({ _id: id })),
      count: (f = {}) => c.countDocuments(f),
      distinct: async (k, f = {}) => (await c.distinct(k, f)).filter((v) => v != null && v !== ''),
      insert: async (d) => { const x = stamp({ ...d }, true); await c.insertOne(enc(x)); return x; },
      insertMany: async (ds) => { if (!ds.length) return 0; const xs = ds.map((d) => enc(stamp({ ...d }, true))); for (let i = 0; i < xs.length; i += 2000) await c.insertMany(xs.slice(i, i + 2000), { ordered: false }); return xs.length; },
      update: async (id, patch) => { const p = { ...patch, updatedAt: now() }; delete p._id; await c.updateOne({ _id: id }, { $set: encSet(p) }); return dec(await c.findOne({ _id: id })); },
      updateMany: async (f, patch) => (await c.updateMany(f, { $set: encSet({ ...patch, updatedAt: now() }) })).modifiedCount,
      upsert: async (f, d) => { const ex = dec(await c.findOne(f)); if (ex) { await c.updateOne({ _id: ex._id }, { $set: encSet({ ...d, updatedAt: now() }) }); return { ...ex, ...d }; } const x = stamp({ ...f, ...d }, true); await c.insertOne(enc(x)); return x; },
      unset: async (id, keys) => { if (keys?.length) await c.updateOne({ _id: id }, { $unset: Object.fromEntries(keys.map((k) => [k, ''])) }); },
      remove: async (id) => (await c.deleteOne({ _id: id })).deletedCount,
      removeMany: async (f = {}) => (await c.deleteMany(f)).deletedCount,
      bulkSet: async (pairs) => { const t = now(); for (let i = 0; i < pairs.length; i += 1000) await c.bulkWrite(pairs.slice(i, i + 1000).map(([id, set]) => ({ updateOne: { filter: { _id: id }, update: { $set: encSet({ ...set, updatedAt: t }) } } })), { ordered: false }); return pairs.length; },
    };
}
function rawCol(name) {
  if (mode === 'mongo' && memo() && !PASS.has(name)) return memoCol(name);
  if (mode === 'mongo') return directCol(name);
  return {
    name,
    find: async (f, o) => fileFind(name, f, o),
    findOne: async (f, o = {}) => fileFind(name, f, { ...o, limit: 1 })[0] || null,
    get: async (id) => { const r = load(name).find((x) => x._id === id); return r ? { ...r } : null; },
    count: async (f = {}) => (Object.keys(f).length ? fileFind(name, f).length : load(name).length),
    distinct: async (k, f = {}) => [...new Set(fileFind(name, f).map((r) => getPath(r, k)).flat().filter((v) => v != null && v !== ''))],
    insert: async (d) => { const x = stamp({ ...d }, true); load(name).push(x); touch(name); return { ...x }; },
    insertMany: async (ds) => { const rows = load(name); for (const d of ds) rows.push(stamp({ ...d }, true)); touch(name); return ds.length; },
    update: async (id, patch) => { const r = load(name).find((x) => x._id === id); if (!r) return null; Object.assign(r, patch, { _id: id, updatedAt: now() }); touch(name); return { ...r }; },
    updateMany: async (f, patch) => { const q = new Query(f || {}); let n = 0; for (const r of load(name)) if (q.test(r)) { Object.assign(r, patch, { updatedAt: now() }); n++; } if (n) touch(name); return n; },
    upsert: async (f, d) => { const q = new Query(f); const r = load(name).find((x) => q.test(x)); if (r) { Object.assign(r, d, { updatedAt: now() }); touch(name); return { ...r }; } const x = stamp({ ...f, ...d }, true); load(name).push(x); touch(name); return { ...x }; },
    unset: async (id, keys) => { const r = load(name).find((x) => x._id === id); if (r && keys?.length) { for (const k of keys) delete r[k]; touch(name); } },
    remove: async (id) => { const rows = load(name); const i = rows.findIndex((x) => x._id === id); if (i < 0) return 0; rows.splice(i, 1); touch(name); return 1; },
    bulkSet: async (pairs) => { const idx = new Map(load(name).map((r) => [r._id, r])); const t = now(); for (const [id, set] of pairs) { const r = idx.get(id); if (r) Object.assign(r, set, { updatedAt: t }); } if (pairs.length) touch(name); return pairs.length; },
    removeMany: async (f = {}) => { const rows = load(name); const q = new Query(f); const keep = Object.keys(f).length ? rows.filter((r) => !q.test(r)) : []; const n = rows.length - keep.length; mem.set(name, keep); touch(name); return n; },
  };
}
// ---- Journal: everything a load writes is noted, so the load can be undone exactly (see importers.js).
// While `journaled(fn)` runs, every write made through col() in that call chain records what it added and what the
// touched fields held before. Derived or housekeeping collections are left out.
const journalCtx = new AsyncLocalStorage();
const NO_JOURNAL = new Set(['load_journal', 'data_loads', 'audit', 'sent_tags', 'notifications', 'feed']);
const beforeOf = (old, patch) => { const b = {}; const gone = []; for (const k of Object.keys(patch)) { if (k === '_id' || k === 'updatedAt') continue; if (k in old && old[k] !== undefined) b[k] = old[k]; else gone.push(k); } return gone.length ? { ...b, __gone: gone } : b; };
function journaling(base, j) {
  const rec = (e) => j.push({ coll: base.name, ...e });
  return {
    ...base,
    insert: async (d) => { const x = await base.insert(d); rec({ op: 'ins', ids: [x._id] }); return x; },
    insertMany: async (ds) => { if (!ds.length) return 0; const xs = ds.map((d) => (d._id ? d : { ...d, _id: uid() })); const n = await base.insertMany(xs); rec({ op: 'ins', ids: xs.map((x) => x._id) }); return n; },
    update: async (id, patch) => { const old = await base.get(id); const r = await base.update(id, patch); if (old) rec({ op: 'set', rows: [[id, beforeOf(old, patch)]] }); return r; },
    updateMany: async (f, patch) => { const olds = await base.find(f); const n = await base.updateMany(f, patch); if (olds.length) rec({ op: 'set', rows: olds.map((o) => [o._id, beforeOf(o, patch)]) }); return n; },
    upsert: async (f, d) => { const old = await base.findOne(f); const x = await base.upsert(f, d); if (old) rec({ op: 'set', rows: [[old._id, beforeOf(old, d)]] }); else rec({ op: 'ins', ids: [x._id] }); return x; },
    remove: async (id) => { const old = await base.get(id); const n = await base.remove(id); if (old) rec({ op: 'del', docs: [old] }); return n; },
    removeMany: async (f = {}) => { const olds = await base.find(f); const n = await base.removeMany(f); if (olds.length) rec({ op: 'del', docs: olds }); return n; },
    bulkSet: async (pairs) => { if (!pairs.length) return 0; const olds = new Map(); for (let i = 0; i < pairs.length; i += 2000) for (const o of await base.find({ _id: { $in: pairs.slice(i, i + 2000).map((p) => p[0]) } })) olds.set(o._id, o); const n = await base.bulkSet(pairs); const rows = pairs.filter(([id]) => olds.has(id)).map(([id, set]) => [id, beforeOf(olds.get(id), set)]); if (rows.length) rec({ op: 'set', rows }); return n; },
  };
}
// ---- Field encryption: identity numbers are stored encrypted, each with a keyed fingerprint beside it so an exact
// value can still be looked up. The rest of the code reads and writes plain values through col() and never sees this.
// Keys come from ENCRYPTION_KEY. A partial value cannot be searched for; the whole number can.
export const SEALED = { clients: ['pan'], accounts: ['pan'], onboarding: ['pan'], folios: ['pan'], transactions: ['pan'], tx_rejects: ['pan'], sips: ['pan'], folio_balances: ['pan'] };
const SEAL_TAG = '§1:'; let FK = null; const plainCache = new Map();
const fkeys = () => { if (FK) return FK; const base = process.env.ENCRYPTION_KEY || ''; if (!base) return (FK = { off: true }); const k = (label) => crypto.createHmac('sha256', base).update(label).digest(); return (FK = { enc: k('field-encryption-v1'), mac: k('field-index-v1') }); };
const remember = (c, p) => { if (plainCache.size > 300000) plainCache.clear(); plainCache.set(c, p); };
function sealVal(v) { const K = fkeys(); if (K.off || typeof v !== 'string' || !v || v.startsWith(SEAL_TAG)) return v; const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', K.enc, iv); const ct = Buffer.concat([c.update(v, 'utf8'), c.final()]); const out = SEAL_TAG + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); remember(out, v); return out; }
function openVal(v) { if (typeof v !== 'string' || !v.startsWith(SEAL_TAG)) return v; const hit = plainCache.get(v); if (hit !== undefined) return hit; const K = fkeys(); if (K.off) return ''; try { const raw = Buffer.from(v.slice(SEAL_TAG.length), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', K.enc, raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28)); const p = Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'); remember(v, p); return p; } catch { return ''; } }
const fingerprint = (v) => crypto.createHmac('sha256', fkeys().mac).update(String(v)).digest('base64url').slice(0, 22);
function sealing(base, fields) {
  if (fkeys().off) return base;
  const inDoc = (d) => { let o = d; for (const f of fields) { if (!(f in d)) continue; const v = d[f]; if (o === d) o = { ...d }; if (typeof v === 'string' && v) { if (!v.startsWith(SEAL_TAG)) { o[f] = sealVal(v); o[`${f}_h`] = fingerprint(v); } } else o[`${f}_h`] = ''; } return o; };
  // The fingerprint is left out while copying, never deleted from the copy: an object with a deleted key takes eight times the memory
  // (33 MB instead of 4 for one read of every client), and a few such reads at once brought the server down.
  const outDoc = (d) => { if (!d) return d; let o = d; for (const f of fields) { const h = `${f}_h`; if (h in o) { const { [h]: _h, ...rest } = o; o = rest; } if (typeof d[f] === 'string' && d[f].startsWith(SEAL_TAG)) { if (o === d) o = { ...d }; o[f] = openVal(d[f]); } } return o; };
  const NONE = { _id: { $in: [] } };
  const cond = (f, c) => { // a condition on an encrypted field becomes one on its fingerprint (records not yet encrypted still match plainly)
    if (typeof c === 'string') return c ? { $or: [{ [`${f}_h`]: fingerprint(c) }, { [f]: c }] } : null;
    if (c && typeof c === 'object' && !Array.isArray(c) && !(c instanceof RegExp)) {
      if (Array.isArray(c.$in)) { const vs = c.$in.filter((x) => typeof x === 'string' && x); return { $or: [{ [`${f}_h`]: { $in: vs.map(fingerprint) } }, { [f]: { $in: c.$in } }] }; }
      if ('$regex' in c) { const src = String(c.$regex?.source ?? c.$regex).replace(/^\^|\$$/g, '').replace(/\\/g, ''); return /^[A-Za-z0-9]{8,}$/.test(src) ? cond(f, src.toUpperCase()) : NONE; }
      if (typeof c.$eq === 'string') return cond(f, c.$eq);
    } else if (c instanceof RegExp) return NONE;
    return null;
  };
  const q = (flt) => { if (!flt || typeof flt !== 'object') return flt; let out = flt; const and = []; for (const k of Object.keys(flt)) { if (fields.includes(k)) { const r = cond(k, flt[k]); if (r) { if (out === flt) out = { ...flt }; delete out[k]; and.push(r); } } else if ((k === '$or' || k === '$and' || k === '$nor') && Array.isArray(flt[k])) { const arr = flt[k].map(q); if (arr.some((x, i) => x !== flt[k][i])) { if (out === flt) out = { ...flt }; out[k] = arr; } } } return and.length ? { $and: [out, ...and] } : out; };
  return {
    ...base,
    find: async (f, o) => (await base.find(q(f), o)).map(outDoc), findOne: async (f, o) => outDoc(await base.findOne(q(f), o)), get: async (id) => outDoc(await base.get(id)), count: (f) => base.count(q(f)),
    distinct: async (k, f) => (fields.includes(k) ? [...new Set((await base.find(q(f), { fields: { [k]: 1 } })).map((d) => openVal(d[k])).filter(Boolean))] : base.distinct(k, q(f))),
    insert: async (d) => outDoc(await base.insert(inDoc(d))), insertMany: (ds) => base.insertMany(ds.map(inDoc)), update: async (id, p) => outDoc(await base.update(id, inDoc(p))), updateMany: (f, p) => base.updateMany(q(f), inDoc(p)),
    upsert: async (f, d) => { const ex = await base.findOne(q(f)); if (ex) { await base.update(ex._id, inDoc(d)); return { ...outDoc(ex), ...d }; } return outDoc(await base.insert(inDoc({ ...f, ...d }))); },
    removeMany: (f) => base.removeMany(q(f)), bulkSet: (pairs) => base.bulkSet(pairs.map(([id, set]) => [id, inDoc(set)])),
  };
}
// Encrypt what is still stored plainly (data loaded before this was switched on). Safe to run any number of times.
export async function sealExisting() {
  if (fkeys().off) return { sealed: 0 }; let n = 0;
  for (const [name, fields] of Object.entries(SEALED)) for (const f of fields) { const rows = await rawCol(name).find({ [f]: { $regex: '^[^§]' } }, { fields: { [f]: 1 } }); const pairs = rows.filter((r) => typeof r[f] === 'string' && r[f]).map((r) => [r._id, { [f]: sealVal(r[f]), [`${f}_h`]: fingerprint(r[f]) }]); await rawCol(name).bulkSet(pairs); n += pairs.length; }
  return { sealed: n };
}
export async function sealStatus() {
  const out = []; for (const [name, fields] of Object.entries(SEALED)) for (const f of fields) { const total = await rawCol(name).count({ [f]: { $nin: ['', null] } }); if (!total) continue; const plain = await rawCol(name).count({ [f]: { $regex: '^[^§]' } }); const sample = await rawCol(name).find({ [f]: { $regex: '^§' } }, { limit: 25, fields: { [f]: 1 } }); out.push({ where: name, field: f, total, encrypted: total - plain, plain, unreadable: sample.filter((r) => openVal(r[f]) === '').length, sampled: sample.length }); }
  return { on: !fkeys().off, fields: out };
}
export { rawCol };
// ---- Dry run: everything inside dryRun(fn) reads as usual and writes nothing (a preview of a load).
const dryCtx = new AsyncLocalStorage();
export const dryRun = (fn) => dryCtx.run(true, fn);
export const isDry = () => !!dryCtx.getStore();
function drying(base) {
  const fake = (d) => ({ ...d, _id: d?._id || uid() });
  return { ...base, insert: async (d) => fake(d), insertMany: async (ds) => ds.length, update: async (id, p) => ({ ...(await base.get(id)), ...p }), updateMany: async (f) => base.count(f), upsert: async (f, d) => ({ ...((await base.findOne(f)) || fake(f)), ...d }), unset: async () => {}, remove: async () => 0, removeMany: async (f = {}) => base.count(f), bulkSet: async (pairs) => pairs.length };
}
export function col(name) { let base = rawCol(name); if (dryCtx.getStore()) base = drying(base); const j = journalCtx.getStore(); if (j && !NO_JOURNAL.has(name)) base = journaling(base, j); return SEALED[name] ? sealing(base, SEALED[name]) : base; }
export async function journaled(fn) { const j = []; const out = await journalCtx.run(j, fn); return { out, journal: j }; }
export const unjournaled = (fn) => journalCtx.exit(fn);
export async function saveJournal(loadId, j) {
  const docs = []; let seq = 0; const cut = (e, key, size) => { for (let i = 0; i < e[key].length; i += size) docs.push({ loadId, seq: seq++, coll: e.coll, op: e.op, [key]: e[key].slice(i, i + size) }); };
  for (const e of j) cut(e, e.op === 'ins' ? 'ids' : e.op === 'set' ? 'rows' : 'docs', e.op === 'ins' ? 5000 : e.op === 'set' ? 400 : 250);
  await rawCol('load_journal').insertMany(docs); return docs.length;
}
// every record a load touched, by collection, and for a change which fields: used to refuse an undo that a later load has built on
export async function journalIds(loadId, onlyChanged = false) {
  const m = new Map();
  for (const e of await rawCol('load_journal').find({ loadId })) {
    if (onlyChanged && e.op === 'ins') continue; const ids = m.get(e.coll) || new Map(); m.set(e.coll, ids);
    if (e.op === 'set') for (const [id, b] of e.rows) { const had = ids.get(id); if (had === '*') continue; const keys = had || new Set(); for (const k of Object.keys(b)) if (k !== '__gone') keys.add(k); for (const k of b.__gone || []) keys.add(k); ids.set(id, keys); }
    else for (const id of e.op === 'ins' ? e.ids : e.docs.map((d) => d._id)) ids.set(id, '*');
  }
  return m;
}
export function journalClash(mine, theirs) { for (const [c, ids] of theirs) { const m = mine.get(c); if (!m) continue; for (const [id, keys] of ids) { const mk = m.get(id); if (!mk) continue; if (mk === '*' || keys === '*' || [...keys].some((k) => mk.has(k))) return c; } } return ''; }
export async function undoJournal(loadId) {
  const es = await rawCol('load_journal').find({ loadId }, { sort: '-seq' }); const done = { removed: 0, restored: 0, putBack: 0 };
  for (const e of es) {
    const c = rawCol(e.coll);
    if (e.op === 'ins') { for (let i = 0; i < e.ids.length; i += 1000) done.removed += await c.removeMany({ _id: { $in: e.ids.slice(i, i + 1000) } }); }
    else if (e.op === 'set') { const sets = []; for (const [id, b] of e.rows) { const { __gone, ...vals } = b; if (Object.keys(vals).length) sets.push([id, vals]); if (__gone?.length) await c.unset(id, __gone); } await c.bulkSet(sets); done.restored += e.rows.length; }
    else { const have = new Set((await c.find({ _id: { $in: e.docs.map((d) => d._id) } }, { fields: { _id: 1 } })).map((d) => d._id)); const back = e.docs.filter((d) => !have.has(d._id)); await c.insertMany(back); done.putBack += back.length; }
  }
  await rawCol('load_journal').removeMany({ loadId }); seenSettings.clear(); return done;
}
export async function dropAll() {
  if (mode === 'mongo') { await Promise.allSettled([...warming.values(), ...locks.values()]); mem.clear(); vers.clear(); idx.clear(); failed.clear(); seenSettings.clear(); for (const c of await mdb.listCollections().toArray()) await mdb.collection(c.name).deleteMany({}); return; }
  mem.clear(); dirty.clear(); seenSettings.clear();
  if (fs.existsSync(DATA_DIR)) for (const f of fs.readdirSync(DATA_DIR)) if (f.endsWith('.json')) fs.unlinkSync(path.join(DATA_DIR, f));
}
// settings helper (single documents by key)
// Settings are read many times in one request and change rarely, so each is remembered for a few seconds.
// A change made through setSetting is seen at once; a change made by another process is seen within the few seconds.
const seenSettings = new Map(); const SETTING_TTL = 4000; const fresh = (v) => (v !== null && typeof v === 'object' ? structuredClone(v) : v);
export async function getSetting(key, dflt = null) { const hit = seenSettings.get(key); if (hit && hit.at > Date.now() - SETTING_TTL) return hit.has ? fresh(hit.value) : dflt; const d = await col('settings').findOne({ key }); seenSettings.set(key, { at: Date.now(), has: !!d, value: d ? d.value : null }); return d ? fresh(d.value) : dflt; }
export async function setSetting(key, value) { const r = await col('settings').upsert({ key }, { value }); if (!isDry()) seenSettings.set(key, { at: Date.now(), has: true, value: fresh(value) }); return r; }
export const forgetSettings = () => seenSettings.clear();

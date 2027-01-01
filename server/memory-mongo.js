// A stand-in for the MongoDB driver, for tests only (MONGODB_URI=memory://<folder>).
// It offers the same calls db.js makes on the real driver and is stricter than MongoDB where it can be:
// it refuses field names with dots or a leading $, drops undefined values, sorts strings byte-wise like BSON,
// applies $set with dotted paths, and enforces unique indexes. It keeps a snapshot file so a seed run and a
// server run can share it. It proves the MongoDB branch of db.js is used correctly; it is not MongoDB itself.
import fs from 'node:fs';
import path from 'node:path';
import { Query } from 'mingo';

const FAIL = Object.fromEntries(String(process.env.MEMORY_MONGO_FAIL || '').split(',').filter(Boolean).map((x) => { const [c, n] = x.split(':'); return [c, Number(n) || 1]; })); /* tests only: big reads of these collections fail N times, like a dropped connection */
const LAT = Number(process.env.MEMORY_MONGO_LATENCY_MS || 0); const lag = () => (LAT ? new Promise((r) => setTimeout(r, LAT)) : undefined); /* tests only: act like a database across the internet */
const seen = new Set(); export const calls = {}; const hit = (c, op) => { calls[`${c}.${op}`] = (calls[`${c}.${op}`] || 0) + 1; calls.total = (calls.total || 0) + 1; };
if (process.env.MM_LIST) process.on('exit', () => { if (seen.size) console.log(`Unsafe field names seen: ${[...seen].sort().join(' | ')}`); const top = Object.entries(calls).sort((a, b) => b[1] - a[1]).slice(0, 26); console.log(`Round trips to the database: ${top.map(([k, v]) => `${k} ${v}`).join(' | ')}`); });
const clean = (v, where = '') => {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : clean(x, where)));
  if (v instanceof Date || v === null || typeof v !== 'object') return v;
  const o = {};
  for (const [k, x] of Object.entries(v)) { if (x === undefined) continue; if (k.includes('.') || k.startsWith('$')) { if (!process.env.MM_LIST) throw new Error(`Field name "${k}" in ${where} is not safe for MongoDB (dot or leading $)`); seen.add(`${where}: ${k.length > 24 ? `${k.slice(0, 24)}...` : k}`); } o[k] = clean(x, where); }
  return o;
};
const copy = (x) => structuredClone(x);
const rank = (v) => (v == null ? 1 : typeof v === 'number' ? 2 : typeof v === 'string' ? 3 : Array.isArray(v) ? 5 : v instanceof Date ? 9 : typeof v === 'object' ? 4 : typeof v === 'boolean' ? 8 : 10);
const cmp = (a, b) => { const ra = rank(a), rb = rank(b); if (ra !== rb) return ra - rb; if (ra === 2 || ra === 9) return a - b; if (ra === 3) return a < b ? -1 : a > b ? 1 : 0; if (ra === 8) return Number(a) - Number(b); return 0; };
const getPath = (o, k) => k.split('.').reduce((a, p) => (a == null ? a : a[p]), o);
const setPath = (o, k, v) => { const ps = k.split('.'); let t = o; for (const p of ps.slice(0, -1)) { if (t[p] == null || typeof t[p] !== 'object') t[p] = {}; t = t[p]; } t[ps[ps.length - 1]] = v; };
const dup = (name, key, val) => Object.assign(new Error(`E11000 duplicate key error collection: ${name} index: ${key} dup key: ${JSON.stringify(val)}`), { code: 11000 });

class Cursor {
  constructor(rows, name, big) { this.rows = rows; this.name = name; this.big = big; }
  sort(s) { const keys = Object.entries(s || {}); if (keys.length) this.rows.sort((x, y) => { for (const [k, d] of keys) { const c = cmp(getPath(x, k), getPath(y, k)); if (c) return c * d; } return 0; }); return this; }
  skip(n) { this.rows = this.rows.slice(n); return this; }
  limit(n) { if (n) this.rows = this.rows.slice(0, n); return this; }
  project(p) { const keys = Object.keys(p || {}).filter((k) => p[k]); if (keys.length) this.rows = this.rows.map((r) => Object.fromEntries([['_id', r._id], ...keys.filter((k) => k in r).map((k) => [k, r[k]])])); return this; }
  async* [Symbol.asyncIterator]() { for (const r of await this.toArray()) yield r; }
  async toArray() { await lag(); if (this.big && FAIL[this.name] > 0) { FAIL[this.name]--; throw Object.assign(new Error(`Connection to ${this.name} interrupted due to server monitor timeout`), { name: 'PoolClearedOnNetworkError' }); } return this.rows.map(copy); }
}
class Collection {
  constructor(db, name) { this.db = db; this.name = name; }
  get rows() { if (!this.db.data[this.name]) this.db.data[this.name] = []; return this.db.data[this.name]; }
  get uniques() { return this.db.uniques[this.name] || []; }
  get ids() { const d = this.db; const k = this.name; if (!d.idx[k] || d.idx[k].n !== this.rows.length || d.idx[k].rows !== this.rows) d.idx[k] = { n: this.rows.length, rows: this.rows, map: new Map(this.rows.map((r) => [r._id, r])) }; return d.idx[k].map; }
  match(f) { const ks = Object.keys(f || {}); if (ks.length === 1 && ks[0] === '_id' && typeof f._id === 'string') { const r = this.ids.get(f._id); return r ? [r] : []; } const q = new Query(f || {}); return this.rows.filter((r) => q.test(r)); }
  check(doc, self) { const ex = this.ids.get(doc._id); if (ex && ex !== self) throw dup(this.name, '_id_', doc._id); for (const k of this.uniques) { const v = getPath(doc, k) ?? null; if (this.rows.some((r) => r !== self && (getPath(r, k) ?? null) === v)) throw dup(this.name, k, v); } }
  find(f = {}, o = {}) { hit(this.name, 'find'); return new Cursor(this.match(f), this.name, !!o?.batchSize); }
  async findOne(f = {}, o = {}) { await lag(); hit(this.name, 'findOne'); const c = new Cursor(this.match(f)); if (o.sort) c.sort(o.sort); return (await c.limit(1).toArray())[0] || null; }
  async countDocuments(f = {}) { await lag(); hit(this.name, 'countDocuments'); return this.match(f).length; }
  async distinct(k, f = {}) { await lag(); hit(this.name, 'distinct'); const out = []; for (const r of this.match(f)) { const v = getPath(r, k); for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) if (!out.some((y) => cmp(x, y) === 0 && rank(x) === rank(y))) out.push(x); } return out; }
  async insertOne(d) { await lag(); hit(this.name, 'insertOne'); if (typeof d._id !== 'string') throw new Error(`${this.name}: every id is a string in this app`); const x = clean(d, this.name); this.check(x); const y = copy(x); this.rows.push(y); this.ids.set(y._id, y); this.db.idx[this.name].n = this.rows.length; this.db.touch(); return { acknowledged: true, insertedId: x._id }; }
  async insertMany(ds) { await lag(); hit(this.name, 'insertMany'); for (const d of ds) { const x = clean(d, this.name); if (typeof x._id !== 'string') throw new Error(`${this.name}: every id is a string in this app`); this.check(x); const y = copy(x); this.rows.push(y); this.ids.set(y._id, y); this.db.idx[this.name].n = this.rows.length; } this.db.touch(); return { acknowledged: true, insertedCount: ds.length }; }
  apply(r, u) { const ops = Object.keys(u); if (ops.length !== 1 || !['$set', '$unset'].includes(ops[0])) throw new Error(`Only $set and $unset are used by this app; got ${ops.join(', ')}`); const before = JSON.stringify(r); const next = copy(r); if (u.$unset) { for (const k of Object.keys(u.$unset)) { if (k === '_id' || k.includes('.')) throw new Error(`Bad field name ${k}`); delete next[k]; } } for (const [k, v] of Object.entries(u.$set || {})) { if (v === undefined) continue; if (k === '_id') throw new Error('The _id of a record cannot be changed'); if (k.startsWith('$')) throw new Error(`Bad field name ${k}`); setPath(next, k, clean(v, this.name)); } this.check(next, r); for (const k of Object.keys(r)) delete r[k]; Object.assign(r, next); return JSON.stringify(r) !== before; }
  async updateOne(f, u) { await lag(); hit(this.name, 'updateOne'); const r = this.match(f)[0]; if (!r) return { matchedCount: 0, modifiedCount: 0 }; const ch = this.apply(r, u); this.db.touch(); return { matchedCount: 1, modifiedCount: ch ? 1 : 0 }; }
  async updateMany(f, u) { await lag(); hit(this.name, 'updateMany'); const rs = this.match(f); let n = 0; for (const r of rs) if (this.apply(r, u)) n++; if (rs.length) this.db.touch(); return { matchedCount: rs.length, modifiedCount: n }; }
  async deleteOne(f) { await lag(); hit(this.name, 'deleteOne'); const r = this.match(f)[0]; if (!r) return { deletedCount: 0 }; this.rows.splice(this.rows.indexOf(r), 1); this.db.touch(); return { deletedCount: 1 }; }
  async deleteMany(f = {}) { await lag(); hit(this.name, 'deleteMany'); const gone = new Set(this.match(f)); this.db.data[this.name] = this.rows.filter((r) => !gone.has(r)); if (gone.size) this.db.touch(); return { deletedCount: gone.size }; }
  async bulkWrite(ops) { await lag(); hit(this.name, 'bulkWrite'); let n = 0; for (const op of ops) { if (!op.updateOne) throw new Error('Only updateOne is used in bulk writes'); const r = this.match(op.updateOne.filter)[0]; if (r && this.apply(r, op.updateOne.update)) n++; } this.db.touch(); return { modifiedCount: n }; }
  async createIndex(spec, o = {}) { if (o.unique) { (this.db.uniques[this.name] = this.db.uniques[this.name] || []).push(Object.keys(spec)[0]); } return Object.keys(spec).join('_'); }
}
class Db {
  constructor(file) { this.file = file; this.data = {}; this.uniques = {}; this.idx = {}; this.timer = null; if (file && fs.existsSync(file)) this.data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  collection(name) { return new Collection(this, name); }
  listCollections() { return { toArray: async () => Object.keys(this.data).map((name) => ({ name })) }; }
  touch() { if (!this.file || this.timer) return; this.timer = setTimeout(() => this.flush(), 500); }
  flush() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } if (!this.file) return; fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data)); fs.renameSync(`${this.file}.tmp`, this.file); }
}
export class MemoryMongoClient {
  constructor(uri) { const dir = uri.replace(/^memory:\/\//, ''); this.file = dir ? path.resolve(dir, 'memory-mongo.json') : ''; this.dbs = {}; }
  async connect() { return this; }
  db(name = 'main') { if (!this.dbs[name]) this.dbs[name] = new Db(this.file && (name === 'main' ? this.file : this.file.replace(/\.json$/, `-${name}.json`))); return this.dbs[name]; }
  async close() { for (const d of Object.values(this.dbs)) d.flush(); }
}

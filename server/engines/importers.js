// Importers: read the firm's workbooks and files exactly as they are, recognise each sheet by its headers,
// and load it once. Used by `npm run seed`, `npm run sync:sheet` and by the in-app uploader.
//
// Loading the same sheet again (a newer download of the Google Sheet) never makes a second copy of a row: every row
// is found again by its key (client code, sale id, lead id, entry id, campaign and client, person and day). New rows
// are added. A row that is already here takes what changed in the sheet since the last load. What the sheet said last
// time is kept on the row (`sheet`), so a field someone changed in the app since then keeps the app's value; it is
// counted as a conflict in the load's report instead of being overwritten.
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { col, getSetting, setSetting, journaled, saveJournal, undoJournal, unjournaled, journalIds, journalClash, dryRun, isDry } from '../db.js';
import { DEFAULT_RULES, deepMerge } from '../../shared/rules.js';
import { num, anyToIsoDate, normPan, normMobile, normEmail, normName, titleCase, uid, now, today } from '../../shared/util.js';
import { resolveIdentities, linkByCode } from './identity.js';
import { FEED, FEED_KINDS, LAYOUTS, detectFeed, rebuildHoldings, saveMap } from './feeds.js';

// Every workbook is read in a worker thread with a time limit (see xlsx-worker.js); only plain rows come back.
export function readWorkbook(buf, ms = 180000) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./xlsx-worker.js', import.meta.url), { workerData: { buf }, resourceLimits: { maxOldGenerationSizeMb: 1536 } }); let done = false;
    const end = (fn, v) => { if (done) return; done = true; clearTimeout(t); fn(v); w.terminate().catch(() => {}); };
    const t = setTimeout(() => end(reject, new Error('This file took too long to read and was stopped. It may be damaged; save it again from Excel and retry.')), ms);
    w.once('message', (pairs) => end(resolve, Object.fromEntries(pairs)));
    w.once('error', (e) => end(reject, new Error(`This file could not be read as a workbook (${String(e.message).slice(0, 120)})`)));
    w.once('exit', (code) => { if (code !== 0) end(reject, new Error('This file could not be read as a workbook.')); });
  });
}
const clean = (v) => { if (v == null) return ''; const s = String(v).trim(); return /^(nan|none|null|#n\/a|#ref!|loading\.\.\.)$/i.test(s) ? '' : s; };
const lc = (s) => clean(s).toLowerCase().replace(/\s+/g, ' ');
// find the header row (first 6 rows) that contains every needed header; returns getter factory
function table(rows, need) {
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const h = rows[i].map(lc);
    if (need.every((n) => h.includes(n))) {
      const idx = Object.fromEntries(h.map((x, j) => [x, j]).filter(([x]) => x));
      const body = rows.slice(i + 1).filter((r) => r.some((c) => clean(c) !== ''));
      return { body, g: (r, k) => (idx[k] == null ? '' : clean(r[idx[k]])), raw: (r, k) => (idx[k] == null ? '' : r[idx[k]]), has: (k) => idx[k] != null, headers: h };
    }
  }
  return null;
}
// Sheet signatures: kind -> headers that must all be present
export const SIGNATURES = {
  roster: ['advisor', 'name', 'email', 'role', 'salary'],
  mo: ['client code', 'name', 'broking aum', 'distribution aum'],
  bahubali: ['client code', 'name', 'broking aum', 'ours/external'],
  mf: ['client code', 'client name', 'pan no.', 'aum', 'subbroker'],
  campaigns: ['campaign id', 'name', 'status', 'created by'],
  campaign_members: ['campaign id', 'client code', 'outcome'],
  attendance: ['date', 'advisor id', 'check-in', 'status'],
  leads: ['lead id', 'created on', 'owner id', 'source'],
  newclients: ['record id', 'declared on', 'platform', 'date of opening'],
  sales: ['sale id', 'declared on', 'client code', 'asset class', 'amount'],
  products: ['asset class', 'subcategory', 'incentive basis'],
  kra: ['role', 'parameter', 'value'],
  targets: ['advisor id', 'mf sip (monthly)', 'brokerage'],
  notes: ['timestamp', 'type', 'client code', 'author id', 'note'],
  slab: ['x = total brokerage / salary (lower bound)'],
  rates: ['advisor id', 'acquisition % - equity/brokerage'],
  mosl_brokerage: ['trade date', 'client code', 'total brok', 'mofsl sharing'],
  bahubali_brokerage: ['period from', 'period to', 'client code', 'brokerage', 'share'],
  holdings: ['investor name', 'scheme name', 'units', 'market value'],
  transactions: ['investor', 'scheme', 'type', 'amount', 'post date'],
  trail: ['scheme', 'folio', 'brokerage'],
  appraisal: ['month', 'advisor id', 'total brokerage', 'combined merits'],
};
// Sheets that are older copies or derived views of data loaded elsewhere: never loaded twice.
const SKIP = [/^sheet9$/i, /backup/i, /^copy of/i, /^crm /i, /^client map/i, /^read me$/i, /^client profitability/i, /^attribution engine$/i, /^people$/i, /^brokerage aggregation$/i, /^data quality$/i, /^history$/i];
export function detect(name, rows) {
  if (SKIP.some((re) => re.test(name))) return { kind: 'skip', why: 'older copy or derived view' };
  const order = ['appraisal', 'mosl_brokerage', 'bahubali_brokerage', 'bahubali', 'mo', 'mf', 'campaign_members', 'campaigns', 'sales', 'newclients', 'leads', 'attendance', 'notes', 'roster', 'rates', 'products', 'kra', 'targets', 'slab', 'holdings', 'transactions'];
  for (const k of order) if (table(rows, SIGNATURES[k])) return { kind: k };
  return { kind: 'unknown' };
}
// The firm's own sheets first (exact headers); then the registrar and broker file layouts, under any known spelling or a saved column map.
export async function detectAny(name, rows) { const d = detect(name, rows); if (d.kind !== 'unknown') return d; return (await detectFeed(rows)) || d; }

// A roster row with no role gets the Relationship manager view (own book only); the admin widens it per person.
const ROLE_ACCESS = { 'equity advisor': 'advisor', 'mutual fund advisor': 'advisor', 'reactivation desk': 'desk', 'sub-broker': 'associate' };

// ---- loading the same sheet again: find each row, take the sheet's changes, keep the app's
// The fields each kind of row takes from the sheet on a later load. Fields the app manages (a login, the view a person
// has, who a client was moved to in the app, a ticked step) are not in these lists, or are protected by the snapshot.
const SYNC = {
  roster: ['name', 'email', 'job', 'type', 'salary', 'aliases'],
  accounts: null, // every field the sheet gives (see accounts)
  campaigns: ['name', 'status', 'createdBy', 'startedOn'],
  campaign_members: ['clientName', 'advisorId', 'outcome', 'note', 'updatedBy', 'updatedOn'],
  attendance: ['in', 'out', 'status', 'inLoc', 'outLoc', 'remark'],
  leads: ['createdOn', 'ownerId', 'name', 'mobile', 'email', 'source', 'interest', 'status', 'clientCode', 'remarks'],
  onboarding: ['openedOn', 'clientCode', 'clientName', 'pan', 'platform', 'advisorId', 'acquirerId', 'ownerId', 'leadSource', 'referredBy', 'remarks', 'stage'],
  sales: null, // every field the sheet gives except the sale id
  notes: ['at', 'type', 'clientCode', 'authorId', 'note', 'channel', 'taskRef', 'status', 'due', 'dueTime', 'assigneeId'],
  tasks: ['title', 'detail', 'ownerId', 'byId', 'status', 'due', 'dueTime', 'kind', 'priority', 'clientCode'],
};
// Identity numbers are never copied into the snapshot in the clear: a keyed hash is enough to see a change.
const HASHED = new Set(['pan']);
const hkey = (v) => (v ? `h:${crypto.createHmac('sha256', process.env.ENCRYPTION_KEY || 'snapshot').update(String(v)).digest('base64url').slice(0, 16)}` : '');
const norm = (f, v) => (HASHED.has(f) ? (String(v || '').startsWith('h:') ? String(v) : hkey(v)) : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
// the time of day in a date cell ('' when it holds a date only)
const timeOf = (v) => { const s = String(anyToIsoDate(v, true) || '').slice(11, 16); return s === '00:00' ? '' : s; };
export const snapOf = (doc, fields) => Object.fromEntries(fields.map((f) => [f, HASHED.has(f) ? norm(f, doc[f]) : doc[f] ?? '']));
// ex: the row in the app; doc: the same row as the sheet has it now. Returns the patch to write (or null).
export function merge(ex, doc, fields) {
  const base = ex.sheet && typeof ex.sheet === 'object' ? ex.sheet : null; const set = {}; const clash = []; const snap = snapOf(doc, fields);
  for (const f of fields) {
    const now_ = norm(f, doc[f]); const cur = norm(f, ex[f]); const was = base && f in base ? norm(f, base[f]) : cur; // first load after this change: the app still holds what the sheet had
    if (now_ === was || now_ === cur) continue; // the sheet did not change it, or the app already has it
    if (cur === was) set[f] = doc[f] ?? ''; else clash.push(f); // changed in the sheet only: take it; changed in both: keep the app's
  }
  const snapChanged = !base || fields.some((f) => norm(f, base[f]) !== norm(f, snap[f]));
  const changed = Object.keys(set);
  if (changed.length || snapChanged) set.sheet = snap;
  return { set: Object.keys(set).length ? set : null, changed, clash };
}
const tally = () => ({ inserted: 0, updated: 0, conflicts: 0, clashes: [] });
const note = (t, m, label) => { if (m.changed.length) t.updated++; if (m.clash.length) { t.conflicts++; if (t.clashes.length < 25) t.clashes.push(`${label}: ${m.clash.join(', ')}`); } };
const out = (t, extra = {}) => ({ inserted: t.inserted, updated: t.updated, ...(t.conflicts ? { conflicts: t.conflicts, clashes: t.clashes } : {}), ...extra });

const IMPORT = {
  async roster(rows) {
    const t = table(rows, SIGNATURES.roster); const emps = col('employees'); const n = tally();
    const byCode = new Map((await emps.find({})).map((e) => [e.code, e])); const sets = [];
    for (const r of t.body) {
      const code = t.g(r, 'advisor').toLowerCase(); if (!code) continue;
      const type = /sub/i.test(t.g(r, 'type')) || /^sb/.test(code) ? 'Associate' : 'Employee';
      let job = lc(t.g(r, 'role'));
      if (!job) job = type === 'Associate' ? 'sub-broker' : /^(rd|mo)\d/.test(code) ? 'reactivation desk' : 'other';
      const admin = /yes/i.test(t.g(r, 'admin'));
      const doc = { code, name: titleCase(t.g(r, 'name')), email: normEmail(t.g(r, 'email')), job, type, salary: num(t.raw(r, 'salary')), aliases: t.g(r, 'aliases').split(/[,;]/).map((s) => s.trim()).filter(Boolean) };
      const ex = byCode.get(code);
      // a new person: the view comes from the sheet (Admin = yes sees the whole firm); afterwards the app manages it
      if (!ex) { const ins = await emps.insert({ ...doc, access: admin ? 'head' : (ROLE_ACCESS[job] || 'advisor'), ...(admin ? { firmWide: true } : {}), status: 'Active', loginEnabled: false, sheet: snapOf(doc, SYNC.roster) }); byCode.set(code, ins); n.inserted++; continue; }
      const m = merge(ex, doc, SYNC.roster); if (m.set) sets.push([ex._id, m.set]); note(n, m, `${code}`);
    }
    await emps.bulkSet(sets);
    return out(n);
  },
  async accounts(rows, book, sig) {
    const t = table(rows, sig); const acc = col('accounts'); const docs = []; const sets = []; const n = tally();
    const existing = new Map((await acc.find({ book })).map((a) => [a.code, a]));
    // code aliases: an old or alternate code written on a client row resolves to the one person on the roster
    const alias = new Map(); for (const e of await col('employees').find({})) for (const a of e.aliases || []) if (/^[a-z]{2}\d+$/i.test(a)) alias.set(String(a).toLowerCase(), e.code);
    const canon = (c) => alias.get(c) || c; const seen = new Set();
    for (const r of t.body) {
      let d;
      if (book === 'MF') {
        d = { code: t.g(r, 'client code'), name: t.g(r, 'client name'), pan: normPan(t.g(r, 'pan no.')), mobile: normMobile(t.raw(r, 'mobile no.')), email: normEmail(t.g(r, 'email')), dob: anyToIsoDate(t.raw(r, 'dob')), address: ['address 1', 'address 2', 'address 3'].map((k) => t.g(r, k)).filter(Boolean).join(', '), invested: num(t.raw(r, 'investment')), aum: num(t.raw(r, 'aum')), subbroker: t.g(r, 'subbroker'), advisorName: t.g(r, 'mapped advisor current'), advisorId: t.g(r, 'advisor id').toLowerCase(), acquirerId: t.g(r, 'acquirer id').toLowerCase(), sipMonthly: num(t.raw(r, 'current sip (/mo)')), sipCount: num(t.raw(r, 'active sip count')) };
      } else {
        d = { code: t.g(r, 'client code'), name: t.g(r, 'name'), branch: t.g(r, 'branch'), familyCode: t.g(r, 'family code'), pan: normPan(t.g(r, 'pan no.')), dob: anyToIsoDate(t.raw(r, 'dob')), lastTrade: anyToIsoDate(t.raw(r, t.has('last trade trade') ? 'last trade trade' : 'last trade date')), address: t.g(r, 'address'), email: normEmail(t.g(r, 'email id')), mobile: normMobile(t.raw(r, 'mobile no.')), aum: num(t.raw(r, 'broking aum')), advisorName: t.g(r, 'advisor'), acquirerName: t.g(r, 'acquirer'), advisorId: t.g(r, 'advisor id').toLowerCase(), acquirerId: t.g(r, 'acquirer id').toLowerCase() };
        if (book === 'MO') Object.assign(d, { distributionAum: num(t.raw(r, 'distribution aum')), extra: { mf: num(t.raw(r, 'mutual fund')), bonds: num(t.raw(r, 'bonds')), pms: num(t.raw(r, 'pms')), iap: num(t.raw(r, 'iap')) }, referralName: t.g(r, 'referral') });
        else Object.assign(d, { pincode: t.g(r, 'pincode').replace(/\.0$/, ''), oursExternal: t.g(r, 'ours/external').toUpperCase(), status: t.g(r, 'status') });
      }
      if (!d.code) continue;
      d.book = book; d.code = String(d.code).replace(/\.0$/, ''); d.advisorId = canon(d.advisorId); d.acquirerId = canon(d.acquirerId);
      if (seen.has(d.code)) continue; seen.add(d.code); // a code written twice in the sheet is one account (the first row)
      const fields = Object.keys(d).filter((k) => k !== 'code' && k !== 'book');
      const ex = existing.get(d.code);
      if (!ex) { docs.push({ ...d, sheet: snapOf(d, fields) }); continue; }
      const m = merge(ex, d, fields); if (m.set) sets.push([ex._id, m.set]); note(n, m, `${book} ${d.code}`);
    }
    await acc.insertMany(docs); await acc.bulkSet(sets); n.inserted = docs.length;
    return out(n);
  },
  mo: (rows) => IMPORT.accounts(rows, 'MO', SIGNATURES.mo),
  bahubali: (rows) => IMPORT.accounts(rows, 'BAH', SIGNATURES.bahubali),
  mf: (rows) => IMPORT.accounts(rows, 'MF', SIGNATURES.mf),
  async campaigns(rows) {
    const t = table(rows, SIGNATURES.campaigns); const n = tally(); const have = new Map((await col('campaigns').find({})).map((c) => [c.code, c]));
    for (const r of t.body) {
      const code = t.g(r, 'campaign id'); if (!code) continue;
      const d = { name: t.g(r, 'name'), status: t.g(r, 'status') || 'Active', createdBy: t.g(r, 'created by'), startedOn: anyToIsoDate(t.raw(r, 'created on')) };
      const ex = have.get(code);
      if (!ex) { const ins = await col('campaigns').insert({ code, ...d, channel: 'Call', sheet: snapOf(d, SYNC.campaigns) }); have.set(code, ins); n.inserted++; continue; }
      const m = merge(ex, d, SYNC.campaigns); if (m.set) await col('campaigns').update(ex._id, m.set); note(n, m, `campaign ${code}`);
    }
    return out(n);
  },
  async campaign_members(rows) {
    const t = table(rows, SIGNATURES.campaign_members); const n = tally();
    const camp = new Map((await col('campaigns').find({})).map((c) => [c.code, c._id]));
    const have = new Map((await col('campaign_members').find({})).map((m) => [`${m.campaignId}|${m.clientCode}`, m]));
    const seen = new Set(); const docs = []; const sets = []; const orphans = [];
    for (const r of t.body) {
      const cid = camp.get(t.g(r, 'campaign id')); const code = t.g(r, 'client code').replace(/\.0$/, '');
      const d = { campaignCode: t.g(r, 'campaign id'), clientCode: code, clientName: t.g(r, 'client name'), advisorId: t.g(r, 'advisor id').toLowerCase(), outcome: t.g(r, 'outcome') || 'Pending', note: t.g(r, 'note'), updatedBy: t.g(r, 'updated by'), updatedOn: anyToIsoDate(t.raw(r, 'updated on'), true) };
      if (!cid) { orphans.push(d); continue; }
      const key = `${cid}|${code}`; if (seen.has(key)) continue; seen.add(key);
      const ex = have.get(key);
      if (!ex) { docs.push({ ...d, campaignId: cid, sheet: snapOf(d, SYNC.campaign_members) }); continue; }
      const m = merge(ex, d, SYNC.campaign_members); if (m.set) sets.push([ex._id, m.set]); note(n, m, `${d.campaignCode} ${code}`);
    }
    await col('campaign_members').insertMany(docs); await col('campaign_members').bulkSet(sets); n.inserted = docs.length;
    let archived = 0; if (orphans.length && !(await col('archive_rows').count({ kind: 'campaign_members_without_campaign' }))) { await col('archive_rows').insertMany(orphans.map((o) => ({ kind: 'campaign_members_without_campaign', data: o }))); archived = orphans.length; }
    return out(n, { archived, ...(orphans.length && !archived ? { note: `${orphans.length} rows name a campaign that is not in the Campaigns sheet (kept aside earlier)` } : {}) });
  },
  async attendance(rows) {
    const t = table(rows, SIGNATURES.attendance); const n = tally(); const docs = []; const sets = []; let appDay = 0;
    const all = await col('attendance').find({}); const byKey = new Map(all.map((a) => [`${a.employeeCode}|${a.date}|${a.in}`, a])); const byDay = new Map(); for (const a of all) (byDay.get(`${a.employeeCode}|${a.date}`) || byDay.set(`${a.employeeCode}|${a.date}`, []).get(`${a.employeeCode}|${a.date}`)).push(a);
    const hm = (v) => { const s = anyToIsoDate(v, true); return s.length > 10 ? s.slice(11, 16) : ''; }; const seen = new Set();
    for (const r of t.body) {
      const d = { date: anyToIsoDate(t.raw(r, 'date')), employeeCode: t.g(r, 'advisor id').toLowerCase(), in: hm(t.raw(r, 'check-in')), out: hm(t.raw(r, 'check-out')), status: t.g(r, 'status') || 'Present', inLoc: t.g(r, 'check-in location'), outLoc: t.g(r, 'check-out location'), remark: t.g(r, 'remark') };
      const key = `${d.employeeCode}|${d.date}|${d.in}`; if (!d.date || !d.employeeCode || seen.has(key)) continue; seen.add(key);
      let ex = byKey.get(key);
      if (!ex) { // same person and day already here: one day is one record
        const day = byDay.get(`${d.employeeCode}|${d.date}`) || []; const fromSheet = day.find((a) => a.sheet);
        if (fromSheet) ex = fromSheet; else if (day.length) { appDay++; continue; } // checked in through the app: the app's record stands
      }
      if (!ex) { const doc = { ...d, sheet: snapOf(d, SYNC.attendance) }; docs.push(doc); (byDay.get(`${d.employeeCode}|${d.date}`) || byDay.set(`${d.employeeCode}|${d.date}`, []).get(`${d.employeeCode}|${d.date}`)).push(doc); continue; }
      const m = merge(ex, d, SYNC.attendance); if (m.set) sets.push([ex._id, m.set]); note(n, m, `${d.employeeCode} ${d.date}`);
    }
    await col('attendance').insertMany(docs); await col('attendance').bulkSet(sets); n.inserted = docs.length;
    return out(n, appDay ? { note: `${appDay} days were already recorded through the app check-in and were left as they are` } : {});
  },
  async leads(rows) {
    const t = table(rows, SIGNATURES.leads); const n = tally(); const docs = []; const sets = [];
    const have = new Map((await col('leads').find({ sourceId: { $nin: ['', null] } })).map((l) => [l.sourceId, l])); const seen = new Set();
    for (const r of t.body) {
      const id = t.g(r, 'lead id'); if (!id || seen.has(id)) continue; seen.add(id);
      const d = { createdOn: anyToIsoDate(t.raw(r, 'created on')), ownerId: t.g(r, 'owner id').toLowerCase(), name: titleCase(t.g(r, 'name')), mobile: normMobile(t.raw(r, 'mobile')), email: normEmail(t.g(r, 'email')), source: t.g(r, 'source') || 'Other', interest: t.g(r, 'interest'), status: t.g(r, 'status') || 'New', clientCode: t.g(r, 'client code'), remarks: t.g(r, 'remarks') };
      const ex = have.get(id);
      if (!ex) { docs.push({ sourceId: id, ...d, sheet: snapOf(d, SYNC.leads) }); continue; }
      const m = merge(ex, d, SYNC.leads); if (m.set) sets.push([ex._id, m.set]); note(n, m, `lead ${d.name || id}`);
    }
    await col('leads').insertMany(docs); await col('leads').bulkSet(sets); n.inserted = docs.length; return out(n);
  },
  async newclients(rows) {
    const t = table(rows, SIGNATURES.newclients); const n = tally(); const docs = []; const sets = [];
    const have = new Map((await col('onboarding').find({ sourceId: { $nin: ['', null] } })).map((l) => [l.sourceId, l])); const seen = new Set();
    for (const r of t.body) {
      const id = t.g(r, 'record id'); if (!id || seen.has(id)) continue; seen.add(id);
      const d = { openedOn: anyToIsoDate(t.raw(r, 'date of opening')) || anyToIsoDate(t.raw(r, 'declared on')), clientCode: t.g(r, 'client code'), clientName: titleCase(t.g(r, 'client name')), pan: normPan(t.g(r, 'pan')), platform: t.g(r, 'platform'), advisorId: t.g(r, 'advisor id').toLowerCase(), acquirerId: t.g(r, 'acquirer id').toLowerCase(), ownerId: t.g(r, 'advisor id').toLowerCase(), leadSource: t.g(r, 'lead source'), referredBy: t.g(r, 'referred by'), remarks: t.g(r, 'remarks'), stage: ({ pending: 'Pending', done: 'Done', approved: 'Done', completed: 'Done', dropped: 'Dropped', rejected: 'Dropped' })[lc(t.g(r, 'status'))] || 'Pending' };
      const ex = have.get(id);
      if (!ex) { docs.push({ sourceId: id, ...d, sheet: snapOf(d, SYNC.onboarding) }); continue; }
      const m = merge(ex, d, SYNC.onboarding); if (m.set) sets.push([ex._id, m.set]); note(n, m, `new client ${d.clientName || id}`);
    }
    await col('onboarding').insertMany(docs); await col('onboarding').bulkSet(sets); n.inserted = docs.length; return out(n);
  },
  async sales(rows) {
    const t = table(rows, SIGNATURES.sales); const n = tally(); const docs = []; const sets = [];
    const have = new Map((await col('sales').find({ saleId: { $nin: ['', null] } })).map((l) => [l.saleId, l])); const seen = new Set();
    for (const r of t.body) {
      const id = t.g(r, 'sale id'); if (!id || seen.has(id)) continue; seen.add(id);
      const d = { declaredOn: anyToIsoDate(t.raw(r, 'declared on'), true), clientCode: t.g(r, 'client code'), clientName: t.g(r, 'client name'), advisorId: t.g(r, 'advisor id').toLowerCase(), relationship: t.g(r, 'relationship'), platform: t.g(r, 'platform'), assetClass: t.g(r, 'asset class'), subcategory: t.g(r, 'subcategory'), mode: t.g(r, 'mode'), product: t.g(r, 'scheme/product') || t.g(r, 'scheme / product'), amount: num(t.raw(r, 'amount')), frequency: t.g(r, 'frequency'), annualised: num(t.raw(r, 'annualised value')), investDate: anyToIsoDate(t.raw(r, 'investment date')), newClient: t.g(r, 'new client'), folio: t.g(r, 'folio / account no') || t.g(r, 'folio'), newMoney: num(t.raw(r, 'new money')), newSip: num(t.raw(r, 'new sip')), remarks: t.g(r, 'remarks'), status: t.g(r, 'status') || 'Pending', suggestedPct: num(t.raw(r, 'suggested %')), finalPct: t.g(r, 'final %') === '' ? null : num(t.raw(r, 'final %')), baseType: t.g(r, 'base type'), incentiveBase: num(t.raw(r, 'incentive base')), incentiveAmount: num(t.raw(r, 'incentive amount')), netRevenue: num(t.raw(r, 'net revenue')), approvalNote: t.g(r, 'approval note'), approvedBy: t.g(r, 'approved by'), approvedOn: anyToIsoDate(t.raw(r, 'approved on'), true) };
      const fields = Object.keys(d); const ex = have.get(id);
      if (!ex) { docs.push({ saleId: id, ...d, sheet: snapOf(d, fields) }); continue; }
      const m = merge(ex, d, fields); if (m.set) sets.push([ex._id, m.set]); note(n, m, `sale ${d.clientName} ${d.product}`.trim());
    }
    await col('sales').insertMany(docs); await col('sales').bulkSet(sets); n.inserted = docs.length; return out(n);
  },
  async products(rows) {
    const t = table(rows, SIGNATURES.products); let n = 0;
    for (const r of t.body) {
      const assetClass = t.g(r, 'asset class'); const sub = t.g(r, 'subcategory'); const mode = t.g(r, 'mode'); if (!assetClass) continue;
      const key = `${assetClass}|${sub}|${mode}`; if (await col('products').findOne({ ruleKey: key })) continue;
      const p = (k) => (t.g(r, k) === '' || t.g(r, k) === '-' ? null : num(t.raw(r, k)));
      await col('products').insert({ ruleKey: key, name: `${titleCase(sub)}${mode && mode !== '-' ? ` (${mode})` : ''}`, assetClass, subcategory: sub, mode, incentiveBasis: t.g(r, 'incentive basis'), newHead: t.g(r, 'new head'), advisoryPctEquity: p('advisory % (equity)'), advisoryPctMf: p('advisory % (mf)'), meritRate: p('merit rate'), meritPer: p('merit per'), nameHint: t.g(r, 'name hint'), notes: t.g(r, 'notes'), status: 'Approved', grade: 'Ungraded', kind: 'rule' }); n++;
    }
    return { inserted: n };
  },
  async kra(rows) {
    const t = table(rows, SIGNATURES.kra); const rules = await getSetting('rules', DEFAULT_RULES); const kra = { ...rules.kra }; let n = 0;
    const MAP = [[/merit target/i, 'meritTarget'], [/incentive cutoff/i, 'incentiveCutoff'], [/brokerage target/i, 'brokerageX'], [/new aum target/i, 'newAumX'], [/sip monthly target/i, 'sipX']];
    for (const r of t.body) {
      const role = lc(t.g(r, 'role')); const p = t.g(r, 'parameter'); const v = num(t.raw(r, 'value'));
      if (role === 'all' && /brokerage merit/i.test(p)) { rules.incentive.brokerageMeritPer1000 = v; n++; continue; }
      const m = MAP.find(([re]) => re.test(p)); if (!m) continue;
      kra[role] = { ...(kra[role] || {}), [m[1]]: v }; n++;
    }
    await setSetting('rules', { ...rules, kra }); return { updated: n };
  },
  async slab(rows) {
    const out = [];
    for (const r of rows) { const a = r[0], b = r[1]; if (typeof a === 'number' && typeof b === 'number') out.push([a, b]); }
    if (!out.length) return { updated: 0 };
    const rules = await getSetting('rules', DEFAULT_RULES); rules.incentive.slab = out; await setSetting('rules', rules); return { updated: out.length };
  },
  async rates(rows) {
    const t = table(rows, SIGNATURES.rates); let n = 0;
    for (const r of t.body) {
      const code = t.g(r, 'advisor id').toLowerCase(); if (!code) continue;
      const d = { employeeCode: code, acqEquity: num(t.raw(r, 'acquisition % - equity/brokerage')), acqDistribution: num(r[t.headers.findIndex((h) => h.startsWith('acquisition % - distribution'))]), from: DEFAULT_RULES.effectiveFrom };
      if (!d.acqEquity && !d.acqDistribution) continue;
      await col('rates').upsert({ employeeCode: code }, d); n++;
    }
    return { updated: n };
  },
  async targets(rows) {
    const t = table(rows, SIGNATURES.targets); let n = 0; const month = today().slice(0, 7);
    for (const r of t.body) {
      const code = t.g(r, 'advisor id').toLowerCase(); const vals = { sip: num(t.raw(r, 'mf sip (monthly)')), newAum: num(t.raw(r, 'mf lumpsum')), brokerage: num(t.raw(r, 'brokerage')) };
      if (!code || !(vals.sip || vals.newAum || vals.brokerage)) continue;
      await col('targets').upsert({ employeeCode: code, month }, { ...vals, override: true }); n++;
    }
    return { updated: n };
  },
  async notes(rows) {
    const t = table(rows, SIGNATURES.notes); const notes = []; const tasks = []; const setsN = []; const setsT = []; const nn = tally(); const nt = tally();
    const haveN = new Map((await col('notes').find({ entryId: { $nin: ['', null] } })).map((x) => [x.entryId, x])); const haveT = new Map((await col('tasks').find({ entryId: { $nin: ['', null] } })).map((x) => [x.entryId, x]));
    const seenN = new Set(); const seenT = new Set();
    for (const r of t.body) {
      const entryId = t.g(r, 'entry id') || `${t.g(r, 'timestamp')}|${t.g(r, 'author id')}|${t.g(r, 'note').slice(0, 30)}`;
      const at = anyToIsoDate(t.raw(r, 'timestamp'), true); const text = t.g(r, 'note'); if (!text && !t.g(r, 'type')) continue;
      const code = t.g(r, 'client code').replace(/\.0$/, '');
      if (/^(yes|true|1)$/i.test(t.g(r, 'is task'))) {
        if (seenT.has(entryId)) continue; seenT.add(entryId);
        const d = { title: text.slice(0, 140) || 'Task', detail: text.length > 140 ? text : '', ownerId: (t.g(r, 'assignee id') || t.g(r, 'author id')).toLowerCase(), byId: t.g(r, 'author id').toLowerCase(), status: ({ open: 'Open', done: 'Done', 'in progress': 'In progress' })[lc(t.g(r, 'status'))] || 'Open', due: anyToIsoDate(t.raw(r, 'due')), dueTime: timeOf(t.raw(r, 'due')), kind: 'Task', priority: titleCase(t.g(r, 'priority')) || 'Normal', clientCode: code };
        const ex = haveT.get(entryId);
        if (!ex) { tasks.push({ entryId, ...d, source: 'CRM sheet', createdAt: at ? `${at}+05:30` : now(), sheet: snapOf(d, SYNC.tasks) }); continue; }
        const m = merge(ex, d, SYNC.tasks); if (m.set) setsT.push([ex._id, m.set]); note(nt, m, `task ${d.title.slice(0, 40)}`);
      } else {
        if (seenN.has(entryId)) continue; seenN.add(entryId);
        const d = { at, type: t.g(r, 'type') || 'Note', clientCode: code, authorId: t.g(r, 'author id').toLowerCase(), note: text, channel: t.g(r, 'channel'), taskRef: t.g(r, 'task ref'), status: t.g(r, 'status'), due: anyToIsoDate(t.raw(r, 'due')), dueTime: timeOf(t.raw(r, 'due')), assigneeId: t.g(r, 'assignee id').toLowerCase() };
        const ex = haveN.get(entryId);
        if (!ex) { notes.push({ entryId, ...d, sheet: snapOf(d, SYNC.notes) }); continue; }
        const m = merge(ex, d, SYNC.notes); if (m.set) setsN.push([ex._id, m.set]); note(nn, m, `note ${code}`);
      }
    }
    await col('notes').insertMany(notes); await col('tasks').insertMany(tasks); await col('notes').bulkSet(setsN); await col('tasks').bulkSet(setsT);
    return { inserted: notes.length, tasks: tasks.length, updated: nn.updated, tasksUpdated: nt.updated, ...(nn.conflicts + nt.conflicts ? { conflicts: nn.conflicts + nt.conflicts, clashes: [...nn.clashes, ...nt.clashes].slice(0, 25) } : {}) };
  },
  async mosl_brokerage(rows) {
    const t = table(rows, SIGNATURES.mosl_brokerage); const docs = [];
    for (const r of t.body) {
      const date = anyToIsoDate(t.raw(r, 'trade date')); const code = t.g(r, 'client code').replace(/\.0$/, ''); if (!date || !code) continue;
      docs.push({ book: 'MO', period: date.slice(0, 7), date, segment: t.g(r, 'segment'), clientCode: code, tradeCategory: t.g(r, 'trade category'), product: t.g(r, 'product'), total: num(t.raw(r, 'total brok')), baShare: num(t.raw(r, 'ba sharing')), parentShare: num(t.raw(r, 'parent sharing')), brokerShare: num(t.raw(r, 'mofsl sharing')), referral: num(t.raw(r, 'referral value')), reactive: num(t.raw(r, 'reactive value')) });
    }
    const periods = [...new Set(docs.map((d) => d.period))];
    for (const p of periods) await col('brokerage_lines').removeMany({ book: 'MO', period: p });
    await col('brokerage_lines').insertMany(docs);
    return { inserted: docs.length, periods, total: docs.reduce((a, d) => a + d.total, 0) };
  },
  async bahubali_brokerage(rows) {
    const t = table(rows, SIGNATURES.bahubali_brokerage); const docs = [];
    for (const r of t.body) {
      const from = anyToIsoDate(t.raw(r, 'period from')); const code = t.g(r, 'client code'); if (!from || !code) continue;
      docs.push({ book: 'BAH', period: from.slice(0, 7), date: anyToIsoDate(t.raw(r, 'period to')) || from, clientCode: code, clientName: t.g(r, 'client name'), total: num(t.raw(r, 'brokerage')), share: num(t.raw(r, 'share')), net: num(t.raw(r, 'net')) });
    }
    const periods = [...new Set(docs.map((d) => d.period))];
    for (const p of periods) await col('brokerage_lines').removeMany({ book: 'BAH', period: p });
    await col('brokerage_lines').insertMany(docs);
    return { inserted: docs.length, periods, total: docs.reduce((a, d) => a + d.total, 0) };
  },
  // month-by-month history kept by the workbook's appraisal tab (earlier months exist nowhere else)
  async appraisal(rows) {
    const t = table(rows, SIGNATURES.appraisal); let n = 0;
    for (const r of t.body) {
      const period = t.g(r, 'month'); const code = t.g(r, 'advisor id').toLowerCase(); if (!/^\d{4}-\d{2}$/.test(period) || !code) continue;
      const v = (k) => num(t.raw(r, k)); if (!(v('total brokerage') || v('combined merits') || v('new aum achieved') || v('sip achieved (monthly)'))) continue;
      await col('appraisals').upsert({ employeeCode: code, period, source: 'workbook' }, { score: v('merit achieved %') ? Math.round(v('merit achieved %') * 100) : 0, pack: { advisory: v('advisory brokerage'), acquisition: v('acquisition brokerage'), brokerage: v('total brokerage'), brokerageTarget: v('brokerage target'), newAum: v('new aum achieved'), newAumTarget: v('new aum target'), sip: v('sip achieved (monthly)'), sipTarget: v('sip target (monthly)'), brokerageMerits: v('brokerage merits'), saleMerits: v('sales merits'), merits: v('combined merits'), meritTarget: v('merit target'), cutoff: v('incentive cutoff (merits)') } }); n++;
    }
    return { updated: n };
  },
  async holdings(rows) {
    const t = table(rows, SIGNATURES.holdings); const docs = []; const byName = new Map((await col('clients').find({})).map((c) => [normName(c.name), c._id]));
    for (const r of t.body) { const cid = byName.get(normName(t.g(r, 'investor name'))); docs.push({ clientId: cid || '', investorName: t.g(r, 'investor name'), scheme: t.g(r, 'scheme name'), units: num(t.raw(r, 'units')), value: num(t.raw(r, 'market value')), invested: num(t.raw(r, 'invested value')), nav: num(t.raw(r, 'nav')), source: 'Feed', via: 'DIC Wealth' }); }
    await col('holdings').removeMany({ source: 'Feed', via: { $ne: 'Registrar' } }); await col('holdings').insertMany(docs); return { inserted: docs.length };
  },
  async transactions(rows) {
    const t = table(rows, SIGNATURES.transactions); const docs = []; const byName = new Map((await col('clients').find({})).map((c) => [normName(c.name), c]));
    for (const r of t.body) { const c = byName.get(normName(t.g(r, 'investor'))); docs.push({ clientId: c?._id || '', advisorId: c?.advisorId || '', investorName: t.g(r, 'investor'), scheme: t.g(r, 'scheme'), type: t.g(r, 'type'), nav: num(t.raw(r, 'nav')), amount: num(t.raw(r, 'amount')), units: num(t.raw(r, 'units')), date: anyToIsoDate(t.raw(r, 'post date')) }); }
    await col('transactions').insertMany(docs); return { inserted: docs.length };
  },
};

// Load a whole workbook: every sheet once, in dependency order, then match people across books.
// Everything the load writes is journalled, so the whole file can be undone later (undoLoad). The seed is not
// journalled: a seed starts from an empty database and is undone by seeding again.
const ORDER = ['roster', 'kra', 'slab', 'rates', 'products', 'appraisal', 'mo', 'bahubali', 'mf', 'campaigns', 'campaign_members', 'attendance', 'leads', 'newclients', 'sales', 'targets', 'notes', 'mosl_brokerage', 'bahubali_brokerage', 'holdings', 'transactions', 'rta_folio', 'rta_tx', 'rta_sip', 'rta_aum', 'rta_brok', 'ledger'];
// opt.dry: work everything out and report it, write nothing (used by `npm run sync:sheet` before --apply).
export async function importWorkbook(buf, fileName, user, opt = {}) {
  if (opt.dry && !isDry()) return dryRun(() => importWorkbook(buf, fileName, user, opt));
  const sheets = await readWorkbook(buf); const report = []; const ctx = {}; const loadId = uid();
  const found = []; for (const [name, rows] of Object.entries(sheets)) found.push({ name, rows, ...(await detectAny(name, rows)) });
  const run = async () => {
    let touchedAccounts = false; let touchedRows = false;
    for (const kind of ORDER) {
      for (const s of found.filter((x) => x.kind === kind)) {
        try {
          const res = FEED[kind] ? await FEED[kind](s.rows, s.map, ctx) : await IMPORT[kind](s.rows); report.push({ sheet: s.name, kind, rows: Math.max(0, s.rows.length - 1), ...res, status: 'Loaded' });
          const moved = num(res?.inserted) + num(res?.updated) + num(res?.tasks) + num(res?.tasksUpdated) > 0;
          if (['mo', 'bahubali', 'mf'].includes(kind) && moved) touchedAccounts = true; else if (moved) touchedRows = true;
        } catch (e) { report.push({ sheet: s.name, kind, status: 'Rejected', rows: Math.max(0, s.rows.length - 1), note: String(e.message || e) }); }
      }
    }
    if (opt.dry) return touchedAccounts ? { note: 'Clients would be matched again across the books' } : null;
    // people are matched again only when an account changed; new notes, sales, tasks and members are linked to their client
    if (touchedAccounts) return resolveIdentities();
    if (touchedRows) return { links: await linkByCode() };
    return null;
  };
  let identity = null; const keep = user && user.name !== 'Seed' && !opt.dry; let steps = 0;
  if (keep) { const { out: res, journal } = await journaled(run); identity = res; steps = await saveJournal(loadId, journal); } else identity = await run();
  if (ctx.rebuild && !opt.dry) ctx.holdings = await rebuildHoldings();
  for (const s of found.filter((x) => x.kind === 'skip' || x.kind === 'unknown')) report.push({ sheet: s.name, kind: s.kind, rows: Math.max(0, s.rows.length - 1), status: s.kind === 'skip' ? 'Skipped' : 'Not recognised', note: s.why || 'These columns are new to the uploader. Tell it once what each column is (Data > Uploader > Map the columns) and it will know this file from then on.' });
  for (const r of report) await col('data_loads').insert({ loadId, undo: keep && steps > 0 && r.status === 'Loaded', file: `${fileName} / ${r.sheet}`, kind: r.kind, label: LAYOUTS[r.kind]?.label || '', at: now(), rows: r.rows || 0, inserted: num(r.inserted) + num(r.tasks), updated: num(r.updated) + num(r.tasksUpdated), rejected: r.status === 'Rejected' ? r.rows || 0 : 0, status: r.status === 'Loaded' ? 'Loaded' : r.status === 'Rejected' ? 'Rejected' : 'Preview', periods: r.periods || [], note: [r.note, r.archived ? `${r.archived} rows without a live campaign were archived` : '', r.conflicts ? `${r.conflicts} rows were changed both in the app and in the sheet: the app's values were kept (${(r.clashes || []).slice(0, 5).join('; ')})` : ''].filter(Boolean).join(' · '), byName: user?.name || 'Seed' });
  if (keep) { const old = await col('data_loads').find({ undo: true }, { sort: '-at', skip: 60 }); const gone = [...new Set(old.map((o) => o.loadId))]; for (const id of gone) { await col('load_journal').removeMany({ loadId: id }); await col('data_loads').updateMany({ loadId: id }, { undo: false }); } }
  return { report, identity, loadId, holdings: ctx.holdings || null, dry: !!opt.dry };
}
// Undo one file: remove what it added, put back what it changed or replaced, then rebuild what is derived.
export async function undoLoad(loadId, user) {
  const rows = await col('data_loads').find({ loadId }); if (!rows.length) throw new Error('That load is not on record'); if (!rows.some((r) => r.undo)) throw new Error('This load can no longer be undone (only the latest loads keep their undo record)');
  // a later load that changed or replaced the same records has to be undone first, or the two would tangle
  const later = await col('data_loads').find({ undo: true, at: { $gt: rows[0].at }, loadId: { $ne: loadId }, status: 'Loaded' }, { sort: 'at' }); const kinds = new Set(rows.map((r) => r.kind)); const mine = await journalIds(loadId);
  for (const id of [...new Set(later.map((l) => l.loadId))]) { if (journalClash(mine, await journalIds(id, true))) throw new Error(`A later load changed some of the same records. Undo that one first: ${later.find((l) => l.loadId === id).file}`); }
  const done = await unjournaled(() => undoJournal(loadId)); await col('data_loads').updateMany({ loadId }, { status: 'Rolled back', undo: false, note: `Undone by ${user?.name || 'admin'} on ${now().slice(0, 16).replace('T', ' ')}: ${done.removed} rows removed, ${done.restored} put back as they were, ${done.putBack} restored` });
  if ([...kinds].some((k) => ['rta_tx', 'rta_aum', 'rta_folio'].includes(k))) await rebuildHoldings();
  return done;
}
// One file of any shape: a workbook, a CSV, a dBase file, or a zip of them (opened with the mailback password when it is locked).
export async function importFile(buf, fileName, user, opt = {}) {
  if (!(buf[0] === 0x50 && buf[1] === 0x4b) || /\.xlsx$/i.test(fileName) || isWorkbookZip(buf)) return { files: [{ name: fileName, ...(await importWorkbook(buf, fileName, user)) }] };
  const { unzip } = await import('./unzip.js'); const parts = await unzip(buf, opt.password || (await mailbackPassword())); const files = [];
  for (const p of parts) { if (!/\.(xlsx|xls|csv|txt|dbf|tsv)$/i.test(p.name)) { files.push({ name: p.name, report: [{ sheet: p.name, status: 'Skipped', note: 'Not a data file' }] }); continue; } try { files.push({ name: p.name, ...(await importWorkbook(p.data, `${fileName} / ${p.name}`, user)) }); } catch (e) { files.push({ name: p.name, report: [{ sheet: p.name, status: 'Rejected', note: String(e.message || e) }] }); } }
  return { files };
}
const isWorkbookZip = (buf) => buf.subarray(0, 4000).includes('[Content_Types].xml') || buf.subarray(0, 4000).includes('xl/');
async function mailbackPassword() { const v = (await getSetting('mailback'))?.zipPassword; if (!v) return ''; try { const { unseal } = await import('./vault.js'); return unseal(v); } catch { return ''; } }
export async function previewFile(buf, fileName, opt = {}) {
  if (!(buf[0] === 0x50 && buf[1] === 0x4b) || /\.xlsx$/i.test(fileName) || isWorkbookZip(buf)) return previewWorkbook(buf);
  const { unzip } = await import('./unzip.js'); const out = []; for (const p of await unzip(buf, opt.password || (await mailbackPassword()))) { if (!/\.(xlsx|xls|csv|txt|dbf|tsv)$/i.test(p.name)) continue; for (const s of await previewWorkbook(p.data)) out.push({ ...s, sheet: `${p.name} / ${s.sheet}`, part: p.name }); } return out;
}
// Preview without loading: what each sheet is recognised as, and for a sheet nobody has seen before, its columns.
export async function previewWorkbook(buf) {
  const sheets = await readWorkbook(buf); const out = [];
  for (const [name, rows] of Object.entries(sheets)) { const d = await detectAny(name, rows); const head = (rows.find((r) => r.filter((c) => clean(c)).length >= 3) || []).map(clean).filter(Boolean); out.push({ sheet: name, rows: Math.max(0, rows.length - 1), ...d, label: LAYOUTS[d.kind]?.label || '', headers: head.slice(0, d.kind === 'unknown' ? 80 : 12), sample: d.kind === 'unknown' ? rows.slice(rows.findIndex((r) => r.filter((c) => clean(c)).length >= 3) + 1).slice(0, 2).map((r) => r.slice(0, 80).map((c) => String(c ?? '').slice(0, 30))) : undefined }); }
  return out;
}
// Teach the uploader a new file shape: which column is which. Saved against the file's set of column names.
export async function mapColumns(buf, sheet, kind, map, part) {
  let data = buf; if (part) { const { unzip } = await import('./unzip.js'); data = (await unzip(buf, await mailbackPassword())).find((p) => p.name === part)?.data; if (!data) throw new Error('That file is not in the archive'); }
  const sheets = await readWorkbook(data); const rows = sheets[sheet] || Object.values(sheets)[0]; if (!rows) throw new Error('Sheet not found'); await saveMap(rows, kind, map); return true;
}
export const MAP_TARGETS = FEED_KINDS.map((k) => ({ kind: k, label: LAYOUTS[k].label, need: LAYOUTS[k].need, any: LAYOUTS[k].any || [], fields: Object.keys(LAYOUTS[k].fields) }));
export { uid };

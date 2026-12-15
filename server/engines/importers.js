// Importers: read the firm's workbooks and files exactly as they are, recognise each sheet by its headers,
// and load it once. Used by `npm run seed` and by the in-app uploader.
import { Worker } from 'node:worker_threads';
import { col, getSetting, setSetting, journaled, saveJournal, undoJournal, unjournaled, journalIds, journalClash } from '../db.js';
import { DEFAULT_RULES, deepMerge } from '../../shared/rules.js';
import { num, anyToIsoDate, normPan, normMobile, normEmail, normName, titleCase, uid, now, today } from '../../shared/util.js';
import { resolveIdentities } from './identity.js';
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

const ROLE_ACCESS = { 'equity advisor': 'advisor', 'mutual fund advisor': 'advisor', 'reactivation desk': 'desk', 'sub-broker': 'associate' };
const IMPORT = {
  async roster(rows) {
    const t = table(rows, SIGNATURES.roster); const emps = col('employees'); let n = 0, u = 0;
    for (const r of t.body) {
      const code = t.g(r, 'advisor').toLowerCase(); if (!code) continue;
      const type = /sub/i.test(t.g(r, 'type')) || /^sb/.test(code) ? 'Associate' : 'Employee';
      let job = lc(t.g(r, 'role'));
      if (!job) job = type === 'Associate' ? 'sub-broker' : /^(rd|mo)\d/.test(code) ? 'reactivation desk' : 'other';
      const doc = { code, name: titleCase(t.g(r, 'name')), email: normEmail(t.g(r, 'email')), job, type, salary: num(t.raw(r, 'salary')), access: /yes/i.test(t.g(r, 'admin')) ? 'head' : (ROLE_ACCESS[job] || 'ops'), status: 'Active', aliases: t.g(r, 'aliases').split(/[,;]/).map((s) => s.trim()).filter(Boolean), loginEnabled: false };
      const ex = await emps.findOne({ code });
      if (ex) { await emps.update(ex._id, doc); u++; } else { await emps.insert(doc); n++; }
    }
    return { inserted: n, updated: u };
  },
  async accounts(rows, book, sig) {
    const t = table(rows, sig); const acc = col('accounts'); const docs = []; const sets = []; let u = 0;
    const existing = new Map((await acc.find({ book })).map((a) => [a.code, a]));
    // code aliases: an old or alternate code written on a client row resolves to the one person on the roster
    const alias = new Map(); for (const e of await col('employees').find({})) for (const a of e.aliases || []) if (/^[a-z]{2}\d+$/i.test(a)) alias.set(String(a).toLowerCase(), e.code);
    const canon = (c) => alias.get(c) || c;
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
      const ex = existing.get(d.code);
      if (ex) { sets.push([ex._id, d]); u++; } else docs.push(d);
    }
    await acc.insertMany(docs); await acc.bulkSet(sets);
    return { inserted: docs.length, updated: u };
  },
  mo: (rows) => IMPORT.accounts(rows, 'MO', SIGNATURES.mo),
  bahubali: (rows) => IMPORT.accounts(rows, 'BAH', SIGNATURES.bahubali),
  mf: (rows) => IMPORT.accounts(rows, 'MF', SIGNATURES.mf),
  async campaigns(rows) {
    const t = table(rows, SIGNATURES.campaigns); let n = 0;
    for (const r of t.body) { const code = t.g(r, 'campaign id'); if (!code || await col('campaigns').findOne({ code })) continue; await col('campaigns').insert({ code, name: t.g(r, 'name'), status: t.g(r, 'status') || 'Active', createdBy: t.g(r, 'created by'), startedOn: anyToIsoDate(t.raw(r, 'created on')), channel: 'Call' }); n++; }
    return { inserted: n };
  },
  async campaign_members(rows) {
    const t = table(rows, SIGNATURES.campaign_members);
    const camp = new Map((await col('campaigns').find({})).map((c) => [c.code, c._id]));
    const seen = new Set((await col('campaign_members').find({})).map((m) => `${m.campaignId}|${m.clientCode}`));
    const docs = []; const orphans = [];
    for (const r of t.body) {
      const cid = camp.get(t.g(r, 'campaign id')); const code = t.g(r, 'client code').replace(/\.0$/, '');
      const d = { campaignCode: t.g(r, 'campaign id'), clientCode: code, clientName: t.g(r, 'client name'), advisorId: t.g(r, 'advisor id').toLowerCase(), outcome: t.g(r, 'outcome') || 'Pending', note: t.g(r, 'note'), updatedBy: t.g(r, 'updated by'), updatedOn: anyToIsoDate(t.raw(r, 'updated on'), true) };
      if (!cid) { orphans.push(d); continue; }
      const key = `${cid}|${code}`; if (seen.has(key)) continue; seen.add(key);
      docs.push({ ...d, campaignId: cid });
    }
    await col('campaign_members').insertMany(docs);
    if (orphans.length && !(await col('archive_rows').count({ kind: 'campaign_members_without_campaign' }))) await col('archive_rows').insertMany(orphans.map((o) => ({ kind: 'campaign_members_without_campaign', data: o })));
    return { inserted: docs.length, archived: orphans.length };
  },
  async attendance(rows) {
    const t = table(rows, SIGNATURES.attendance); const docs = [];
    const seen = new Set((await col('attendance').find({})).map((a) => `${a.employeeCode}|${a.date}|${a.in}`));
    const hm = (v) => { const s = anyToIsoDate(v, true); return s.length > 10 ? s.slice(11, 16) : ''; };
    for (const r of t.body) {
      const d = { date: anyToIsoDate(t.raw(r, 'date')), employeeCode: t.g(r, 'advisor id').toLowerCase(), in: hm(t.raw(r, 'check-in')), out: hm(t.raw(r, 'check-out')), status: t.g(r, 'status') || 'Present', inLoc: t.g(r, 'check-in location'), outLoc: t.g(r, 'check-out location'), remark: t.g(r, 'remark') };
      const key = `${d.employeeCode}|${d.date}|${d.in}`; if (!d.date || seen.has(key)) continue; seen.add(key); docs.push(d);
    }
    await col('attendance').insertMany(docs); return { inserted: docs.length };
  },
  async leads(rows) {
    const t = table(rows, SIGNATURES.leads); const docs = [];
    const seen = new Set((await col('leads').find({})).map((l) => l.sourceId));
    for (const r of t.body) {
      const id = t.g(r, 'lead id'); if (!id || seen.has(id)) continue; seen.add(id);
      docs.push({ sourceId: id, createdOn: anyToIsoDate(t.raw(r, 'created on')), ownerId: t.g(r, 'owner id').toLowerCase(), name: titleCase(t.g(r, 'name')), mobile: normMobile(t.raw(r, 'mobile')), email: normEmail(t.g(r, 'email')), source: t.g(r, 'source') || 'Other', interest: t.g(r, 'interest'), status: t.g(r, 'status') || 'New', clientCode: t.g(r, 'client code'), remarks: t.g(r, 'remarks') });
    }
    await col('leads').insertMany(docs); return { inserted: docs.length };
  },
  async newclients(rows) {
    const t = table(rows, SIGNATURES.newclients); const docs = [];
    const seen = new Set((await col('onboarding').find({})).map((l) => l.sourceId));
    for (const r of t.body) {
      const id = t.g(r, 'record id'); if (!id || seen.has(id)) continue; seen.add(id);
      docs.push({ sourceId: id, openedOn: anyToIsoDate(t.raw(r, 'date of opening')) || anyToIsoDate(t.raw(r, 'declared on')), clientCode: t.g(r, 'client code'), clientName: titleCase(t.g(r, 'client name')), pan: normPan(t.g(r, 'pan')), platform: t.g(r, 'platform'), advisorId: t.g(r, 'advisor id').toLowerCase(), acquirerId: t.g(r, 'acquirer id').toLowerCase(), ownerId: t.g(r, 'advisor id').toLowerCase(), leadSource: t.g(r, 'lead source'), referredBy: t.g(r, 'referred by'), remarks: t.g(r, 'remarks'), stage: ({ pending: 'Pending', done: 'Done', approved: 'Done', completed: 'Done', dropped: 'Dropped', rejected: 'Dropped' })[lc(t.g(r, 'status'))] || 'Pending' });
    }
    await col('onboarding').insertMany(docs); return { inserted: docs.length };
  },
  async sales(rows) {
    const t = table(rows, SIGNATURES.sales); const docs = [];
    const seen = new Set((await col('sales').find({})).map((l) => l.saleId));
    for (const r of t.body) {
      const id = t.g(r, 'sale id'); if (!id || seen.has(id)) continue; seen.add(id);
      docs.push({ saleId: id, declaredOn: anyToIsoDate(t.raw(r, 'declared on'), true), clientCode: t.g(r, 'client code'), clientName: t.g(r, 'client name'), advisorId: t.g(r, 'advisor id').toLowerCase(), relationship: t.g(r, 'relationship'), platform: t.g(r, 'platform'), assetClass: t.g(r, 'asset class'), subcategory: t.g(r, 'subcategory'), mode: t.g(r, 'mode'), product: t.g(r, 'scheme/product') || t.g(r, 'scheme / product'), amount: num(t.raw(r, 'amount')), frequency: t.g(r, 'frequency'), annualised: num(t.raw(r, 'annualised value')), investDate: anyToIsoDate(t.raw(r, 'investment date')), newClient: t.g(r, 'new client'), folio: t.g(r, 'folio / account no') || t.g(r, 'folio'), newMoney: num(t.raw(r, 'new money')), newSip: num(t.raw(r, 'new sip')), remarks: t.g(r, 'remarks'), status: t.g(r, 'status') || 'Pending', suggestedPct: num(t.raw(r, 'suggested %')), finalPct: t.g(r, 'final %') === '' ? null : num(t.raw(r, 'final %')), baseType: t.g(r, 'base type'), incentiveBase: num(t.raw(r, 'incentive base')), incentiveAmount: num(t.raw(r, 'incentive amount')), netRevenue: num(t.raw(r, 'net revenue')), approvalNote: t.g(r, 'approval note'), approvedBy: t.g(r, 'approved by'), approvedOn: anyToIsoDate(t.raw(r, 'approved on'), true) });
    }
    await col('sales').insertMany(docs); return { inserted: docs.length };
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
    const t = table(rows, SIGNATURES.notes); const notes = []; const tasks = [];
    const seenN = new Set((await col('notes').find({})).map((x) => x.entryId)); const seenT = new Set((await col('tasks').find({})).map((x) => x.entryId));
    for (const r of t.body) {
      const entryId = t.g(r, 'entry id') || `${t.g(r, 'timestamp')}|${t.g(r, 'author id')}|${t.g(r, 'note').slice(0, 30)}`;
      const at = anyToIsoDate(t.raw(r, 'timestamp'), true); const text = t.g(r, 'note'); if (!text && !t.g(r, 'type')) continue;
      const code = t.g(r, 'client code').replace(/\.0$/, '');
      if (/^(yes|true|1)$/i.test(t.g(r, 'is task'))) {
        if (seenT.has(entryId)) continue; seenT.add(entryId);
        tasks.push({ entryId, title: text.slice(0, 140) || 'Task', detail: text.length > 140 ? text : '', ownerId: (t.g(r, 'assignee id') || t.g(r, 'author id')).toLowerCase(), byId: t.g(r, 'author id').toLowerCase(), status: ({ open: 'Open', done: 'Done', 'in progress': 'In progress' })[lc(t.g(r, 'status'))] || 'Open', due: anyToIsoDate(t.raw(r, 'due')), priority: titleCase(t.g(r, 'priority')) || 'Normal', clientCode: code, source: 'CRM sheet', createdAt: at ? `${at}+05:30` : now() });
      } else {
        if (seenN.has(entryId)) continue; seenN.add(entryId);
        notes.push({ entryId, at, type: t.g(r, 'type') || 'Note', clientCode: code, authorId: t.g(r, 'author id').toLowerCase(), note: text, channel: t.g(r, 'channel') });
      }
    }
    await col('notes').insertMany(notes); await col('tasks').insertMany(tasks);
    return { inserted: notes.length, tasks: tasks.length };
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
export async function importWorkbook(buf, fileName, user) {
  const sheets = await readWorkbook(buf); const report = []; const ctx = {}; const loadId = uid();
  const found = []; for (const [name, rows] of Object.entries(sheets)) found.push({ name, rows, ...(await detectAny(name, rows)) });
  const run = async () => {
    let touchedAccounts = false;
    for (const kind of ORDER) {
      for (const s of found.filter((x) => x.kind === kind)) {
        try { const res = FEED[kind] ? await FEED[kind](s.rows, s.map, ctx) : await IMPORT[kind](s.rows); report.push({ sheet: s.name, kind, rows: Math.max(0, s.rows.length - 1), ...res, status: 'Loaded' }); if (['mo', 'bahubali', 'mf'].includes(kind)) touchedAccounts = true; }
        catch (e) { report.push({ sheet: s.name, kind, status: 'Rejected', rows: Math.max(0, s.rows.length - 1), note: String(e.message || e) }); }
      }
    }
    return touchedAccounts ? resolveIdentities() : null;
  };
  let identity = null; const keep = user && user.name !== 'Seed'; let steps = 0;
  if (keep) { const { out, journal } = await journaled(run); identity = out; steps = await saveJournal(loadId, journal); } else identity = await run();
  if (ctx.rebuild) ctx.holdings = await rebuildHoldings();
  for (const s of found.filter((x) => x.kind === 'skip' || x.kind === 'unknown')) report.push({ sheet: s.name, kind: s.kind, rows: Math.max(0, s.rows.length - 1), status: s.kind === 'skip' ? 'Skipped' : 'Not recognised', note: s.why || 'These columns are new to the uploader. Tell it once what each column is (Data > Uploader > Map the columns) and it will know this file from then on.' });
  for (const r of report) await col('data_loads').insert({ loadId, undo: keep && steps > 0 && r.status === 'Loaded', file: `${fileName} / ${r.sheet}`, kind: r.kind, label: LAYOUTS[r.kind]?.label || '', at: now(), rows: r.rows || 0, inserted: r.inserted || 0, updated: r.updated || 0, rejected: r.status === 'Rejected' ? r.rows || 0 : 0, status: r.status === 'Loaded' ? 'Loaded' : r.status === 'Rejected' ? 'Rejected' : 'Preview', periods: r.periods || [], note: r.note || (r.archived ? `${r.archived} rows without a live campaign were archived` : ''), byName: user?.name || 'Seed' });
  if (keep) { const old = await col('data_loads').find({ undo: true }, { sort: '-at', skip: 60 }); const gone = [...new Set(old.map((o) => o.loadId))]; for (const id of gone) { await col('load_journal').removeMany({ loadId: id }); await col('data_loads').updateMany({ loadId: id }, { undo: false }); } }
  return { report, identity, loadId, holdings: ctx.holdings || null };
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

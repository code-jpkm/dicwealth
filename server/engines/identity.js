// One person, once. Accounts from every book are matched into clients:
// PAN, then mobile with name, then email with name. Near matches go to a review queue. Families are built after.
import { col } from '../db.js';
import { normName, uniq, today, daysBetween } from '../../shared/util.js';

// the fields of `doc` that differ from `ex` (null when nothing changed): a load that changes nothing writes nothing
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const changedOf = (ex, doc) => { const p = {}; for (const [k, v] of Object.entries(doc)) if (!same(ex[k], v)) p[k] = v; return Object.keys(p).length ? p : null; };
class UF { constructor() { this.p = new Map(); } find(x) { let r = x; while (this.p.has(r) && this.p.get(r) !== r) r = this.p.get(r); let c = x; while (this.p.has(c) && this.p.get(c) !== r) { const n = this.p.get(c); this.p.set(c, r); c = n; } if (!this.p.has(x)) this.p.set(x, r); return r; } union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra, rb); } }
const BOOK_RANK = { MF: 3, MO: 2, BAH: 1 };
const best = (accs, f) => { let v = ''; let rank = -1; for (const a of accs) { const x = f(a); if (x && BOOK_RANK[a.book] > rank) { v = x; rank = BOOK_RANK[a.book]; } } return v; };
const SHARED_LIMIT = 6; // a contact used by more people than this is a staff or office contact, not a family link

export async function resolveIdentities() {
  const accounts = await col('accounts').find({});
  const uf = new UF(); const byPan = new Map(); const byMn = new Map(); const byEn = new Map();
  for (const a of accounts) {
    uf.find(a._id); const nm = normName(a.name);
    if (a.pan) { if (byPan.has(a.pan)) uf.union(a._id, byPan.get(a.pan)); else byPan.set(a.pan, a._id); }
    if (a.mobile && nm) { const k = `${a.mobile}|${nm}`; if (byMn.has(k)) uf.union(a._id, byMn.get(k)); else byMn.set(k, a._id); }
    if (a.email && nm) { const k = `${a.email}|${nm}`; if (byEn.has(k)) uf.union(a._id, byEn.get(k)); else byEn.set(k, a._id); }
  }
  // a group may never hold two different PANs: split back if a name+mobile rule joined two PAN holders
  const groups = new Map();
  for (const a of accounts) { const r = uf.find(a._id); (groups.get(r) || groups.set(r, []).get(r)).push(a); }
  const finalGroups = [];
  for (const g of groups.values()) {
    const pans = uniq(g.map((a) => a.pan).filter(Boolean));
    if (pans.length <= 1) { finalGroups.push(g); continue; }
    for (const p of pans) finalGroups.push(g.filter((a) => a.pan === p));
    const rest = g.filter((a) => !a.pan);
    if (rest.length) finalGroups.push(rest);
  }
  const existing = await col('clients').find({});
  const byKey = new Map(existing.map((c) => [c.key, c])); const byId = new Map(existing.map((c) => [c._id, c]));
  const inserts = []; const sets = []; const accSets = []; const used = new Set(); const t = today();
  const keyOf = (g) => { const pan = g.find((a) => a.pan)?.pan; if (pan) return `pan:${pan}`; const m = g.find((a) => a.mobile && normName(a.name)); if (m) return `mn:${m.mobile}|${normName(m.name)}`; const e = g.find((a) => a.email && normName(a.name)); if (e) return `en:${e.email}|${normName(e.name)}`; const f = [...g].sort((x, y) => `${x.book}:${x.code}`.localeCompare(`${y.book}:${y.code}`))[0]; return `acc:${f.book}:${f.code}`; };
  for (const g of finalGroups) {
    const key = keyOf(g);
    const eq = g.filter((a) => a.book !== 'MF'); const mf = g.filter((a) => a.book === 'MF');
    const top = [...g].sort((x, y) => (y.aum || 0) - (x.aum || 0));
    const lastTrade = eq.map((a) => a.lastTrade).filter(Boolean).sort().pop() || '';
    const aumEquity = eq.reduce((s, a) => s + (a.aum || 0), 0); const aumDist = eq.reduce((s, a) => s + (a.distributionAum || 0), 0); const aumMf = mf.reduce((s, a) => s + (a.aum || 0), 0);
    const sipMonthly = mf.reduce((s, a) => s + (a.sipMonthly || 0), 0);
    const owners = uniq(g.flatMap((a) => [a.advisorId, a.acquirerId]).filter(Boolean));
    const active = aumMf > 0 || sipMonthly > 0 || (lastTrade && daysBetween(lastTrade, t) <= 365);
    const doc = {
      key, name: best(g, (a) => a.name), pan: best(g, (a) => a.pan), mobile: best(g, (a) => a.mobile), email: best(g, (a) => a.email), dob: best(g, (a) => a.dob), address: best(g, (a) => a.address), pincode: best(g, (a) => a.pincode),
      city: /kolkata/i.test(best(g, (a) => a.address)) ? 'Kolkata' : /durgapur/i.test(best(g, (a) => a.address) + best(g, (a) => a.branch || '')) ? 'Durgapur' : '',
      advisorId: top.find((a) => a.advisorId)?.advisorId || '', acquirerId: top.find((a) => a.acquirerId)?.acquirerId || '', owners,
      advisors: Object.fromEntries(g.filter((a) => a.advisorId).map((a) => [a.book, a.advisorId])), familyCode: eq.find((a) => a.familyCode)?.familyCode || '',
      books: uniq(g.map((a) => a.book)).sort(), codes: g.map((a) => a.code), aumEquity, aumDistribution: aumDist, aumMf, aumTotal: aumEquity + aumDist + aumMf, investedMf: mf.reduce((s, a) => s + (a.invested || 0), 0), sipMonthly, sipCount: mf.reduce((s, a) => s + (a.sipCount || 0), 0), lastTrade, status: active ? 'Active' : 'Dormant',
    };
    const counts = {}; for (const a of g) if (a.clientId && byId.has(a.clientId) && !used.has(a.clientId)) counts[a.clientId] = (counts[a.clientId] || 0) + 1;
    let ex = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0]; ex = ex ? byId.get(ex) : (byKey.get(key) && !used.has(byKey.get(key)._id) ? byKey.get(key) : null);
    let id;
    if (ex) { id = ex._id; const patch = changedOf(ex, doc); if (patch) sets.push([id, patch]); } else { id = `c_${inserts.length.toString(36)}${Math.random().toString(36).slice(2, 9)}`; inserts.push({ _id: id, ...doc, lang: 'en', tier: 'Bronze', consent: {}, profile: {} }); }
    used.add(id);
    for (const a of g) if (a.clientId !== id) accSets.push([a._id, { clientId: id }]);
  }
  await col('clients').insertMany(inserts); await col('clients').bulkSet(sets); await col('accounts').bulkSet(accSets);
  // clients that no longer hold any account (merged away)
  const stale = existing.filter((c) => c.key && !used.has(c._id));
  for (const c of stale) await col('clients').remove(c._id);
  const review = await buildReviewQueue(); const fam = await buildHouseholds(); const links = await linkByCode();
  return { accounts: accounts.length, clients: finalGroups.length, created: inserts.length, updated: sets.length, merged: stale.length, review, ...fam, links };
}

// Near matches a person should look at: same mobile with a close name, or same name and date of birth, held as two people.
async function buildReviewQueue() {
  const clients = await col('clients').find({}); const pairs = new Map();
  const add = (a, b, score, reason) => { if (a._id === b._id) return; const k = [a._id, b._id].sort().join('|'); if (!pairs.has(k)) pairs.set(k, { pairKey: k, aId: a._id, bId: b._id, aName: a.name, bName: b.name, score, reason, status: 'Review' }); };
  const close = (x, y) => { const a = normName(x).split(' '), b = normName(y).split(' '); const common = a.filter((w) => w.length > 1 && b.includes(w)).length; return common >= Math.min(a.length, b.length) && common >= 1; };
  const byMobile = new Map(); const byNd = new Map();
  for (const c of clients) { if (c.mobile) (byMobile.get(c.mobile) || byMobile.set(c.mobile, []).get(c.mobile)).push(c); if (c.dob && c.name) { const k = `${normName(c.name)}|${c.dob}`; (byNd.get(k) || byNd.set(k, []).get(k)).push(c); } }
  for (const g of byMobile.values()) if (g.length > 1 && g.length <= SHARED_LIMIT) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (close(g[i].name, g[j].name) && !(g[i].pan && g[j].pan)) add(g[i], g[j], 0.8, 'Same mobile, close name');
  for (const g of byNd.values()) if (g.length > 1) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (!(g[i].pan && g[j].pan)) add(g[i], g[j], 0.85, 'Same name and date of birth');
  const have = new Set((await col('match_queue').find({})).map((m) => m.pairKey));
  const fresh = [...pairs.values()].filter((p) => !have.has(p.pairKey));
  await col('match_queue').insertMany(fresh);
  return pairs.size;
}

// Families: broker family codes, a mobile or email shared by a few people, and the same full address.
export async function buildHouseholds() {
  const clients = await col('clients').find({}); const accounts = await col('accounts').find({});
  const uf = new UF(); const first = new Map();
  const link = (k, id) => { if (first.has(k)) uf.union(id, first.get(k)); else first.set(k, id); };
  const cnt = (f) => { const m = new Map(); for (const c of clients) { const v = f(c); if (v) m.set(v, (m.get(v) || 0) + 1); } return m; };
  const mob = cnt((c) => c.mobile), em = cnt((c) => c.email); const addrKey = (c) => { const a = String(c.address || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return a.length >= 30 ? a : ''; }; const ad = cnt(addrKey);
  for (const c of clients) {
    uf.find(c._id);
    if (c.mobile && mob.get(c.mobile) > 1 && mob.get(c.mobile) <= SHARED_LIMIT) link(`m:${c.mobile}`, c._id);
    if (c.email && em.get(c.email) > 1 && em.get(c.email) <= SHARED_LIMIT) link(`e:${c.email}`, c._id);
    const a = addrKey(c); if (a && ad.get(a) > 1 && ad.get(a) <= SHARED_LIMIT) link(`a:${a}`, c._id);
  }
  const famCount = new Map(); for (const a of accounts) if (a.familyCode && a.book !== 'MF') { const k = `${a.book}:${a.familyCode}`; famCount.set(k, (famCount.get(k) || 0) + 1); }
  for (const a of accounts) if (a.familyCode && a.clientId && a.book !== 'MF' && famCount.get(`${a.book}:${a.familyCode}`) > 1 && famCount.get(`${a.book}:${a.familyCode}`) <= 25) link(`f:${a.book}:${a.familyCode}`, a.clientId);
  const groups = new Map(); for (const c of clients) { const r = uf.find(c._id); (groups.get(r) || groups.set(r, []).get(r)).push(c); }
  const hh = []; const sets = [];
  for (const g of groups.values()) {
    if (g.length < 2) { if (g[0].householdId) sets.push([g[0]._id, { householdId: '' }]); continue; }
    const head = [...g].sort((x, y) => (y.aumTotal || 0) - (x.aumTotal || 0))[0]; const id = `h_${head._id.slice(2)}`;
    hh.push({ _id: id, name: `${head.name} family`, headName: head.name, headId: head._id, members: g.length, aumTotal: g.reduce((s, c) => s + (c.aumTotal || 0), 0), advisorId: head.advisorId, familyCode: head.familyCode || '' });
    for (const c of g) if (c.householdId !== id) sets.push([c._id, { householdId: id }]);
  }
  const had = new Map((await col('households').find({})).map((h) => [h._id, h])); const keep = new Set(hh.map((h) => h._id)); const fresh = []; const hhSets = [];
  for (const h of hh) { const ex = had.get(h._id); if (!ex) fresh.push(h); else { const p = changedOf(ex, h); if (p) hhSets.push([h._id, p]); } }
  for (const id of had.keys()) if (!keep.has(id)) await col('households').remove(id);
  await col('households').insertMany(fresh); await col('households').bulkSet(hhSets); await col('clients').bulkSet(sets);
  return { households: hh.length, inHouseholds: hh.reduce((s, h) => s + h.members, 0) };
}

// Rows that came with a client code (notes, tasks, sales, campaign members, leads, cases, brokerage) get the person's id.
export async function linkByCode() {
  const accounts = await col('accounts').find({}); const byCode = new Map();
  for (const a of accounts) { byCode.set(String(a.code).toUpperCase(), a); }
  let n = 0;
  for (const name of ['notes', 'tasks', 'sales', 'campaign_members', 'onboarding', 'leads', 'profitability']) {
    const rows = await col(name).find({}); const sets = [];
    for (const r of rows) { if (!r.clientCode) continue; const a = byCode.get(String(r.clientCode).toUpperCase()); if (a?.clientId && r.clientId !== a.clientId) sets.push([r._id, { clientId: a.clientId }]); }
    await col(name).bulkSet(sets); n += sets.length;
  }
  // last contact from the interaction history
  const last = new Map(); for (const nt of await col('notes').find({})) if (nt.clientId && nt.at && (!last.has(nt.clientId) || last.get(nt.clientId) < nt.at)) last.set(nt.clientId, nt.at);
  const lc = new Map((await col('clients').find({}, { fields: { lastContact: 1 } })).map((c) => [c._id, c.lastContact || '']));
  await col('clients').bulkSet([...last].filter(([id, at]) => lc.has(id) && lc.get(id) !== at.slice(0, 10)).map(([id, at]) => [id, { lastContact: at.slice(0, 10) }]));
  return n;
}
export async function mergeClients(keepId, dropId, user) {
  const keep = await col('clients').get(keepId); const drop = await col('clients').get(dropId); if (!keep || !drop) throw new Error('Record not found');
  if (keep.pan && drop.pan && keep.pan !== drop.pan) throw new Error('Two different PANs cannot be one person');
  await col('accounts').updateMany({ clientId: dropId }, { clientId: keepId });
  for (const name of ['notes', 'tasks', 'sales', 'campaign_members', 'onboarding', 'tickets', 'messages', 'calls', 'goals', 'holdings', 'transactions', 'sips', 'orders', 'documents', 'alerts', 'meetings', 'visits', 'opportunities']) await col(name).updateMany({ clientId: dropId }, { clientId: keepId });
  const accs = await col('accounts').find({ clientId: keepId });
  const sumBy = (f) => accs.filter(f).reduce((s, a) => s + (a.aum || 0), 0);
  await col('clients').update(keepId, { pan: keep.pan || drop.pan, mobile: keep.mobile || drop.mobile, email: keep.email || drop.email, dob: keep.dob || drop.dob, books: uniq(accs.map((a) => a.book)).sort(), codes: accs.map((a) => a.code), owners: uniq([...(keep.owners || []), ...(drop.owners || [])]), aumMf: sumBy((a) => a.book === 'MF'), aumEquity: sumBy((a) => a.book !== 'MF'), aumTotal: (keep.aumTotal || 0) + (drop.aumTotal || 0), sipMonthly: (keep.sipMonthly || 0) + (drop.sipMonthly || 0), sipCount: (keep.sipCount || 0) + (drop.sipCount || 0), mergedFrom: [...(keep.mergedFrom || []), drop.key] });
  await col('clients').remove(dropId);
  await col('audit').insert({ at: new Date().toISOString(), userId: user?._id || 'system', userName: user?.name || 'System', action: 'merge', entity: 'clients', refId: keepId, detail: `merged ${drop.key} into ${keep.key}` });
  return col('clients').get(keepId);
}

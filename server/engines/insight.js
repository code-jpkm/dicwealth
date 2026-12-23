// Scores, tiers, segments, data quality, targets, scorecards, present value, cost views, reconciliation.
import { col, getSetting, setSetting } from '../db.js';
import { getRules, computePeriod, periodsWithData } from './incentive.js';
import { round2, sum, num, today, now, daysBetween, addDays, isoDate, groupBy, clamp } from '../../shared/util.js';

const pctRank = (values) => { const s = [...values].sort((a, b) => a - b); return (v) => { if (v <= 0) return 0; let lo = 0, hi = s.length; while (lo < hi) { const m = (lo + hi) >> 1; if (s[m] < v) lo = m + 1; else hi = m; } return lo / s.length; }; };
const PROFILE_FIELDS = ['spouse', 'children', 'occupation', 'incomePattern', 'home', 'loans', 'insurance', 'heldElsewhere', 'riskReaction', 'typicalTicket', 'preferredChannel', 'preferredTime', 'festivals', 'source', 'otherAdvisers'];

export async function scoreClients() {
  const rules = await getRules(); const clients = await col('clients').find({}); const t = today();
  const periods = await periodsWithData(); const last = periods[periods.length - 1];
  const prof = last ? await col('profitability').find({ period: last }) : []; const earned = {};
  for (const p of prof) if (p.clientId) earned[p.clientId] = (earned[p.clientId] || 0) + num(p.earned);
  const hh = Object.fromEntries((await col('households').find({})).map((h) => [h._id, h.members])); const refs = {};
  for (const r of await col('referrals').find({})) if (r.referrerClientId) refs[r.referrerClientId] = (refs[r.referrerClientId] || 0) + 1;
  const rev = (c) => (earned[c._id] || 0) * 12 + num(c.aumMf) * rules.kra.pv.trail;
  const pot = (c) => { const gaps = (c.aumEquity > 0 && !c.aumMf ? 1 : 0) + (c.aumMf > 0 && !c.aumEquity ? 1 : 0); const age = c.dob ? clamp((new Date(t) - new Date(c.dob)) / 31557600000, 18, 90) : 50; return num(c.aumTotal) * (1 + 0.25 * gaps) * (age < 45 ? 1.2 : age > 65 ? 0.8 : 1) + num(c.sipMonthly) * 60; };
  const ref = (c) => (refs[c._id] || 0) * 3 + Math.max(0, (hh[c.householdId] || 1) - 1);
  const rR = pctRank(clients.map(rev)), rP = pctRank(clients.map(pot)), rF = pctRank(clients.map(ref)); const W = rules.tiers.weights; const sets = [];
  for (const c of clients) {
    const score = W.revenue * rR(rev(c)) + W.potential * rP(pot(c)) + W.reference * rF(ref(c));
    const tier = num(c.aumTotal) <= 0 && !earned[c._id] ? 'Bronze' : rules.tiers.cut.find(([, lo]) => score >= lo)[0];
    const since = c.lastContact ? daysBetween(c.lastContact, t) : 9999; const reasons = []; let churn = 0; let sipStop = 0;
    if (c.aumMf > 0) { churn = 0.12; if (!c.sipMonthly) { churn += 0.18; reasons.push('No running SIP'); } if (since > 180) { churn += 0.2; reasons.push(since > 9000 ? 'Never contacted on record' : `No contact for ${since} days`); } if (c.aumMf < 100000) { churn += 0.1; reasons.push('Small balance'); } if (!c.advisorId) { churn += 0.12; reasons.push('No relationship manager'); } if (c.householdId) churn -= 0.06; if (c.books?.length > 1) churn -= 0.06; }
    if (c.sipMonthly > 0) { sipStop = 0.08 + (since > 180 ? 0.15 : 0) + (c.sipCount === 1 ? 0.1 : 0) + (num(c.sipMisses) ? 0.3 : 0); }
    const months = c.lastTrade ? daysBetween(c.lastTrade, t) / 30.4 : null; const dormancy = c.books?.some((b) => b !== 'MF') ? (months == null ? 'No trade on record' : months <= 1 ? 'Active (1 month)' : months <= 6 ? '1 to 6 months' : months <= 12 ? '6 to 12 months' : months <= 24 ? '12 to 24 months' : 'Over 24 months') : '';
    const pf = c.profile || {}; const basics = ['pan', 'mobile', 'email', 'dob', 'address', 'riskProfile', 'lang'].filter((k) => c[k]).length; const deep = PROFILE_FIELDS.filter((k) => pf[k]).length;
    const opps = { firstSip: c.aumEquity > 0 && !c.aumMf ? clamp(0.3 + rP(pot(c)) * 0.6, 0, 1) : 0, topUp: c.sipMonthly > 0 ? clamp(0.25 + rR(rev(c)) * 0.5, 0, 1) : 0, pms: c.aumTotal >= 5e6 ? clamp(0.4 + (c.aumTotal - 5e6) / 5e7, 0, 0.95) : 0, demat: c.aumMf >= 5e5 && !c.aumEquity && !(c.books || []).some((b) => b !== 'MF') ? 0.5 : 0 };
    const rhythm = rules.tiers.contactDays[tier]; const nextContact = c.lastContact ? isoDate(addDays(c.lastContact, rhythm)) : t;
    sets.push([c._id, { valueScore: Math.round(score * 100), tier, revenueAnnual: round2(rev(c)), churnRisk: round2(clamp(churn, 0, 0.95)), sipStopRisk: round2(clamp(sipStop, 0, 0.95)), riskReasons: reasons.slice(0, 3), dormancy, profilePct: round2((basics + deep) / (7 + PROFILE_FIELDS.length)), opps, nextContact }]);
  }
  await col('clients').bulkSet(sets); return sets.length;
}

export async function refreshSegments() {
  const segs = await col('segments').find({}); let n = 0;
  for (const s of segs) { if (s.kind !== 'Rule' || !s.rule) continue; await col('segments').update(s._id, { count: await col('clients').count(s.rule), refreshedAt: now() }); n++; }
  return n;
}
// Segment discovery: groups of similar clients that rule-based segments miss (k-means on a few behaviour measures).
export async function discoverSegments(k = 6) {
  const clients = (await col('clients').find({})).filter((c) => c.aumTotal > 0); if (clients.length < k * 5) return [];
  const t = today(); const f = (c) => [Math.log10(1 + num(c.aumTotal)) / 8, num(c.aumMf) / (num(c.aumTotal) || 1), Math.min(1, num(c.sipMonthly) / 20000), c.lastTrade ? Math.min(1, daysBetween(c.lastTrade, t) / 730) : 1, c.dob ? clamp((new Date(t) - new Date(c.dob)) / 31557600000 / 90, 0, 1) : 0.5];
  const X = clients.map(f); let cent = Array.from({ length: k }, (_, i) => X[Math.floor((i + 0.5) * X.length / k)].slice()); let lab = new Array(X.length).fill(0);
  for (let it = 0; it < 12; it++) { lab = X.map((x) => { let b = 0, bd = 1e9; cent.forEach((c, j) => { const d = c.reduce((s, v, q) => s + (v - x[q]) ** 2, 0); if (d < bd) { bd = d; b = j; } }); return b; }); cent = cent.map((c, j) => { const m = X.filter((_, i) => lab[i] === j); return m.length ? c.map((_, q) => m.reduce((s, x) => s + x[q], 0) / m.length) : c; }); }
  const out = []; await col('segments').removeMany({ kind: 'AI' });
  for (let j = 0; j < k; j++) {
    const ids = clients.filter((_, i) => lab[i] === j).map((c) => c._id); if (!ids.length) continue; const c = cent[j];
    const size = c[0] * 8 >= 7 ? 'Large' : c[0] * 8 >= 5.7 ? 'Mid-size' : 'Small'; const mix = c[1] > 0.7 ? 'fund-led' : c[1] < 0.3 ? 'equity-led' : 'mixed'; const sip = c[2] > 0.25 ? 'steady SIP savers' : 'lump-sum holders'; const act = c[3] > 0.6 ? 'long quiet in equity' : 'recently active'; const age = c[4] * 90 < 40 ? 'younger' : c[4] * 90 > 60 ? 'senior' : 'mid-life';
    const doc = { key: `ai:${j}`, name: `${size} ${mix} ${sip}`, kind: 'AI', about: `${ids.length} clients: ${size.toLowerCase()} portfolios, ${mix}, ${sip}, ${act}, mostly ${age}.`, rule: { _id: { $in: ids.slice(0, 5000) } }, count: ids.length, refreshedAt: now() };
    await col('segments').insert(doc); out.push(doc);
  }
  return out;
}

// Nightly data-quality report: one line per finding with the count, the value at stake and an owner.
export async function runDq() {
  const accounts = await col('accounts').find({}); const clients = await col('clients').find({}); const emps = new Set((await col('employees').find({})).map((e) => e.code)); const issues = [];
  const add = (check, severity, entity, n, detail, link, value) => { if (n > 0) issues.push({ key: `${check}|${entity}`, check, severity, entity, ref: String(n), detail, link, value: round2(value || 0), ownerId: 'admin', status: 'Open', foundOn: today() }); };
  const BOOK = { MO: 'Motilal Oswal', BAH: 'Bahubali', MF: 'Mutual funds' };
  for (const b of ['MO', 'BAH', 'MF']) {
    const list = accounts.filter((a) => a.book === b); const live = list.filter((a) => a.aum > 0);
    const noAdv = live.filter((a) => !a.advisorId); add('Accounts with assets but no relationship manager', 'High', BOOK[b], noAdv.length, `${noAdv.length} of ${live.length} accounts holding assets have no relationship manager mapped`, { entity: 'accounts', filter: { book: b, advisorId: '', aum: { $gt: 0 } } }, sum(noAdv, (a) => a.aum));
    const noAcq = live.filter((a) => !a.acquirerId); add('Accounts with assets but no acquirer', 'Medium', BOOK[b], noAcq.length, `${noAcq.length} accounts holding assets have no acquirer; their brokerage cannot be credited`, { entity: 'accounts', filter: { book: b, acquirerId: '', aum: { $gt: 0 } } }, sum(noAcq, (a) => a.aum));
    const off = list.filter((a) => (a.advisorId && !emps.has(a.advisorId)) || (a.acquirerId && !emps.has(a.acquirerId))); const codes = [...new Set(off.flatMap((a) => [a.advisorId, a.acquirerId]).filter((c) => c && !emps.has(c)))];
    add('Mapped to a code that is not on the roster', 'High', BOOK[b], off.length, `Codes not on the roster: ${codes.slice(0, 12).join(', ')}`, { entity: 'accounts', filter: { book: b, $or: [{ advisorId: { $in: codes } }, { acquirerId: { $in: codes } }] } }, sum(off, (a) => a.aum));
    add('No valid PAN', b === 'MF' ? 'High' : 'Medium', BOOK[b], list.filter((a) => !a.pan).length, 'Without a PAN the account cannot be matched to the same person in another book', { entity: 'accounts', filter: { book: b, pan: '' } });
    add('No valid mobile number', 'Medium', BOOK[b], list.filter((a) => !a.mobile).length, 'The client cannot be reached on WhatsApp or by call', { entity: 'accounts', filter: { book: b, mobile: '' } });
    add('No email address', 'Low', BOOK[b], list.filter((a) => !a.email).length, 'Statements cannot be emailed', { entity: 'accounts', filter: { book: b, email: '' } });
    if (b !== 'MF') add('Accounts with no holdings', 'Low', BOOK[b], list.filter((a) => !a.aum).length, 'Decide for each: revive or close', { entity: 'accounts', filter: { book: b, aum: 0 } });
  }
  const mob = {}; for (const c of clients) if (c.mobile) mob[c.mobile] = (mob[c.mobile] || 0) + 1; const shared = Object.entries(mob).filter(([, n]) => n > 6);
  add('One mobile number on many clients', 'Medium', 'Clients', shared.length, `${shared.length} numbers are each used by more than six clients (${sum(shared, ([, n]) => n)} clients); likely a staff or office number`, { entity: 'clients', filter: { mobile: { $in: shared.map(([m]) => m).slice(0, 200) } } });
  add('Possible duplicates waiting for review', 'Medium', 'Clients', await col('match_queue').count({ status: 'Review' }), 'Pairs that look like one person but could not be merged by rule', { entity: 'match_queue', filter: { status: 'Review' } });
  add('Campaign rows without a live campaign', 'Low', 'Campaigns', await col('archive_rows').count({ kind: 'campaign_members_without_campaign' }), 'Rows pointed at campaigns that no longer exist; archived, not loaded');
  for (const [name, label] of [['sales', 'Sale declarations'], ['notes', 'Interactions'], ['tasks', 'Tasks']]) { const rows = await col(name).find({}); const bad = rows.filter((r) => r.clientCode && !r.clientId); add('Client code not found on the client map', 'Medium', label, bad.length, `Codes: ${[...new Set(bad.map((r) => r.clientCode))].slice(0, 8).join(', ')}`, { entity: name, filter: { clientId: { $in: [null, ''] }, clientCode: { $ne: '' } } }); }
  const att = await col('attendance').find({}); add('Check-in without a check-out', 'Low', 'Attendance', att.filter((a) => a.in && !a.out).length, `${att.filter((a) => a.in && !a.out).length} of ${att.length} days were never closed`, { entity: 'attendance', filter: { out: '' } });
  const pend = (await col('sales').find({ status: 'Pending' })).filter((s) => daysBetween(String(s.declaredOn).slice(0, 10), today()) > 7); add('Sale declarations pending for over a week', 'Medium', 'Sale declarations', pend.length, 'Approval should follow the same day once the transaction is seen', { entity: 'sales', filter: { status: 'Pending' } }, sum(pend, (s) => s.amount));
  const periods = await periodsWithData(); if (periods.length) { const r = await computePeriod(periods[periods.length - 1]); add('Brokerage with no advisor or acquirer', 'High', `Brokerage ${r.period}`, r.unmappedClients.length, 'Income that no one is credited for', { entity: 'profitability', filter: { period: r.period, advisorId: '', acquirerId: '' } }, r.unmapped); const noSal = r.people.filter((p) => p.advisory && !p.hasSalary); add('Advisory brokerage but no salary on record', 'Medium', `Brokerage ${r.period}`, noSal.length, `Slab cannot be worked out for: ${noSal.map((p) => p.code).join(', ')}`, null, sum(noSal, (p) => p.advisory)); }
  const snap = await getSetting('source_snapshots'); if (snap?.wealthelite) { const mine = sum(accounts.filter((a) => a.book === 'MF'), (a) => a.aum); const gap = mine - snap.wealthelite.aum; if (Math.abs(gap) > snap.wealthelite.aum * 0.001) add('Mutual fund AUM differs between systems', 'Medium', 'WealthElite', 1, `Platform Rs ${Math.round(mine).toLocaleString('en-IN')} against WealthElite Rs ${Math.round(snap.wealthelite.aum).toLocaleString('en-IN')} on ${snap.asOf} (different days)`, null, gap); }
  const old = Object.fromEntries((await col('dq_issues').find({})).map((i) => [i.key, i]));
  await col('dq_issues').removeMany({ status: 'Open' });
  const fresh = issues.filter((i) => !(old[i.key] && old[i.key].status === 'Ignored')).map((i) => ({ ...i, foundOn: old[i.key]?.foundOn || i.foundOn }));
  await col('dq_issues').insertMany(fresh); return fresh.length;
}

// Targets from rules: salary and role set each person's monthly targets. Manual overrides are kept.
// The targets a role and a salary give, by the multipliers in Settings > Rules (kra).
export const targetsFor = (k, salary) => ({ merits: round2((num(k?.meritTarget) * num(salary)) / 100), cutoff: round2((num(k?.incentiveCutoff) * num(salary)) / 100), brokerage: round2(num(k?.brokerageX) * num(salary)), newAum: round2(num(k?.newAumX) * num(salary)), sip: round2(num(k?.sipX) * num(salary)) });
export async function setTargets(month = today().slice(0, 7)) {
  const rules = await getRules(); let n = 0;
  for (const e of await col('employees').find({ status: { $ne: 'Left' } })) {
    const k = rules.kra[e.job]; if (!k || !num(e.salary)) continue; const ex = await col('targets').findOne({ employeeCode: e.code, month }); if (ex?.override) continue;
    await col('targets').upsert({ employeeCode: e.code, month }, { merits: round2((k.meritTarget * e.salary) / 100), brokerage: k.brokerageX * e.salary, newAum: k.newAumX * e.salary, sip: k.sipX * e.salary, override: false, note: 'From role and salary' }); n++;
  }
  return n;
}

// Present value of the income a piece of new business will earn (trail on the average balance, monthly).
export function pvSip(monthly, p) { const r = (1 + p.growth) ** (1 / 12) - 1; const keep = (1 - p.sipStopPerYear) ** (1 / 12); let aum = 0, alive = 1, inc = 0, pv = 0; for (let m = 1; m <= p.years * 12; m++) { alive *= keep; aum *= keep; const s = aum; aum = (aum + monthly * alive) * (1 + r); const i = (p.trail / 12) * ((s + aum) / 2); inc += i; pv += i / (1 + p.discount) ** ((m - 0.5) / 12); } return { income: inc, pv }; }
export function pvLumpsum(amount, p) { let aum = amount, inc = 0, pv = 0; for (let t = 1; t <= p.years; t++) { const end = aum * (1 + p.growth); const i = p.trail * ((aum + end) / 2); inc += i; pv += i / (1 + p.discount) ** t; aum = end * (1 - p.attritionPerYear); } return { income: inc, pv }; }
export function pvBrokerage(monthly, p) { let inc = 0, pv = 0; for (let t = 1; t <= p.years; t++) { const i = monthly * 12 * (1 - p.brokerageDecayPerYear) ** (t - 1); inc += i; pv += i / (1 + p.discount) ** t; } return { income: inc, pv }; }

// Scorecard: every measure against target for one person and month.
// Everything the scorecards of several people need, read in one go (nine queries however many people there are).
export async function scoreData(period, codes) {
  const from = `${period}-01`, to = `${period}-31`; const inC = { $in: codes };
  const [emps, targets, clients, tx, tickets, tasks, att, prog, allLessons] = await Promise.all([col('employees').find({ code: inC }), col('targets').find({ employeeCode: inC, month: period }), col('clients').find({ owners: inC }, { fields: { owners: 1, aumMf: 1, aumTotal: 1, sipMonthly: 1, nextContact: 1, acquirerId: 1 } }), col('transactions').find({ advisorId: inC, date: { $gte: from, $lte: to } }), col('tickets').find({ ownerId: inC }), col('tasks').find({ ownerId: inC }), col('attendance').find({ employeeCode: inC, date: { $gte: from, $lte: to } }), col('lesson_progress').find({ employeeCode: inC }), col('lessons').count({ status: 'Published' })]);
  const want = new Set(codes); const by = (rows, f) => { const m = new Map(); for (const r of rows) for (const k of [].concat(f(r) || [])) if (want.has(k)) { if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  return { emps: new Map(emps.map((e) => [e.code, e])), targets: new Map(targets.map((t) => [t.employeeCode, t])), clients: by(clients, (c) => c.owners), tx: by(tx, (x) => x.advisorId), tickets: by(tickets, (x) => x.ownerId), tasks: by(tasks, (x) => x.ownerId), att: by(att, (x) => x.employeeCode), prog: by(prog, (x) => x.employeeCode), allLessons };
}
export async function scorecard(code, period = today().slice(0, 7), pre, data) {
  const rules = await getRules(period); const r = pre || await computePeriod(period); const p = r.people.find((x) => x.code === code) || {}; const D = data || await scoreData(period, [code]); const e = D.emps.get(code); const t = D.targets.get(code) || {}; const P = rules.kra.pv;
  const mine = D.clients.get(code) || [];
  const tx = D.tx.get(code) || []; const inflow = sum(tx.filter((x) => /purchase|in$/i.test(x.type)), (x) => x.amount), outflow = sum(tx.filter((x) => /redemption|out$/i.test(x.type)), (x) => x.amount);
  const pvAdded = pvSip(num(p.newSip), P).pv + pvLumpsum(num(p.newAum), P).pv + pvBrokerage(0, P).pv;
  const due = mine.filter((c) => c.nextContact && c.nextContact <= today() && c.aumTotal > 0).length; const withAssets = mine.filter((c) => c.aumTotal > 0).length;
  const tickets = D.tickets.get(code) || []; const closed = tickets.filter((x) => x.resolvedAt && x.resolvedAt.slice(0, 7) === period); const inClock = closed.filter((x) => !x.breached).length;
  const tasks = D.tasks.get(code) || []; const doneM = tasks.filter((x) => x.status === 'Done' && String(x.closedAt || x.updatedAt).slice(0, 7) === period); const onTime = doneM.filter((x) => !x.due || String(x.closedAt || x.updatedAt).slice(0, 10) <= x.due).length; const overdue = tasks.filter((x) => ['Open', 'In progress'].includes(x.status) && x.due && x.due < today()).length;
  const att = D.att.get(code) || []; const lessons = (D.prog.get(code) || []).length; const allLessons = D.allLessons;
  const bookMf = sum(mine, (c) => c.aumMf); const m = (label, value, target, fmt, source, note) => ({ label, value: round2(value), target: target ? round2(target) : null, pct: target ? round2(value / target) : null, fmt, source, note });
  const measures = [
    m('Merits', num(p.merits), num(t.merits) || p.meritTarget, 'num', 'Incentive engine', p.cutoff ? `No incentive below ${p.cutoff}` : ''),
    m('Brokerage', num(p.advGross) + num(p.acqGross), num(t.brokerage), 'inr', 'Broker files'),
    m('New AUM', num(p.newAum), num(t.newAum), 'inr', 'Verified sale declarations'),
    m('New monthly SIP', num(p.newSip), num(t.sip), 'inr', 'Verified sale declarations'),
    m('Net sales', inflow - outflow, null, 'inr', 'Transaction feed', tx.length ? '' : 'Waiting for the transaction feed'),
    m('Present value added', pvAdded, null, 'inr', 'Present-value model'),
    m('Retention', bookMf ? 1 - outflow / bookMf : 1, 0.98, 'pct', 'Redemptions over the book'),
    m('Coverage', withAssets ? 1 - due / withAssets : 1, 0.9, 'pct', 'Clients contacted on rhythm', `${due} of ${withAssets} due for contact`),
    m('Service', closed.length ? inClock / closed.length : 1, 0.95, 'pct', 'Tickets within clock', `${closed.length} closed`),
    m('Discipline', doneM.length ? onTime / doneM.length : (overdue ? 0.5 : 1), 0.9, 'pct', 'Tasks on time', `${overdue} overdue; ${att.length} days present`),
    m('Learning', allLessons ? lessons / allLessons : 0, 1, 'pct', 'Lessons passed', `${lessons} of ${allLessons}`),
  ];
  const scored = measures.filter((x) => x.pct != null); const score = scored.length ? Math.round((sum(scored, (x) => Math.min(1.5, x.pct)) / scored.length) * 100) : 0;
  const handed = mine.filter((c) => c.acquirerId && c.acquirerId !== code).length;
  return { code, name: e?.name || code, job: e?.job || '', period, score, measures, book: { clients: mine.length, aum: round2(sum(mine, (c) => c.aumTotal)), sip: round2(sum(mine, (c) => c.sipMonthly)), handedOver: handed, built: mine.length - handed }, pvAdded: round2(pvAdded), payout: num(p.payout) };
}
// Coaching note: points at the specific gap.
export async function coaching(code, period, pre, data) {
  const sc = await scorecard(code, period, pre, data); const mine = await col('clients').find({ owners: code }); const out = [];
  const risk = mine.filter((c) => c.sipStopRisk >= 0.3).length; if (risk) out.push(`${risk} SIPs are at risk of stopping: call these clients first.`);
  const due = mine.filter((c) => c.nextContact && c.nextContact <= today() && c.aumTotal > 0).sort((a, b) => b.aumTotal - a.aumTotal); if (due.length) out.push(`${due.length} clients are past their contact date; the largest ${Math.min(5, due.length)} hold Rs ${Math.round(sum(due.slice(0, 5), (c) => c.aumTotal)).toLocaleString('en-IN')}.`);
  const first = mine.filter((c) => c.opps?.firstSip > 0.6).length; if (first) out.push(`${first} equity clients have no mutual fund: a first-SIP conversation is the quickest way to the SIP target.`);
  for (const m of sc.measures) if (m.pct != null && m.pct < 0.6) out.push(`${m.label} is at ${Math.round(m.pct * 100)}% of target.`);
  const incomplete = mine.filter((c) => c.aumTotal > 0 && c.profilePct < 0.4).length; if (incomplete) out.push(`${incomplete} client profiles are less than 40% complete.`);
  return { ...sc, notes: out.length ? out : ['On track on every measure this month.'] };
}

// Fixed against variable cost, break-even and the value multiple.
export async function costs(period) {
  const periods = await periodsWithData(); period = period || periods[periods.length - 1] || today().slice(0, 7);
  const r = await computePeriod(period); const emps = await col('employees').find({ status: { $ne: 'Left' } }); const P = (await getRules()).kra.pv;
  const spends = await col('spends').find({ date: { $gte: `${period}-01`, $lte: `${period}-31` } }); const fixedOther = sum(spends.filter((s) => s.fixed && s.category !== 'Salary'), (s) => s.amount); const varOther = sum(spends.filter((s) => !s.fixed && s.tag !== 'incentive'), (s) => s.amount);
  const msgCost = sum(await col('messages').find({ at: { $gte: `${period}-01`, $lte: `${period}-31T99` } }), (m) => m.cost);
  const income = {}; for (const p of r.profit) for (const c of [...new Set([p.advisorId, p.acquirerId].filter(Boolean))]) income[c] = (income[c] || 0) + p.earned;
  const mfTrail = {}; for (const c of await col('clients').find({ aumMf: { $gt: 0 } })) if (c.advisorId) mfTrail[c.advisorId] = (mfTrail[c.advisorId] || 0) + (c.aumMf * P.trail) / 12;
  const people = emps.filter((e) => num(e.salary) || income[e.code] || mfTrail[e.code]).map((e) => { const p = r.people.find((x) => x.code === e.code) || {}; const fixed = num(e.salary); const variable = num(p.payout); const inc = round2((income[e.code] || 0) + (mfTrail[e.code] || 0)); const pv = pvSip(num(p.newSip), P).pv + pvLumpsum(num(p.newAum), P).pv; return { code: e.code, name: e.name, job: e.job, fixed, variable, income: inc, equityIncome: round2(income[e.code] || 0), trailEstimate: round2(mfTrail[e.code] || 0), surplus: round2(inc - fixed - variable), pvAdded: round2(pv), multiple: fixed + variable ? round2(pv / (fixed + variable)) : null }; }).sort((a, b) => b.income - a.income);
  const salaries = sum(emps, (e) => e.salary); const trailEst = sum(Object.values(mfTrail)); const firmIncome = r.earned + r.payout + trailEst; // earned is after incentive cost
  const fixed = salaries + fixedOther; const variable = r.payout + varOther + msgCost; const margin = firmIncome ? (firmIncome - variable) / firmIncome : 0;
  return { period, people, firm: { income: round2(firmIncome), equityNet: round2(r.earned + r.payout), trailEstimate: round2(trailEst), fixed: round2(fixed), variable: round2(variable), salaries: round2(salaries), incentives: round2(r.payout), messages: round2(msgCost), profit: round2(firmIncome - fixed - variable), breakEvenIncome: margin > 0 ? round2(fixed / margin) : null, contributionMargin: round2(margin) }, note: 'Mutual fund trail is an estimate (assets x trail rate) until registrar brokerage files are loaded.' };
}
export async function scenario({ addAdvisorSalary = 0, addAdvisorBrokerage = 0, trailRate, slabShift = 0 }, period) {
  const base = await costs(period); const P = (await getRules()).kra.pv; const f = base.firm;
  const trail = trailRate != null && trailRate !== '' ? f.trailEstimate * (num(trailRate) / P.trail) : f.trailEstimate;
  const income = f.equityNet + trail + num(addAdvisorBrokerage); const fixed = f.fixed + num(addAdvisorSalary); const variable = f.variable * (1 + num(slabShift));
  return { base: f, after: { income: round2(income), fixed: round2(fixed), variable: round2(variable), profit: round2(income - fixed - variable) }, change: round2(income - fixed - variable - f.profit) };
}

// Cross-system reconciliation: the platform's mutual fund numbers against each software's own totals.
export async function reconcile() {
  const snap = (await getSetting('source_snapshots')) || {}; const mf = await col('accounts').find({ book: 'MF' }); const rows = [];
  const mine = { aum: sum(mf, (a) => a.aum), invested: sum(mf, (a) => a.invested), sip: sum(mf, (a) => a.sipMonthly), sipCount: sum(mf, (a) => a.sipCount), clients: mf.length, active: mf.filter((a) => a.aum > 0).length };
  const row = (measure, platform, other, system, note) => rows.push({ measure, system, platform: round2(platform), other: round2(other), gap: round2(platform - other), gapPct: other ? round2((platform - other) / other) : null, note });
  if (snap.wealthelite) { const w = snap.wealthelite; row('Mutual fund AUM', mine.aum, w.aum, 'WealthElite', `WealthElite figure read on ${snap.asOf}; the workbook's MF sheet is from another day`); row('Amount invested', mine.invested, w.invested, 'WealthElite'); row('SIP book a month', mine.sip, w.sipBook, 'WealthElite'); row('Running SIPs', mine.sipCount, w.sipCount, 'WealthElite'); row('Clients with assets', mine.active, w.activeClients, 'WealthElite', `WealthElite lists ${w.clients} client records in all, including empty ones`); }
  if (snap.dicwealth) { const d = snap.dicwealth; row('Mutual fund AUM', mine.aum, d.aum, 'DIC Wealth', 'DIC Wealth holds a subset of the folios'); row('Amount invested', mine.invested, d.invested, 'DIC Wealth'); row('Investors', mine.clients, d.investors, 'DIC Wealth'); }
  const brokers = await col('mf_brokers').find({}); const bySub = groupBy(mf, (a) => String(a.subbroker || '').toUpperCase().trim());
  const sub = brokers.filter((b) => b.code !== 'UNMAPPED').map((b) => { const p = sum(bySub[String(b.name).toUpperCase()] || [], (a) => a.aum); return { code: b.code, name: b.name, wealthelite: b.aum, platform: round2(p), gap: round2(p - b.aum) }; });
  return { rows, bySubBroker: sub, asOf: snap.asOf };
}
// Explain the movement: break a change between two loads into its causes, down to the client.
export async function explainMovement(measure = 'aumMf') {
  const prev = (await getSetting('client_snapshot_prev')) || null; const clients = await col('clients').find({});
  if (!prev) return { note: 'The comparison starts with the next data load: today\'s figures were kept as the base.', total: round2(sum(clients, (c) => c[measure])), movers: [] };
  const movers = clients.map((c) => ({ id: c._id, name: c.name, advisorId: c.advisorId, now: num(c[measure]), was: num(prev.values[c._id]?.[measure]) })).map((m) => ({ ...m, change: round2(m.now - m.was) })).filter((m) => Math.abs(m.change) > 1).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  const gone = Object.keys(prev.values).filter((id) => !clients.some((c) => c._id === id)).length;
  return { since: prev.at, total: round2(sum(clients, (c) => c[measure])), was: round2(sum(Object.values(prev.values), (v) => v[measure])), up: round2(sum(movers.filter((m) => m.change > 0), (m) => m.change)), down: round2(sum(movers.filter((m) => m.change < 0), (m) => m.change)), newClients: movers.filter((m) => !m.was).length, gone, movers: movers.slice(0, 40) };
}
export async function keepSnapshot() { const clients = await col('clients').find({}); const cur = await getSetting('client_snapshot'); if (cur) await setSetting('client_snapshot_prev', cur); await setSetting('client_snapshot', { at: now(), values: Object.fromEntries(clients.filter((c) => c.aumTotal > 0 || c.sipMonthly > 0).map((c) => [c._id, { aumMf: c.aumMf, aumEquity: c.aumEquity, aumTotal: c.aumTotal, sipMonthly: c.sipMonthly }])) }); }

// Next best action for each client, with the reason and the value.
export async function buildNba(limit = 3000) {
  const rules = await getRules(); const clients = (await col('clients').find({})).filter((c) => c.aumTotal > 0 || c.sipMonthly > 0); const out = []; const t = today(); const P = rules.kra.pv;
  for (const c of clients) {
    let a = null; const add = (action, reason, value) => { if (!a || value > a.value) a = { action, reason, value: round2(value) }; };
    if (!c.advisorId) add('Assign a relationship manager', 'Assets on the books and nobody covering them', c.aumTotal * 0.002);
    if (c.churnRisk >= 0.5) add('Retention call', (c.riskReasons || []).join('; ') || 'High redemption risk', c.aumMf * P.trail * 3);
    if (c.opps?.firstSip > 0.5) add('Offer a first SIP', 'Trades equity with us and holds no mutual fund', pvSip(5000, P).pv);
    if (c.opps?.pms > 0.5) add('Discuss PMS or bonds', `Portfolio of Rs ${Math.round(c.aumTotal).toLocaleString('en-IN')} suits a managed or fixed-income sleeve`, c.aumTotal * 0.1 * 0.01);
    if (c.opps?.demat) add('Offer a demat account', 'Holds only mutual funds with us', 3000);
    if (c.dormancy === '6 to 12 months' || c.dormancy === '12 to 24 months') add('Reactivation call', `No trade for ${c.dormancy}; holdings Rs ${Math.round(c.aumEquity).toLocaleString('en-IN')}`, c.aumEquity * 0.003);
    if (c.nextContact && c.nextContact <= t && ['Platinum', 'Gold'].includes(c.tier)) add('Review call', `${c.tier} client past the contact date`, c.revenueAnnual * 0.2);
    if (c.aumMf > 0 && !c.sipMonthly && c.aumMf >= 200000) add('Suggest a SIP top-up', 'Holds funds but has no running SIP', pvSip(5000, P).pv * 0.6);
    if (c.sipStopRisk >= 0.3) add('SIP care call', 'A SIP here is at risk of stopping', c.sipMonthly * 12 * P.trail * 4);
    if (a) out.push({ clientId: c._id, ownerId: c.advisorId || 'admin', ...a, status: 'Suggested' });
  }
  out.sort((x, y) => y.value - x.value); const keep = out.slice(0, limit);
  await col('nba').removeMany({ status: 'Suggested' }); await col('nba').insertMany(keep); return keep.length;
}
export async function recomputeAll() {
  const { linkByCode } = await import('./identity.js'); await linkByCode();
  const clients = await scoreClients(); const segments = await refreshSegments(); const dq = await runDq(); const targets = await setTargets(); const nba = await buildNba();
  if (!(await getSetting('client_snapshot'))) await keepSnapshot();
  return { clients, segments, dq, targets, nba };
}

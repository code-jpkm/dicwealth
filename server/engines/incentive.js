// Incentive engine. Version 1 carries the firm's workbook rules unchanged:
// two roles per client, slab on advisory brokerage, a personal acquisition rate, merits, sale incentive, two closes a month.
import { col, getSetting, setSetting } from '../db.js';
import { DEFAULT_RULES, slabFor, deepMerge } from '../../shared/rules.js';
import { round2, sum, groupBy, now, today, num, toCsv } from '../../shared/util.js';

export async function getRules(period) {
  const cur = deepMerge(DEFAULT_RULES, (await getSetting('rules')) || {});
  if (!period) return cur;
  const versions = (await getSetting('rule_versions')) || [];
  const end = `${period}-31`;
  const v = versions.filter((x) => x.rules && x.from <= end).sort((a, b) => (a.from < b.from ? 1 : -1))[0];
  const later = versions.some((x) => x.from > end);
  return later && v ? deepMerge(DEFAULT_RULES, v.rules) : cur;
}
// Change the rules: every change is a new dated version with author and approval; old cycles keep their old rules.
export async function saveRules(next, user, note, from) {
  const versions = (await getSetting('rule_versions')) || [];
  const prev = (await getSetting('rules')) || DEFAULT_RULES;
  const last = versions[versions.length - 1];
  if (last && !last.rules) last.rules = prev;
  const version = (last?.version || 1) + 1;
  versions.push({ version, from: from || today(), author: user?.name || 'System', approvedBy: user?.role === 'admin' ? user.name : '', note: note || '', rules: { ...next, version } });
  await setSetting('rule_versions', versions); await setSetting('rules', { ...next, version });
  return version;
}
// What an acquirer earns on Motilal Oswal brokerage: rate / 0.7 x (gross - broker's sharing). One place for the formula.
export function acquirerShareMo(rate, gross, brokerShare, R = DEFAULT_RULES.incentive) {
  const A = R.acquirerShare || DEFAULT_RULES.incentive.acquirerShare; if (A.method === 'gross') return num(rate) * num(gross);
  return (num(rate) / (num(A.divisor) || 0.7)) * (num(gross) - num(brokerShare));
}
// The rate in force in a month: the newest one whose From date is not after the month's end.
export const ratesFor = async (period) => Object.fromEntries((await col('rates').find({})).filter((r) => !r.from || r.from <= `${period}-31`).sort((a, b) => String(a.from || '').localeCompare(String(b.from || ''))).map((r) => [r.employeeCode, r]));
const mapOf = async (period) => {
  const snap = await col('map_snapshots').findOne({ period });
  if (snap) return { map: snap.map, frozen: true };
  const map = { MO: {}, BAH: {} };
  for (const a of await col('accounts').find({ book: { $in: ['MO', 'BAH'] } })) map[a.book][a.code] = [a.advisorId || '', a.acquirerId || '', a.name || '', a.oursExternal || ''];
  return { map, frozen: false };
};
const productRule = (products, s) => products.find((p) => String(p.assetClass).toLowerCase() === String(s.assetClass).toLowerCase() && String(p.subcategory).toLowerCase() === String(s.subcategory).toLowerCase() && ['-', '', String(s.mode || '').toLowerCase()].includes(String(p.mode || '').toLowerCase()));

// What a declared sale earns under the rules. Own and acquired clients: recorded, no incentive.
export function computeSale(s, products, emp, rules = DEFAULT_RULES) {
  const p = productRule(products, s) || {}; const given = s.relationship === 'Given to me';
  const isMf = emp?.job === 'mutual fund advisor';
  const mult = /sip/i.test(s.mode) ? (/week/i.test(s.frequency) ? rules.incentive.saleBase.weekly : rules.incentive.saleBase.monthly) : 1;
  const annualised = num(s.amount) * mult;
  let pctSuggested = 0; let base = 0; let baseType = 'non-advisory';
  if (p.incentiveBasis === 'insurance') { baseType = given ? 'new investment' : 'non-advisory'; pctSuggested = given ? num(p.advisoryPctEquity) : 0; base = num(s.netRevenue); } else if (p.incentiveBasis === 'advisory') {
    if (given) { baseType = 'new investment'; pctSuggested = num(isMf ? (p.advisoryPctMf ?? p.advisoryPctEquity) : p.advisoryPctEquity); base = /sip/i.test(s.mode) ? annualised : (num(s.newMoney) || num(s.amount)); }
  } else if (!p.incentiveBasis || p.incentiveBasis === 'none' || p.incentiveBasis === 'brokerage') baseType = 'record only';
  const merits = num(p.meritRate) && num(p.meritPer) ? (num(s.amount) / num(p.meritPer)) * num(p.meritRate) : 0;
  return { annualised, pctSuggested, baseType, base, incentive: round2(base * pctSuggested), merits: round2(merits), newHead: p.newHead || '' };
}

// The whole calculation for a month (or its first 15 days). Pure: reads data, writes nothing.
export async function computePeriod(period, part = 'Full month') {
  const rules = await getRules(period); const R = rules.incentive;
  const { map, frozen } = await mapOf(period);
  const emps = await col('employees').find({}); const E = Object.fromEntries(emps.map((e) => [e.code, e]));
  const rates = await ratesFor(period);
  let lines = await col('brokerage_lines').find({ period });
  if (part === 'First 15 days') lines = lines.filter((l) => l.book === 'BAH' ? false : l.date <= `${period}-15`);
  const products = await col('products').find({ kind: 'rule' });
  const P = {}; const person = (c) => (P[c] = P[c] || { code: c, name: E[c]?.name || c, job: E[c]?.job || '', salary: num(E[c]?.salary), onRoster: !!E[c], advGross: 0, advNet: 0, acqGross: 0, acqNet: 0, moAcqGross: 0, moAcqBroker: 0, bahAcqShare: 0, bahAdvGross: 0, bahDic: 0, saleIncentive: 0, saleMerits: 0, newAum: 0, newSip: 0, clients: new Set() });
  const C = {}; let unmapped = 0; const unmappedClients = []; const notOnRoster = new Set();
  const firm = new Set(R.bahubali.firmCodes || []);
  for (const l of lines) {
    const k = `${l.book}:${l.clientCode}`; const m = map[l.book]?.[l.clientCode];
    const c = (C[k] = C[k] || { book: l.book, clientCode: l.clientCode, clientName: m?.[2] || l.clientName || '', advisorId: m?.[0] || '', acquirerId: m?.[1] || '', gross: 0, brokerShare: 0, share: 0, mapped: !!m });
    c.gross += num(l.total); c.brokerShare += l.book === 'MO' ? num(l.brokerShare) : 0; c.share += num(l.share); c.net = (c.net || 0) + num(l.net);
  }
  for (const c of Object.values(C)) {
    const { advisorId: a, acquirerId: q } = c;
    if (c.book === 'BAH') {
      c.brokerShare = c.gross * R.bahubali.brokerCut; const own = firm.has(q);
      // own clients: the firm keeps the whole share the broker passes on; others: the broker's net less its cut is the firm's, the rest is the remisier's
      c.firmNet = own ? c.share : c.net - c.brokerShare; c.remisier = own ? 0 : c.gross - c.brokerShare - c.firmNet;
      if (a && a !== q) { const p = person(a); p.bahAdvGross += c.gross; p.bahDic += c.firmNet; if (R.bahubali.inIncentive) { p.advGross += c.gross; p.advNet += c.firmNet; p.clients.add(c.clientCode); } }
      if (q && !own) person(q).bahAcqShare += c.remisier; // the acquirer's share as the Bahubali file gives it
      if (q && R.bahubali.inIncentive) { const p = person(q); p.acqGross += c.gross; p.acqNet += c.firmNet; }
    } else {
      c.firmNet = c.gross - c.brokerShare;
      if (a && a !== q) { const p = person(a); p.advGross += c.gross; p.advNet += c.firmNet; p.clients.add(c.clientCode); }
      if (q) { const p = person(q); p.acqGross += c.gross; p.acqNet += c.firmNet; p.moAcqGross += c.gross; p.moAcqBroker += c.brokerShare; p.clients.add(c.clientCode); }
    }
    if (!a && !q) { unmapped += c.gross; unmappedClients.push({ book: c.book, clientCode: c.clientCode, gross: round2(c.gross) }); }
    for (const x of [a, q]) if (x && !E[x]) notOnRoster.add(x);
  }
  // declared sales: merits and volume by investment month, incentive by approval month
  const sales = await col('sales').find({ status: 'Approved' }); const saleLines = [];
  for (const s of sales) {
    const invMonth = String(s.investDate || s.declaredOn || '').slice(0, 7); const apprMonth = String(s.approvedOn || s.investDate || s.declaredOn || '').slice(0, 7);
    if (invMonth !== period && apprMonth !== period) continue;
    const day = Number(String(s.investDate || s.declaredOn || '').slice(8, 10)) || 1;
    if (part === 'First 15 days' && day > 15) continue;
    const p = person(s.advisorId); const calc = computeSale(s, products, E[s.advisorId], rules);
    if (invMonth === period) { p.saleMerits += calc.merits; if (calc.newHead === 'new SIP') p.newSip += num(s.amount); else if (calc.newHead === 'new AUM') p.newAum += num(s.amount); }
    if (apprMonth === period && num(s.incentiveAmount)) { p.saleIncentive += num(s.incentiveAmount); saleLines.push({ employeeCode: s.advisorId, kind: 'Sale incentive', clientCode: s.clientCode, base: num(s.incentiveBase), rate: num(s.finalPct), amount: round2(s.incentiveAmount), note: `${s.product || s.subcategory}: ${(num(s.finalPct) * 100).toFixed(2)}% of ${s.baseType}` }); }
  }
  const useNet = R.base === 'net'; const people = [];
  for (const p of Object.values(P)) {
    const adv = useNet ? p.advNet : p.advGross; const acq = useNet ? p.acqNet : p.acqGross; const total = adv + acq;
    const x = p.salary ? total / p.salary : 0; const slab = slabFor(x, R.slab); const next = R.slab.find(([lo]) => lo > x);
    const rate = num(rates[p.code]?.acqEquity); const k = rules.kra[p.job] || {};
    const brokerageMerits = round2(((p.advGross + p.acqGross) / 1000) * R.brokerageMeritPer1000);
    const merits = round2(brokerageMerits + p.saleMerits); const meritTarget = round2((num(k.meritTarget) * p.salary) / 100); const cutoff = round2((num(k.incentiveCutoff) * p.salary) / 100);
    const admissible = !p.salary || !cutoff || merits >= cutoff;
    const advisoryPayout = round2(adv * slab); const acquisitionPayout = round2(acquirerShareMo(rate, p.moAcqGross, p.moAcqBroker, R) + (R.bahubali.inIncentive ? p.bahAcqShare : 0));
    const gross = round2(advisoryPayout + acquisitionPayout + p.saleIncentive);
    people.push({ code: p.code, name: p.name, job: p.job, onRoster: p.onRoster, hasSalary: !!p.salary, advisory: round2(adv), acquisition: round2(acq), total: round2(total), advGross: round2(p.advGross), acqGross: round2(p.acqGross), advNet: round2(p.advNet), acqNet: round2(p.acqNet), acqDicShare: round2(p.moAcqGross - p.moAcqBroker), acqBroker: round2(p.moAcqBroker), moAcqGross: round2(p.moAcqGross), bahAcqShare: round2(p.bahAcqShare), bahAdvGross: round2(p.bahAdvGross), bahCut: round2(p.bahAdvGross * R.bahubali.brokerCut), bahDic: round2(p.bahDic), x: round2(x), slab, nextSlabAt: next ? next[0] : null, nextSlabPct: next ? next[1] : null, gapToNext: next && p.salary ? round2(next[0] * p.salary - total) : null, rate, advisoryPayout, acquisitionPayout, saleIncentive: round2(p.saleIncentive), brokerageMerits, saleMerits: round2(p.saleMerits), merits, meritTarget, cutoff, admissible, newAum: round2(p.newAum), newSip: round2(p.newSip), targets: { brokerage: num(k.brokerageX) * p.salary, newAum: num(k.newAumX) * p.salary, sip: num(k.sipX) * p.salary }, payout: admissible ? gross : 0, held: admissible ? 0 : gross, clients: p.clients.size });
  }
  const S = Object.fromEntries(people.map((p) => [p.code, p]));
  const profit = Object.values(C).map((c) => {
    const base = useNet ? c.firmNet : c.gross; const a = c.advisorId; const q = c.acquirerId;
    const advOn = c.book === 'MO' || R.bahubali.inIncentive;
    const advisoryCost = advOn && a && a !== q ? base * (S[a]?.slab || 0) : 0; const acqRate = num(rates[q]?.acqEquity); const acquisitionCost = c.book === 'MO' && q ? acquirerShareMo(acqRate, c.gross, c.brokerShare, R) : 0; // Bahubali: already taken out before firmNet
    const acquirerShare = c.book === 'MO' ? acquisitionCost : c.remisier || 0;
    return { period, book: c.book, clientCode: c.clientCode, clientName: c.clientName, advisorId: a, acquirerId: q, gross: round2(c.gross), brokerShare: round2(c.brokerShare), remisier: round2(c.remisier || 0), advisoryCost: round2(advisoryCost), acquisitionCost: round2(acquisitionCost), acquirerRate: c.book === 'MO' ? acqRate : null, acquirerShare: round2(acquirerShare), firmNet: round2(c.firmNet), earned: round2(c.firmNet - advisoryCost - acquisitionCost), mapped: c.mapped };
  });
  const pendingSales = await col('sales').count({ status: 'Pending' });
  const checks = [
    { check: 'Every client with brokerage is on the client map', ok: profit.every((p) => p.mapped), detail: `${profit.filter((p) => !p.mapped).length} client(s) not on the map` },
    { check: 'No income without an advisor or acquirer', ok: unmapped < 1, detail: `Rs ${round2(unmapped).toLocaleString('en-IN')} from ${unmappedClients.length} client(s)` },
    { check: 'Every mapped code is on the roster', ok: notOnRoster.size === 0, detail: [...notOnRoster].join(', ') || 'all on roster' },
    { check: 'People with advisory brokerage have a salary on record', ok: people.every((p) => !p.advisory || p.hasSalary), detail: people.filter((p) => p.advisory && !p.hasSalary).map((p) => p.code).join(', ') || 'all set' },
    { check: 'No sale declaration is waiting', ok: pendingSales === 0, detail: `${pendingSales} pending` },
    { check: 'Brokerage is loaded for the period', ok: lines.length > 0, detail: `${lines.length} lines` },
  ];
  const raw = Object.values(C); const gross = round2(sum(raw, (c) => c.gross));
  return { period, part, ruleVersion: rules.version, base: R.base, frozenMap: frozen, people: people.sort((a, b) => b.total - a.total), profit, saleLines, unmapped: round2(unmapped), unmappedClients, checks, gross, grossByBook: { MO: round2(sum(raw.filter((c) => c.book === 'MO'), (c) => c.gross)), BAH: round2(sum(raw.filter((c) => c.book === 'BAH'), (c) => c.gross)) }, earned: round2(sum(profit, (p) => p.earned)), payout: round2(sum(people, (p) => p.payout)), held: round2(sum(people, (p) => p.held)) };
}

// Run and store a cycle. A full-month close pays the month less what the first-15-days close already paid.
export async function runCycle(period, part = 'Full month', user) {
  const cycles = col('incentive_cycles'); let cyc = await cycles.findOne({ period, part });
  if (cyc && ['Approved', 'Paid'].includes(cyc.status)) throw new Error(`The ${part} cycle for ${period} is ${cyc.status.toLowerCase()} and locked`);
  const r = await computePeriod(period, part);
  const first = part === 'Full month' ? await cycles.findOne({ period, part: 'First 15 days', status: { $in: ['Approved', 'Paid'] } }) : null;
  const firstPaid = first ? Object.fromEntries((await col('payouts').find({ cycleId: first._id })).map((p) => [p.employeeCode, p.amount])) : {};
  const doc = { period, part, status: 'Review', gross: r.gross, payout: round2(r.payout - sum(Object.values(firstPaid))), unmapped: r.unmapped, checks: r.checks, ruleVersion: r.ruleVersion, base: r.base, people: r.people, grossByBook: r.grossByBook, earned: r.earned, held: r.held, ranAt: now(), ranBy: user?.name || 'System' };
  cyc = cyc ? await cycles.update(cyc._id, doc) : await cycles.insert(doc);
  await col('incentive_lines').removeMany({ cycleId: cyc._id }); await col('payouts').removeMany({ cycleId: cyc._id });
  const lines = []; const pays = []; const R = (await getRules(period)).incentive;
  for (const p of r.people) {
    const L = (kind, base, rate, amount, note, merits) => lines.push({ cycleId: cyc._id, period, employeeCode: p.code, kind, base: round2(base), rate, amount: round2(amount), merits: merits || 0, note });
    if (p.advisory) L('Advisory slab', p.advisory, p.slab, p.advisoryPayout, `x = ${p.x} (advisory ${p.advisory} + acquisition ${p.acquisition}, over salary) gives slab ${(p.slab * 100).toFixed(0)}% on advisory brokerage`);
    if (p.acquisition) {
      const A = R.acquirerShare || {}; const old = A.method === 'gross'; const div = num(A.divisor) || 0.7; const bah = R.bahubali.inIncentive ? p.bahAcqShare : 0; const mo = round2(p.acquisitionPayout - bah); const pc = `${round2(p.rate * 100)}%`;
      if (p.moAcqGross) L('Acquisition', old ? p.moAcqGross : p.acqDicShare, old ? p.rate : p.rate / div, mo, old ? `Personal acquisition rate ${pc} on gross brokerage from clients acquired` : `Motilal Oswal: ${pc} / ${div} x DIC share ${p.acqDicShare} (gross ${p.moAcqGross} less broker sharing ${p.acqBroker})`);
      if (bah) L('Acquisition', bah, 1, bah, 'Bahubali: acquirer share as given in the brokerage file');
    }
    if (p.brokerageMerits || p.saleMerits) L('Merit', p.advGross + p.acqGross, 0, 0, `Brokerage merits ${p.brokerageMerits} (${r.ruleVersion ? 'rule v' + r.ruleVersion : ''} ${DEFAULT_RULES.incentive.brokerageMeritPer1000} per Rs 1,000) + product merits ${p.saleMerits}; target ${p.meritTarget}, cut-off ${p.cutoff}`, p.merits);
    if (!p.admissible) L('Adjustment', p.held, 0, -p.held, `Merits ${p.merits} are below the cut-off ${p.cutoff}: incentive not admissible this cycle`);
    if (firstPaid[p.code]) L('Adjustment', firstPaid[p.code], 0, -firstPaid[p.code], 'Already paid in the first-15-days close');
    const amount = round2(p.payout - (firstPaid[p.code] || 0));
    if (amount || p.merits) pays.push({ cycleId: cyc._id, period, employeeCode: p.code, amount, merits: p.merits, admissible: p.admissible, status: 'Draft' });
  }
  for (const s of r.saleLines) lines.push({ cycleId: cyc._id, period, ...s, merits: 0 });
  const assoc = await associateShares(period, r, cyc._id); lines.push(...assoc.lines); pays.push(...assoc.pays);
  await col('incentive_lines').insertMany(lines); await col('payouts').insertMany(pays);
  if (part === 'Full month') { await col('profitability').removeMany({ period }); await col('profitability').insertMany(r.profit); }
  return { cycle: cyc, result: r };
}
export async function approveCycle(id, user, force) {
  const cyc = await col('incentive_cycles').get(id); if (!cyc) throw new Error('Cycle not found');
  const failed = (cyc.checks || []).filter((c) => !c.ok);
  if (failed.length && !force) throw new Error(`Checks have not passed: ${failed.map((f) => f.check).join('; ')}. The owner may approve with a reason.`);
  if (!(await col('map_snapshots').findOne({ period: cyc.period }))) { const { map } = await mapOf(cyc.period); await col('map_snapshots').insert({ period: cyc.period, map, at: now() }); }
  await col('payouts').updateMany({ cycleId: id }, { status: 'Approved' });
  return col('incentive_cycles').update(id, { status: 'Approved', approvedBy: user?.name || '', closedAt: now(), overrideReason: failed.length ? String(force) : '' });
}
// Pay: bank bulk file, payables, slip to each person's thread.
export async function payCycle(id, user) {
  const cyc = await col('incentive_cycles').get(id); if (!cyc || cyc.status !== 'Approved') throw new Error('Approve the cycle first');
  const pays = (await col('payouts').find({ cycleId: id })).filter((p) => p.amount > 0 && p.status !== 'Held');
  const emps = Object.fromEntries((await col('employees').find({})).map((e) => [e.code, e]));
  const rows = pays.map((p) => ({ code: p.employeeCode, name: emps[p.employeeCode]?.name || p.employeeCode, amount: p.amount, narration: `Incentive ${cyc.period} ${cyc.part}` }));
  const file = toCsv(rows, [{ k: 'code', label: 'Employee code' }, { k: 'name', label: 'Beneficiary' }, { k: 'amount', label: 'Amount' }, { k: 'narration', label: 'Narration' }]);
  for (const p of pays) { await col('payouts').update(p._id, { status: 'Paid', paidOn: today() }); await col('payables').insert({ to: emps[p.employeeCode]?.name || p.employeeCode, kind: emps[p.employeeCode]?.type === 'Associate' ? 'Associate share' : 'Incentive', amount: p.amount, due: today(), status: 'Paid', ref: `cycle ${cyc.period} ${cyc.part}` }); await col('feed').insert({ to: p.employeeCode, kind: 'payslip', at: now(), title: `Incentive paid: ${cyc.period} (${cyc.part})`, body: `Rs ${p.amount.toLocaleString('en-IN')} has been released. Open your statement for the line-by-line working.`, link: '/incentives/position' }); }
  await col('spends').insert({ title: `Incentive payout ${cyc.period} ${cyc.part}`, date: today(), category: 'Salary', amount: round2(sum(pays, (p) => p.amount)), fixed: false, investment: false, status: 'Paid', tag: 'incentive' });
  await col('incentive_cycles').update(id, { status: 'Paid', paidAt: now(), paidBy: user?.name || '' });
  return { file, count: pays.length, total: round2(sum(pays, (p) => p.amount)) };
}

// Live position for one person, with the gap to the next slab and a what-if.
export async function position(code, period, what = {}) {
  const r = await computePeriod(period); let p = r.people.find((x) => x.code === code);
  const emp = await col('employees').findOne({ code }); const rules = await getRules(period);
  if (!p) p = { code, name: emp?.name || code, job: emp?.job || '', advisory: 0, acquisition: 0, total: 0, x: 0, slab: 0, rate: 0, advisoryPayout: 0, acquisitionPayout: 0, saleIncentive: 0, merits: 0, brokerageMerits: 0, saleMerits: 0, meritTarget: 0, cutoff: 0, admissible: true, payout: 0, newAum: 0, newSip: 0, targets: {}, nextSlabAt: rules.incentive.slab[1]?.[0], gapToNext: null, clients: 0 };
  let whatIf = null;
  if (what.brokerage || what.sip || what.lumpsum) {
    const salary = num(emp?.salary); const adv = p.advisory + num(what.brokerage); const total = adv + p.acquisition; const x = salary ? total / salary : 0; const slab = slabFor(x, rules.incentive.slab);
    const isMf = emp?.job === 'mutual fund advisor'; const pct = isMf ? 0.002 : 0.0015;
    const saleInc = num(what.sip) * rules.incentive.saleBase.monthly * pct + num(what.lumpsum) * pct;
    const merits = p.merits + (num(what.brokerage) / 1000) * rules.incentive.brokerageMeritPer1000 + (num(what.sip) / 10000) * 20 + (num(what.lumpsum) / 100000) * 15;
    const payout = round2(adv * slab + p.acquisitionPayout + p.saleIncentive + saleInc);
    whatIf = { x: round2(x), slab, payout, extra: round2(payout - (p.advisoryPayout + p.acquisitionPayout + p.saleIncentive)), merits: round2(merits) };
  }
  return { ...p, period, whatIf, ruleVersion: r.ruleVersion };
}

// RA network: an associate's share by rate card, with an override for the parent. Payout is held if registration has lapsed.
async function associateShares(period, r, cycleId) {
  const assoc = await col('employees').find({ type: 'Associate' }); const cards = await col('rate_cards').find({}); const lines = []; const pays = [];
  if (!cards.length) return { lines, pays };
  const card = (grade, category, level) => cards.filter((c) => (c.grade === grade || c.grade === 'All') && (c.category === category || c.category === 'All') && c.level === level && (!c.from || c.from <= `${period}-31`)).sort((a, b) => String(b.from || '').localeCompare(String(a.from || '')))[0];
  const trail = await col('revenue_lines').find({ kind: 'MF trail', period });
  for (const a of assoc) {
    const own = r.profit.filter((p) => p.acquirerId === a.code || p.advisorId === a.code); const eqBase = sum(own, (p) => p.gross - p.brokerShare - p.remisier);
    const mfBase = sum(trail.filter((t) => t.advisorId === a.code), (t) => t.amount); let amount = 0;
    const eqC = card(a.grade || a.code, 'Equity brokerage', 'Own'); const mfC = card(a.grade || a.code, 'MF trail', 'Own');
    if (eqC && eqBase) { const v = round2(eqBase * num(eqC.pct)); amount += v; lines.push({ cycleId, period, employeeCode: a.code, kind: 'Associate share', base: round2(eqBase), rate: num(eqC.pct), amount: v, merits: 0, note: `Equity share by rate card (${eqC.grade})` }); }
    if (mfC && mfBase) { const v = round2(mfBase * num(mfC.pct)); amount += v; lines.push({ cycleId, period, employeeCode: a.code, kind: 'Associate share', base: round2(mfBase), rate: num(mfC.pct), amount: v, merits: 0, note: `Mutual fund trail share by rate card (${mfC.grade})` }); }
    if (a.parentCode) { const ov = card(a.grade || a.code, 'All', 'Parent override') || card(a.grade || a.code, 'Equity brokerage', 'Parent override'); if (ov && (eqBase + mfBase)) { const v = round2((eqBase + mfBase) * num(ov.pct)); lines.push({ cycleId, period, employeeCode: a.parentCode, kind: 'Associate share', base: round2(eqBase + mfBase), rate: num(ov.pct), amount: v, merits: 0, note: `Override on downline ${a.code}` }); pays.push({ cycleId, period, employeeCode: a.parentCode, amount: v, merits: 0, admissible: true, status: 'Draft', note: 'override' }); } }
    if (amount) { const lapsed = (a.certifications || []).some((c) => c.expiry && c.expiry < today()); pays.push({ cycleId, period, employeeCode: a.code, amount: round2(amount), merits: 0, admissible: !lapsed, status: lapsed ? 'Held' : 'Draft', note: lapsed ? 'Registration lapsed: payout held' : '' }); }
  }
  return { lines, pays };
}
export async function network() {
  const assoc = await col('employees').find({ type: 'Associate' }); const clients = await col('clients').find({});
  return assoc.map((a) => { const mine = clients.filter((c) => (c.owners || []).includes(a.code)); return { code: a.code, name: a.name, parentCode: a.parentCode || '', grade: a.grade || '', clients: mine.length, aum: round2(sum(mine, (c) => c.aumTotal)), sip: round2(sum(mine, (c) => c.sipMonthly)), lapsed: (a.certifications || []).some((c) => c.expiry && c.expiry < today()) }; });
}

// The mutual fund scheme that redemptions cannot game. Works from the transaction feed; every number is a setting.
const IN = ['Purchase', 'SIP Purchase', 'Switch In', 'STP In', 'Transfer In']; const OUT = ['Redemption', 'Switch Out', 'STP Out', 'SWP Out', 'Transfer Out'];
export async function mfScheme(period, params = {}) {
  const rules = await getRules(period); const S = { ...rules.incentive.mfScheme, rate: 0.002, ...params };
  const tx = await col('transactions').find({ date: { $gte: `${period}-01`, $lte: `${period}-31` } });
  const prior = await col('transactions').find({ date: { $gte: shift(period, -S.clawbackMonths), $lt: `${period}-01` } });
  const emps = Object.fromEntries((await col('employees').find({})).map((e) => [e.code, e]));
  const P = {}; const g = (c) => (P[c] = P[c] || { code: c, name: emps[c]?.name || c, inflow: 0, outflow: 0, churnNetted: 0, exempt: 0, clawbackBase: 0, sipStage: 0, trail: 0 });
  const byClient = groupBy(tx.filter((t) => t.advisorId), (t) => `${t.advisorId}|${t.clientId}`);
  for (const [k, list] of Object.entries(byClient)) {
    const p = g(k.split('|')[0]); let inflow = sum(list.filter((t) => IN.includes(t.type)), (t) => t.amount); let out = 0;
    for (const t of list.filter((x) => OUT.includes(x.type))) { if (S.exemptReasons.includes(String(t.reason || '').toLowerCase())) { p.exempt += t.amount; continue; } out += t.amount; }
    const sw = Math.min(sum(list.filter((t) => t.type === 'Switch In'), (t) => t.amount), sum(list.filter((t) => t.type === 'Switch Out'), (t) => t.amount)); // a switch within one client is not new money
    const reds = list.filter((t) => t.type === 'Redemption'); const buys = list.filter((t) => t.type === 'Purchase'); let churn = 0;
    for (const rd of reds) for (const b of buys) if (b.date >= rd.date && (new Date(b.date) - new Date(rd.date)) / 864e5 <= S.churnNetDays) churn += Math.min(rd.amount, b.amount);
    churn = Math.min(churn, inflow, out); inflow -= sw + churn; out -= sw + churn; p.churnNetted += sw + churn; p.inflow += inflow; p.outflow += out;
    // clawback: money that came in during the window and has now left
    const priorIn = sum(prior.filter((t) => t.clientId === list[0].clientId && t.advisorId === p.code && IN.includes(t.type)), (t) => t.amount); p.clawbackBase += Math.min(priorIn, out);
  }
  const sips = await col('sips').find({ kind: 'SIP' });
  for (const s of sips) { if (!s.advisorId || !s.startDate || s.status !== 'Active') continue; const age = monthsBetween(s.startDate.slice(0, 7), period); const st = S.sipStages.find(([m]) => m === age); if (st) g(s.advisorId).sipStage += num(s.amount) * rules.incentive.saleBase.monthly * S.rate * st[1]; }
  for (const t of await col('revenue_lines').find({ kind: 'MF trail', period })) if (t.advisorId) g(t.advisorId).trail += num(t.amount);
  const carry = (await getSetting('mf_deficit')) || {}; const out = [];
  for (const p of Object.values(P)) {
    const net = p.inflow - p.outflow; const deficit = S.carryForwardDeficit ? num(carry[p.code]) : 0; const base = Math.max(0, net - deficit);
    const book = sum(await col('clients').find({ owners: p.code }), (c) => c.aumMf); const redRatio = book ? p.outflow / book : 0;
    const mult = redRatio <= S.retention.maxRedemptionRatio ? S.retention.multiplier : 1; const share = num(S.trailShare[emps[p.code]?.job]);
    const clawback = round2(p.clawbackBase * S.rate); const payout = round2(base * S.rate * mult + p.sipStage + p.trail * share - clawback);
    out.push({ ...p, net: round2(net), deficitBroughtForward: round2(deficit), base: round2(base), redemptionRatio: redRatio, multiplier: mult, trailShare: round2(p.trail * share), clawback, payout, deficitCarried: round2(Math.max(0, deficit - net)) });
  }
  return { period, params: S, people: out.sort((a, b) => b.payout - a.payout), total: round2(sum(out, (p) => p.payout)), transactions: tx.length };
}
// Replay a proposed scheme over the last 12 months before it goes live.
export async function replay(params = {}, months = 12, end = today().slice(0, 7)) {
  const out = []; for (let i = months - 1; i >= 0; i--) { const p = shift(end, -i).slice(0, 7); const r = await mfScheme(p, params); out.push({ period: p, total: r.total, people: r.people.length, transactions: r.transactions, top: r.people.slice(0, 5).map((x) => ({ code: x.code, name: x.name, payout: x.payout })) }); }
  return { months: out, total: round2(sum(out, (m) => m.total)), params };
}
function shift(period, n) { const [y, m] = period.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; }
function monthsBetween(a, b) { const [ya, ma] = a.split('-').map(Number); const [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); }
export const periodsWithData = async () => (await col('brokerage_lines').distinct('period')).sort();

// A declared sale is checked against the transaction feed and approved the same day when it matches.
export async function verifySale(sale) {
  if (!sale.clientId) return { matched: false, why: 'Client code is not on the map' };
  const from = String(sale.investDate || sale.declaredOn || '').slice(0, 10); if (!from) return { matched: false, why: 'No investment date' };
  const lo = new Date(new Date(from) - 5 * 864e5).toISOString().slice(0, 10); const hi = new Date(+new Date(from) + 7 * 864e5).toISOString().slice(0, 10);
  const tx = await col('transactions').find({ clientId: sale.clientId, date: { $gte: lo, $lte: hi } });
  const hit = tx.find((t) => IN.includes(t.type) && Math.abs(num(t.amount) - num(sale.amount)) <= Math.max(1, num(sale.amount) * 0.01));
  return hit ? { matched: true, transactionId: hit._id } : { matched: false, why: tx.length ? 'No transaction of this amount near the date' : 'No transaction feed for this client and date yet' };
}
export async function approveSale(id, user, { pct, note, auto } = {}) {
  const s = await col('sales').get(id); if (!s) throw new Error('Sale not found');
  const emp = await col('employees').findOne({ code: s.advisorId }); const products = await col('products').find({ kind: 'rule' }); const rules = await getRules();
  const c = computeSale(s, products, emp, rules); const finalPct = pct == null || pct === '' ? c.pctSuggested : num(pct);
  return col('sales').update(id, { status: 'Approved', annualised: c.annualised, suggestedPct: c.pctSuggested, finalPct, baseType: c.baseType, incentiveBase: c.baseType === 'new investment' ? c.base : 0, incentiveAmount: c.baseType === 'new investment' ? round2(c.base * finalPct) : 0, approvalNote: note || (auto ? 'Matched to the transaction feed' : ''), approvedBy: user?.name || 'System', approvedOn: now().slice(0, 19), verified: !!auto });
}

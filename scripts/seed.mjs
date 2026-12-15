// Seed: loads the firm's ORIGINAL data exactly as it is.
//   seed-data/appscript_CRM.xlsx      the CRM workbook (clients of all three books, roster, sales, notes, tasks, campaigns, attendance, rules)
//   seed-data/incentive_engine.xlsx   the incentive workbook (slab table, personal rates, October brokerage of both brokers)
//   seed-data/software.json           masters and totals read from WealthElite and DIC Wealth
// One person is stored once: the same PAN (or the same mobile and name) across the books becomes one client.
// Older copies and derived tabs inside the workbooks are skipped. Run it again any time: nothing is duplicated.
//   npm run seed            load or refresh
//   npm run seed -- --fresh wipe the database first, then load
import '../server/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, closeDb, col, dropAll, getSetting, setSetting, dbMode } from '../server/db.js';
import { ensureAdmin } from '../server/auth.js';
import { ensureDefaults } from '../server/setup.js';
import { importWorkbook } from '../server/engines/importers.js';
import { runCycle, periodsWithData, getRules } from '../server/engines/incentive.js';
import { recomputeAll } from '../server/engines/insight.js';
import { normName, now, today } from '../shared/util.js';

const DIR = path.resolve('seed-data'); const log = (...a) => console.log(...a);
const t0 = Date.now();
await initDb();
log(`Database: ${dbMode() === 'mongo' ? 'MongoDB' : 'local file store (.data) - set MONGODB_URI in .env to use MongoDB'}`);
if (process.argv.includes('--fresh')) { await dropAll(); log('Wiped.'); }
await ensureDefaults(); await ensureAdmin();

for (const f of ['appscript_CRM.xlsx', 'incentive_engine.xlsx']) {
  const p = path.join(DIR, f);
  if (!fs.existsSync(p)) { log(`! ${f} is not in seed-data/ - skipped`); continue; }
  log(`\nLoading ${f} ...`);
  const { report, identity } = await importWorkbook(fs.readFileSync(p), f, { name: 'Seed' });
  for (const r of report) log(`  ${String(r.sheet).padEnd(30)} ${String(r.status).padEnd(14)} ${r.kind.padEnd(18)} ${r.inserted != null ? `new ${r.inserted}` : ''}${r.updated ? ` updated ${r.updated}` : ''}${r.tasks ? ` tasks ${r.tasks}` : ''}${r.archived ? ` archived ${r.archived}` : ''}${r.note ? ` (${r.note})` : ''}`);
  if (identity) log(`  People: ${identity.accounts} accounts -> ${identity.clients} clients (new ${identity.created}), ${identity.households} families, ${identity.review} pairs for review`);
}

// Masters and totals from the two software. Client rows are NOT loaded again: the MF sheet already carries them.
const swFile = path.join(DIR, 'software.json');
if (fs.existsSync(swFile)) {
  const sw = JSON.parse(fs.readFileSync(swFile, 'utf8')); const we = sw.wealthelite; const emps = await col('employees').find({});
  const byName = new Map(emps.map((e) => [normName(e.name), e.code]));
  for (const [code, name, aum] of we.aumByBroker) await col('mf_brokers').upsert({ code, asOf: sw.asOf }, { name, aum, weight: aum / we.dashboard.aum, employeeCode: byName.get(normName(name)) || '' });
  for (const [code, inflow] of we.monthlyMis.topInflow) { const b = we.aumByBroker.find((x) => x[0] === code); await col('mis_monthly').upsert({ code, month: we.monthlyMis.month }, { name: b ? b[1] : code, inflow, outflow: 0, net: inflow }); }
  await col('mis_monthly').upsert({ code: 'ALL', month: we.monthlyMis.month }, { name: 'All sub-brokers', inflow: we.monthlyMis.inflow, outflow: we.monthlyMis.outflow, net: we.monthlyMis.inflow - we.monthlyMis.outflow, inflowByType: we.monthlyMis.inflowByType, outflowByType: we.monthlyMis.outflowByType });
  await setSetting('source_snapshots', { asOf: sw.asOf, wealthelite: { ...we.dashboard, last30: we.last30, sipReport: we.sipReport, cities: we.cities }, dicwealth: { ...sw.dicwealth.dashboard, amcAum: sw.dicwealth.amcAum } });
  await setSetting('org', { arn: we.arn, branches: we.branches.map(([name, code]) => ({ name, code })), rms: we.rms.map(([name, code]) => ({ name, code })) });
  log(`\nSoftware masters: ${we.aumByBroker.length} sub-broker AUM rows, ${we.branches.length} branches, monthly MIS ${we.monthlyMis.month}, totals of WealthElite and DIC Wealth kept for reconciliation.`);
}

// Settings that come out of the data itself
const rules = await getRules();
const bah = await col('brokerage_lines').find({ book: 'BAH' }); const accB = new Map((await col('accounts').find({ book: 'BAH' })).map((a) => [a.code, a]));
const own = {}; for (const l of bah) { const q = accB.get(l.clientCode)?.acquirerId; if (!q || !l.total) continue; const o = (own[q] = own[q] || [0, 0]); o[1]++; if (Math.abs(l.share / l.total - rules.incentive.bahubali.ownShare) < 0.006) o[0]++; }
const firmCodes = Object.entries(own).filter(([, [a, b]]) => b >= 5 && a / b >= 0.8).map(([c]) => c);
if (firmCodes.length && !rules.incentive.bahubali.firmCodes?.length) { rules.incentive.bahubali.firmCodes = firmCodes; await setSetting('rules', rules); }
const att = await col('attendance').find({}); const spots = {};
for (const a of att) { const m = String(a.inLoc || '').match(/^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/); if (m) { const k = `${Number(m[1]).toFixed(3)},${Number(m[2]).toFixed(3)}`; spots[k] = (spots[k] || 0) + 1; } }
const topSpot = Object.entries(spots).sort((a, b) => b[1] - a[1])[0];
if (topSpot && !(await col('geofences').findOne({ kind: 'Office' }))) { const [lat, lng] = topSpot[0].split(',').map(Number); await col('geofences').insert({ name: 'Head office', kind: 'Office', lat, lng, radius: rules.hr.geofenceMeters }); rules.hr.office = { lat, lng, name: 'Head office' }; await setSetting('rules', rules); }

// Engine: every month that has brokerage, then tiers, scores, segments, data quality, targets
for (const period of await periodsWithData()) {
  try { const { result } = await runCycle(period, 'Full month', { name: 'Seed' }); log(`\nIncentive ${period}: brokerage Rs ${result.gross.toLocaleString('en-IN')} (MO ${result.grossByBook.MO.toLocaleString('en-IN')}, Bahubali ${result.grossByBook.BAH.toLocaleString('en-IN')}), ${result.profit.length} client profitability rows, unmapped Rs ${result.unmapped.toLocaleString('en-IN')}`); } catch (e) { log(`Incentive ${period}: ${e.message}`); }
}
const ins = await recomputeAll(); log(`\nScores: ${ins.clients} clients tiered, ${ins.segments} segments, ${ins.dq} data-quality issues, ${ins.targets} targets set.`);
await setSetting('seeded', { at: now(), day: today() });

const n = async (c, f) => col(c).count(f || {});
log('\n== In the database ==');
log(`Accounts   MO ${await n('accounts', { book: 'MO' })} | Bahubali ${await n('accounts', { book: 'BAH' })} | MF ${await n('accounts', { book: 'MF' })}`);
log(`Clients    ${await n('clients')} people (with PAN ${await n('clients', { pan: { $ne: '' } })}), ${await n('households')} families`);
log(`Team       ${await n('employees')} on the roster | users ${await n('users')} (admin only: ${(await col('users').find({ role: 'admin' })).map((u) => u.email).join(', ')})`);
log(`Activity   sales ${await n('sales')} | notes ${await n('notes')} | tasks ${await n('tasks')} | leads ${await n('leads')} | onboarding ${await n('onboarding')} | campaigns ${await n('campaigns')} with ${await n('campaign_members')} members | attendance ${await n('attendance')}`);
log(`Brokerage  ${await n('brokerage_lines')} lines | profitability ${await n('profitability')} rows | products ${await n('products')} rules`);
log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
await closeDb();

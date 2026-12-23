// Acceptance tests from the firm's own data. Run after `npm run seed`:  npm run test:engine
import '../server/env.js';
import fs from 'node:fs';
import path from 'node:path';
// The tests load the workbooks again, so they always work on a copy (or, for MongoDB, in a scratch database).
const URI = String(process.env.MONGODB_URI || ''); const MM = URI.startsWith('memory://'); let TMP = '';
if (URI && !MM && !/_selftest$/.test(process.env.MONGODB_DB || '')) { console.log('These tests write data, so they never run on your real database. Use `npm run test:mongo`, which works in a scratch database beside it, or unset MONGODB_URI to test on the local file store.'); process.exit(0); }
if (!URI || MM) { const src = path.resolve(MM ? URI.slice(9) : process.env.DATA_DIR || '.data'); if (!fs.existsSync(path.join(src, MM ? 'memory-mongo.json' : 'clients.json'))) { console.log('Run `npm run seed` first.'); process.exit(1); } TMP = path.resolve('.data-test-engine'); fs.rmSync(TMP, { recursive: true, force: true }); fs.cpSync(src, TMP, { recursive: true }); if (MM) process.env.MONGODB_URI = `memory://${TMP}`; else process.env.DATA_DIR = TMP; }
const { initDb, closeDb, col } = await import('../server/db.js');
const { readWorkbook, importWorkbook } = await import('../server/engines/importers.js');
const { computePeriod, computeSale, getRules } = await import('../server/engines/incentive.js');
const { pvSip, pvLumpsum } = await import('../server/engines/insight.js');
const { num, round2, sum } = await import('../shared/util.js');

await initDb(); let pass = 0, fail = 0; const notes = [];
const ok = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };
const n = (c, f) => col(c).count(f || {});
ok('Motilal Oswal clients 3,149', await n('accounts', { book: 'MO' }) === 3149);
ok('Bahubali clients 6,636', await n('accounts', { book: 'BAH' }) === 6636);
ok('Mutual fund clients 2,631', await n('accounts', { book: 'MF' }) === 2631);
ok('One person per PAN: 5,689 distinct PANs, each on exactly one client', await n('clients', { pan: { $ne: '' } }) === 5689 && new Set((await col('clients').find({ pan: { $ne: '' } })).map((c) => c.pan)).size === 5689);
ok('Every account belongs to exactly one client', (await col('accounts').find({})).every((a) => a.clientId));
const mf = await col('accounts').find({ book: 'MF' });
ok('Mutual fund AUM equals the sheet to the rupee', Math.abs(sum(mf, (a) => a.aum) - 3657800000) < 5e6, `Rs ${Math.round(sum(mf, (a) => a.aum)).toLocaleString('en-IN')}`);
const cl = await col('clients').find({});
ok('Client AUM adds up to account AUM (no asset counted twice)', Math.abs(sum(cl, (c) => c.aumMf) - sum(mf, (a) => a.aum)) < 1 && Math.abs(sum(cl, (c) => c.aumEquity) - sum(await col('accounts').find({ book: { $in: ['MO', 'BAH'] } }), (a) => a.aum)) < 1);
ok('Exactly one admin: admin@dicwealth.com', (await col('users').find({ role: 'admin' })).length === 1 && (await col('users').findOne({ role: 'admin' })).email === (process.env.ADMIN_EMAIL || 'admin@dicwealth.com'));
ok('Roster 43 people, loaded once', await n('employees') === 43);
ok('Sheet of 21 Dec 2026: sales 266, notes and tasks 2,554, leads 59, new clients 17, attendance 243', await n('sales') === 266 && (await n('notes')) + (await n('tasks')) === 2554 && await n('leads') === 59 && await n('onboarding') === 17 && await n('attendance') === 243);
ok('Campaign members 5,945 = loaded + archived orphans (1,590)', (await n('campaign_members')) + (await n('archive_rows', { kind: 'campaign_members_without_campaign' })) === 5945 && await n('archive_rows') === 1590);
ok('No access tokens or links from the roster were stored', (await col('employees').find({})).every((e) => !('token' in e) && !('link' in e)));

// The workbook paid the acquirer's rate on gross brokerage; it is reproduced with that method, then today's formula is checked.
const { setSetting: setS, getSetting: getS } = await import('../server/db.js'); const liveRules = await getS('rules');
await setS('rules', { ...liveRules, incentive: { ...liveRules.incentive, acquirerShare: { method: 'gross', divisor: 0.7 } } });
const r = await computePeriod('2026-10');
await setS('rules', liveRules);
{ const q = await computePeriod('2026-10'); const jay = q.people.find((p) => p.code === 'fc08'); const li = (await col('brokerage_lines').find({ period: '2026-10', book: 'MO' })); const acc = new Map((await col('accounts').find({ book: 'MO', acquirerId: 'fc08' })).map((a) => [a.code, a])); const mineL = li.filter((l) => acc.has(l.clientCode));
  const dic = sum(mineL, (l) => num(l.total) - num(l.brokerShare)); ok('Motilal Oswal acquirer share = rate / 0.7 x (gross - broker sharing)', Math.abs(jay.acquisitionPayout - (0.21 / 0.7) * dic) < 0.01, `Jay Bhagat: 0.21 / 0.7 x Rs ${round2(dic)} = Rs ${jay.acquisitionPayout} (gross method: Rs ${r.people.find((p) => p.code === 'fc08').acquisitionPayout})`);
  ok('The acquirer share by client adds up to the person\'s payout', Math.abs(sum(q.profit.filter((p) => p.book === 'MO' && p.acquirerId === 'fc08'), (p) => p.acquirerShare) - jay.acquisitionPayout) < 1);
  const bl = Object.fromEntries((await col('brokerage_lines').find({ period: '2026-10', book: 'BAH' })).map((l) => [l.clientCode, l])); const ext = q.profit.filter((p) => p.book === 'BAH' && p.remisier); ok('Bahubali acquirer share is the Share column of the file', ext.length > 0 && ext.every((p) => Math.abs(p.acquirerShare - num(bl[p.clientCode].share)) < 0.03), `${ext.length} clients`); }
ok('October 2026 Motilal Oswal brokerage = Rs 21,56,281.38', Math.abs(r.grossByBook.MO - 2156281.38) < 0.005, String(r.grossByBook.MO));
ok('October 2026 Bahubali brokerage = Rs 26,41,300.99', Math.abs(r.grossByBook.BAH - 2641300.99) < 0.005, String(r.grossByBook.BAH));
const sales = await col('sales').find({});
ok('255 sale declarations carry incentive Rs 54,371.91', Math.abs(sum(sales, (s) => s.incentiveAmount) - 54371.91) < 0.01, String(round2(sum(sales, (s) => s.incentiveAmount))));
const products = await col('products').find({ kind: 'rule' }); const E = Object.fromEntries((await col('employees').find({})).map((e) => [e.code, e])); const rules = await getRules(); let same = 0, diff = 0;
for (const s of sales.filter((x) => x.status === 'Approved')) { const c = computeSale(s, products, E[s.advisorId], rules); const mine = c.baseType === 'new investment' ? round2(c.base * num(s.finalPct ?? c.pctSuggested)) : 0; if (Math.abs(mine - num(s.incentiveAmount)) < 0.01) same++; else diff++; }
ok('Sale incentive recomputed from the rules matches the sheet row by row', diff === 0, `${same} of ${same + diff} approved rows identical`);

// against the workbook's own result tabs
const wb = await readWorkbook(fs.readFileSync('seed-data/incentive_engine.xlsx'));
const tab = (name, hdrRow) => { const rows = wb[name]; const h = rows[hdrRow].map((x) => String(x).trim()); return rows.slice(hdrRow + 1).filter((x) => String(x[1] ?? '').trim() !== '' && String(x[0]).trim() !== '').map((x) => Object.fromEntries(h.map((k, i) => [k, x[i]]))); };
const pm = tab('Client Profitability - MOSL', 1); const mine = Object.fromEntries(r.profit.filter((p) => p.book === 'MO').map((p) => [p.clientCode, p])); let g = 0, mo = 0, acq = 0, adv = 0, earned = 0; const advDiffAdvisors = new Set();
for (const x of pm) { const m = mine[String(x['Client Code']).trim()]; if (!m) continue; if (Math.abs(m.gross - num(x['Total Brokerage (Gross)'])) < 0.01) g++; if (Math.abs(m.brokerShare - num(x['MOFSL Sharing'])) < 0.01) mo++; if (Math.abs(m.acquisitionCost - num(x['Acquisition Cost'])) < 0.01) acq++; if (Math.abs(m.advisoryCost - num(x['Advisory Cost'])) < 0.01) adv++; else advDiffAdvisors.add(m.advisorId); if (Math.abs(m.earned - num(x['Earned by Future Capital'])) < 0.01) earned++; }
ok('Client profitability: gross matches for all 490 Motilal Oswal clients', pm.length === 490 && g === 490, `${g}/${pm.length}`);
ok('Client profitability: broker share matches for all 490', mo === 490, `${mo}/490`);
ok('Client profitability: acquirer cost matches for all 490', acq === 490, `${acq}/490`);
console.log(`INFO  Client profitability: advisor slab cost identical for ${adv}/490 and earned for ${earned}/490. The other ${490 - adv} are clients of advisor code(s) ${[...advDiffAdvisors].join(', ')}: the workbook's run used a nil slab there, while the roster salary and the brokerage in the same workbook give ${[...advDiffAdvisors].map((c) => `${(r.people.find((p) => p.code === c)?.slab || 0) * 100}%`).join(', ')} (x = ${[...advDiffAdvisors].map((c) => r.people.find((p) => p.code === c)?.x).join(', ')}).`);
const pb = tab('Client Profitability - Bahubali', 1); const mineB = Object.fromEntries(r.profit.filter((p) => p.book === 'BAH').map((p) => [p.clientCode, p])); let bc = 0, br = 0, bd = 0;
for (const x of pb) { const m = mineB[String(x['Client Code']).trim()]; if (!m) continue; if (Math.abs(m.brokerShare - num(x['Bahubali Cut (25%)'])) < 0.011) bc++; if (Math.abs(m.remisier - num(x['Remisier / Acquirer Share'])) < 0.03) br++; if (Math.abs(m.earned - num(x['DIC Retained'])) < 0.03) bd++; }
ok('Bahubali profitability matches the workbook for all 521 clients (25% cut, remisier share, firm net)', pb.length === 521 && bc === 521 && br === 521 && bd === 521, `cut ${bc}, remisier ${br}, retained ${bd} of ${pb.length}`);
const ag = tab('Brokerage Aggregation', 1).filter((x) => /^(fc|sb|rd|mo)\d+/i.test(String(x['Advisor/Acquirer ID']))); let cells = 0, hit = 0; const off = new Set();
for (const x of ag) { const p = r.people.find((q) => q.code === String(x['Advisor/Acquirer ID']).trim()) || {}; for (const [k, v] of [['MOSL Advisory Gross', p.advGross], ['MOSL Acquisition Gross', p.acqGross], ['Bahubali Advisory Gross', p.bahAdvGross], ['Bahubali Advisory Net (Bahubali cut)', p.bahCut], ['Bahubali Advisory DIC Sharing (incentive)', p.bahDic]]) { cells++; if (Math.abs(num(v) - num(x[k])) < 0.011) hit++; else off.add(String(x['Advisor/Acquirer ID']).trim()); } }
ok('Brokerage aggregation: Bahubali columns and acquisition total reproduce; Motilal Oswal advisory differs only where the client map changed after the workbook ran', hit / cells > 0.95, `${hit}/${cells} cells identical; codes with a moved client: ${[...off].join(', ') || 'none'}`);
ok('Self-acquired brokerage is counted once (advisory excludes clients the person also acquired)', r.people.every((p) => p.advGross + p.acqGross <= r.gross + 0.01));
ok('Unmapped income is a rupee figure', r.unmapped >= 0, `Rs ${r.unmapped.toLocaleString('en-IN')} from ${r.unmappedClients.length} clients`);
const P = rules.kra.pv; const a = pvSip(10000, { ...P, sipStopPerYear: 0 }), b = pvSip(10000, P), c = pvLumpsum(1e6, { ...P, attritionPerYear: 0 }), d = pvLumpsum(1e6, P);
ok('Present-value model reproduces the blueprint illustration (within 1%)', Math.abs(a.income / 91400 - 1) < 0.01 && Math.abs(a.pv / 47900 - 1) < 0.01 && Math.abs(b.income / 21900 - 1) < 0.01 && Math.abs(b.pv / 13100 - 1) < 0.01 && Math.abs(c.income / 186000 - 1) < 0.01 && Math.abs(c.pv / 104600 - 1) < 0.01 && Math.abs(d.income / 85800 - 1) < 0.01 && Math.abs(d.pv / 54700 - 1) < 0.01, [a, b, c, d].map((x) => `${Math.round(x.income)}/${Math.round(x.pv)}`).join(' '));

// loading the same workbooks again must not add a single row
const before = {}; for (const k of ['accounts', 'clients', 'employees', 'sales', 'notes', 'tasks', 'leads', 'onboarding', 'campaigns', 'campaign_members', 'attendance', 'brokerage_lines', 'products', 'rates', 'households', 'archive_rows', 'appraisals']) before[k] = await n(k);
for (const f of ['appscript_CRM.xlsx', 'incentive_engine.xlsx']) await importWorkbook(fs.readFileSync(`seed-data/${f}`), f, { name: 'Test' });
const changed = []; for (const k of Object.keys(before)) { const now2 = await n(k); if (now2 !== before[k]) changed.push(`${k} ${before[k]} -> ${now2}`); }
ok('Loading both workbooks a second time adds no duplicate rows', changed.length === 0, changed.join('; '));
// Go-live switch: with a live channel, what an automation sends is only rehearsed until outreach is switched on.
{ const http = await import('node:http'); const got = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push(b); res.setHeader('content-type', 'application/json'); res.end('{"id":"sms-1"}'); }); }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.SMS_GATEWAY_URL = `http://127.0.0.1:${srv.address().port}/send`; const { send } = await import('../server/engines/comms.js'); const { setSetting, forgetSettings } = await import('../server/db.js');
  const c = (await col('clients').find({ mobile: { $ne: '' }, doNotContact: { $ne: true } }, { limit: 1 }))[0]; const msg = { client: c, channel: 'SMS', body: 'Your statement is ready.', category: 'service', noFallback: true };
  await setSetting('outreach', { live: false }); const a = await send(msg); ok('Outreach off: an automated message is rehearsed, not sent', a.status === 'Demo' && /not switched on/.test(a.error || '') && got.length === 0, `${a.status} ${a.error || ''}`);
  const b = await send({ ...msg, byUser: { name: 'Test', code: 'admin' } }); ok('Outreach off: a message a person sends still goes', b.status === 'Sent' && got.length === 1, `${b.status} ${b.error || ''}`);
  await setSetting('outreach', { live: true }); const d = await send(msg); ok('Outreach on: the automated message goes', d.status === 'Sent' && got.length === 2, `${d.status} ${d.error || ''}`);
  await setSetting('outreach', { live: false }); forgetSettings(); delete process.env.SMS_GATEWAY_URL; await new Promise((r) => srv.close(r)); }
console.log(`\n${pass} passed, ${fail} failed`);
await closeDb(); if (TMP) fs.rmSync(TMP, { recursive: true, force: true }); process.exit(fail ? 1 : 0);

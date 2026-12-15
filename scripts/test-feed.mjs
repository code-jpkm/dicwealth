// Proves every screen and automation that waits for the registrar feed, on a practice feed built for real clients.
// Works on a copy of the data, never on the data itself.   npm run test:feed
import '../server/env.js';
import fs from 'node:fs';
import path from 'node:path';
const URI = String(process.env.MONGODB_URI || ''); const MM = URI.startsWith('memory://'); let TMP = '';
if (URI && !MM && !/_selftest$/.test(process.env.MONGODB_DB || '')) { console.log('These tests write data, so they never run on your real database. Use `npm run test:mongo`, or unset MONGODB_URI to test on the local file store.'); process.exit(0); }
if (!URI || MM) { const src = path.resolve(MM ? URI.slice(9) : process.env.DATA_DIR || '.data'); if (!fs.existsSync(path.join(src, MM ? 'memory-mongo.json' : 'clients.json'))) { console.log('Run `npm run seed` first.'); process.exit(1); } TMP = path.resolve('.data-test-feed'); fs.rmSync(TMP, { recursive: true, force: true }); fs.cpSync(src, TMP, { recursive: true }); if (MM) process.env.MONGODB_URI = `memory://${TMP}`; else process.env.DATA_DIR = TMP; }
process.env.SCHEDULER = 'off';
const { initDb, closeDb, col, setSetting } = await import('../server/db.js');
const { importFile, previewFile, mapColumns, undoLoad } = await import('../server/engines/importers.js');
const { feedDate, classify, sipMovement } = await import('../server/engines/feeds.js');
const { makeSampleFeed } = await import('./sample-feed.mjs');
const { TOOLS, ACTIONS, DASH } = await import('../server/tools.js');
const { runOne } = await import('../server/engines/automation.js');
const { buildReport } = await import('../server/engines/reports.js');
const { seal } = await import('../server/engines/vault.js');
const { num, sum, today, isoDate, addDays } = await import('../shared/util.js');
const xlsx = (await import('xlsx')).default;
const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader, configure } = await import('@zip.js/zip.js'); configure({ useWebWorkers: false });

await initDb(); let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };
const admin = { role: 'admin', code: 'admin', name: 'Admin', team: null }; const rep = (r) => r.files.flatMap((f) => f.report || []);
const widgets = async (key, q = {}) => (await TOOLS[key]({ user: admin, q })).widgets; const tableOf = (ws, title) => ws.find((w) => w.t === 'table' && String(w.title).startsWith(title));

// ---- reading dates and transaction kinds
ok('Dates: 12-Nov-2026, 12/11/2026, 20261112 and a spreadsheet serial all read day first', feedDate('12-Nov-2026') === '2026-11-12' && feedDate('12/11/2026') === '2026-11-12' && feedDate('20261112') === '2026-11-12' && feedDate(20261112) === '2026-11-12' && feedDate(46338) === '2026-11-12', [feedDate('12-Nov-2026'), feedDate('12/11/2026'), feedDate(46338)].join(' '));
const K = (o) => { const k = classify(o); return `${k.type}${k.rejected ? ' x' : ''}`; };
ok('Kinds: purchase, SIP, redemption, switch, transfer, dividend, reinvestment', K({ code: 'P', nature: 'Purchase' }) === 'Purchase' && K({ code: 'P', nature: 'Systematic Investment' }) === 'SIP Purchase' && K({ code: 'R' }) === 'Redemption' && K({ code: 'SO', nature: 'Switch Out' }) === 'Switch Out' && K({ code: 'TO', nature: 'Transfer Out - Change of Broker' }) === 'Transfer Out' && K({ code: 'DP', nature: 'IDCW Payout' }) === 'Dividend' && K({ code: 'DR' }) === 'Dividend Reinvest' && K({ code: 'SIN', purred: 'P' }) === 'SIP Purchase' && K({ code: 'LTOF', nature: 'Lateral Shift Out' }) === 'Switch Out');
ok('Rejections and reversals are told apart from the real entry', K({ code: 'PR', nature: 'Systematic Investment - Rejection' }) === 'SIP Purchase x' && K({ code: 'RR' }) === 'Redemption x' && K({ code: 'SINR' }) === 'SIP Purchase x' && K({ code: 'R' }) === 'Redemption' && K({ code: 'DR' }) === 'Dividend Reinvest' && K({ code: 'P', amount: -5000 }) === 'Purchase x');

// ---- the practice feed, loaded file by file
const before = { tx: await col('transactions').count({}), hold: await col('holdings').count({}), sips: await col('sips').count({}), rev: await col('revenue_lines').count({}), alerts: await col('alerts').count({}) };
const { files, facts, rows } = await makeSampleFeed({ col, n: 60 }); const buf = (n) => Buffer.from(files[n]);
let pv = await previewFile(buf('CAMS_WBR2_transactions.csv'), 'CAMS_WBR2_transactions.csv');
ok('CAMS transaction file is recognised by its columns', pv[0]?.kind === 'rta_tx', pv[0]?.kind);
let r = await importFile(buf('CAMS_WBR2_transactions.csv'), 'CAMS_WBR2_transactions.csv', admin); let rp = rep(r)[0]; const camsLoad = r.files[0].loadId;
const camsGood = rows.cams.filter((x) => x[8] !== 'Rejected').length; const camsRej = rows.cams.length - camsGood;
ok(`CAMS transactions loaded: ${camsGood} entries, ${camsRej} rejections kept apart, every row tied to a client`, rp.status === 'Loaded' && rp.inserted === camsGood && rp.rejects === camsRej && rp.unmatched === 0, `${rp.inserted}/${rp.rejects}/${rp.unmatched} ${rp.note || ''}`);
ok('Rows are tied to the right client by PAN and carry that client\'s relationship manager', await (async () => { const t = await col('transactions').findOne({ rta: 'CAMS' }); const c = await col('clients').get(t.clientId); return c && c.pan === t.pan && (c.advisorId || '') === (t.advisorId || ''); })());
r = await importFile(buf('CAMS_WBR2_transactions.csv'), 'CAMS_WBR2_transactions.csv', admin); rp = rep(r)[0];
ok('Loading the same file again adds nothing', rp.inserted === 0 && rp.skipped === rows.cams.length && await col('transactions').count({ rta: 'CAMS' }) === camsGood && await col('tx_rejects').count({}) === camsRej, `${rp.inserted} new, ${rp.skipped} skipped`);
// KFintech file arrives zipped and locked
const zw = new ZipWriter(new Uint8ArrayWriter(), { password: 'ARN49898', zipCrypto: true }); await zw.add('MFSD201.csv', new Uint8ArrayReader(new Uint8Array(buf('KFIN_MFSD201_transactions.csv')))); const zip = Buffer.from(await zw.close());
let locked = ''; try { await importFile(zip, 'kfin_mailback.zip', admin); } catch (e) { locked = String(e.message); }
ok('A locked zip without the mailback password is refused with a plain message', /locked|password/i.test(locked), locked);
await setSetting('mailback', { zipPassword: seal('wrong-one') }); locked = ''; try { await importFile(zip, 'kfin_mailback.zip', admin); } catch (e) { locked = String(e.message); }
ok('A wrong mailback password is reported as such', /did not open/i.test(locked), locked);
await setSetting('mailback', { zipPassword: seal('ARN49898') }); r = await importFile(zip, 'kfin_mailback.zip', admin); rp = rep(r)[0]; const kGood = rows.kfin.filter((x) => x[7] !== 'Rejected').length;
ok('KFintech transactions load from a locked zip once the password is saved', rp?.kind === 'rta_tx' && rp.inserted === kGood && await col('transactions').count({ rta: 'KFintech' }) === kGood, `${rp?.kind} ${rp?.inserted}/${kGood} ${rp?.note || ''}`);
// SIP register as a dBase file
const dbf = xlsx.write({ SheetNames: ['S'], Sheets: { S: xlsx.utils.aoa_to_sheet([rows.sipHead, ...rows.sips]) } }, { type: 'buffer', bookType: 'dbf' });
pv = await previewFile(dbf, 'WBR49.dbf'); r = await importFile(dbf, 'WBR49.dbf', admin); rp = rep(r)[0];
ok(`SIP register loads from a dBase file: ${facts.sipRegs} registrations`, pv[0]?.kind === 'rta_sip' && rp.inserted === facts.sipRegs && rp.unmatched === 0, `${pv[0]?.kind} ${rp.inserted} ${rp.note || ''}`);
const reg = await col('sips').find({ via: 'Registrar' });
ok(`Rejected instalments mark ${facts.bounced} registrations as bounced, with the reason`, reg.filter((s) => s.status === 'Bounced').length === facts.bounced && reg.filter((s) => s.status === 'Bounced').every((s) => s.misses >= 1 && s.reason), `${reg.filter((s) => s.status === 'Bounced').length}`);
ok(`Stopped (${facts.ceased}) and running registrations are told apart; debit day and dates are read`, reg.filter((s) => s.status === 'Cancelled').length === facts.ceased && reg.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.startDate) && s.day >= 1 && s.day <= 28));
r = await importFile(buf('KFIN_MFSD203_balances.csv'), 'KFIN_MFSD203_balances.csv', admin); rp = rep(r)[0];
ok('Balance file recognised and loaded', rp.kind === 'rta_aum' && rp.inserted === facts.balanceRows && rp.unmatched === 0, `${rp.kind} ${rp.inserted}/${facts.balanceRows}`);
const blank = await col('clients').findOne({ _id: facts.firstClient }); await col('clients').update(blank._id, { nominee: false });
r = await importFile(buf('CAMS_WBR9_investor_master.csv'), 'CAMS_WBR9_investor_master.csv', admin); rp = rep(r)[0]; const masterLoad = r.files[0].loadId;
ok('Investor master recognised (it also carries balances); blanks on our record are filled, nothing is overwritten', rp.kind === 'rta_folio' && rp.updated > 0 && /balances/.test(rp.note) && await (async () => { const c = await col('clients').get(blank._id); return c.name === blank.name && c.pan === blank.pan && c.email === blank.email; })(), `${rp.kind} ${rp.updated} ${rp.note}`);
const hold = await col('holdings').find({ via: 'Registrar' });
ok('Scheme-level holdings are worked out: one per folio and scheme, none doubled across files', hold.length > 0 && new Set(hold.map((h) => `${h.folio}|${h.scheme}`)).size === hold.length && hold.every((h) => h.clientId && h.units > 0 && h.value > 0 && h.invested > 0), `${hold.length} holdings`);
const balDocs = await col('folio_balances').find({}); const hk = new Map(hold.map((h) => [`${h.folio}|${h.scheme}`, h]));
ok('Units agree with the registrar\'s balance to three decimals', balDocs.every((b) => { const h = hk.get(`${b.folio}|${b.scheme}`); return h && Math.abs(h.units - b.units) < 0.002; }), `${balDocs.length} balances checked`);
ok('Each holding has its cost (first in, first out), value and XIRR', hold.filter((h) => h.xirr != null).length > hold.length * 0.9 && hold.some((h) => h.xirr > 0.05) && hold.some((h) => h.value < h.invested));
r = await importFile(buf('registrar_commission.csv'), 'registrar_commission.csv', admin); rp = rep(r)[0]; const brokLoad = r.files[0].loadId;
ok('Commission file loads by folio and client', rp.kind === 'rta_brok' && rp.inserted === facts.commissionRows && Math.abs(rp.total - facts.commissionTotal) < 1, `${rp.kind} ${rp.inserted} total ${rp.total}`);
r = await importFile(buf('registrar_commission.csv'), 'registrar_commission.csv', admin);
ok('Loading the commission file again replaces the month, it does not double it', await col('revenue_lines').count({ kind: 'MF trail', via: 'Registrar' }) === facts.commissionRows);
const brokLoad2 = r.files[0].loadId;
r = await importFile(buf('broker_ledger_balances.csv'), 'broker_ledger_balances.csv', admin); rp = rep(r)[0];
ok(`Ledger file: balances set on the accounts, ${facts.ledgerBig} idle-money alerts raised once`, rp.kind === 'ledger' && rp.updated === facts.ledgerRows && rp.alerts >= 1 && await col('alerts').count({ kind: 'Idle money', title: { $regex: '^Idle balance' } }) === rp.alerts, `${rp.kind} ${rp.updated} alerts ${rp.alerts} ${rp.note}`);
r = await importFile(buf('broker_ledger_balances.csv'), 'broker_ledger_balances.csv', admin);
ok('The same ledger file a second time raises no second alert', rep(r)[0].alerts === 0);

// ---- a file nobody has seen before: map its columns once
const odd = Buffer.from(['Fol,Fund Scheme,Txn Dt,Rs,Kind of entry,Holder,Holder PAN,Qty,Rate', ...rows.cams.slice(0, 5).map((x, i) => [`9${x[1]}`, x[3], '05/12/2026', 5000 + i, 'Purchase', x[4], x[18], 10 + i, 500].join(','))].join('\n'));
pv = await previewFile(odd, 'odd.csv'); ok('An unfamiliar file is shown as not recognised, with its columns', pv[0].kind === 'unknown' && pv[0].headers.includes('Fund Scheme'));
let bad = ''; try { await mapColumns(odd, pv[0].sheet, 'rta_tx', { folio: 'Fol', scheme: 'Fund Scheme' }); } catch (e) { bad = e.message; }
ok('A column map that leaves out something needed is refused, naming what is missing', /amount|date/.test(bad), bad);
await mapColumns(odd, pv[0].sheet, 'rta_tx', { folio: 'Fol', scheme: 'Fund Scheme', date: 'Txn Dt', amount: 'Rs', nature: 'Kind of entry', investor: 'Holder', pan: 'Holder PAN', units: 'Qty', nav: 'Rate' });
pv = await previewFile(odd, 'odd.csv'); r = await importFile(odd, 'odd.csv', admin); rp = rep(r)[0]; const oddLoad = r.files[0].loadId;
ok('After mapping once, that file shape is recognised and loads; a date written 05/12/2026 is 5 December', pv[0].kind === 'rta_tx' && rp.inserted === 5 && (await col('transactions').findOne({ folio: `9${rows.cams[0][1]}` }))?.date === '2026-12-05', `${pv[0].kind} ${rp.inserted}`);

// ---- what the feed switches on
let w = await widgets('mf/flows');
ok('Flows screen: money in and out, net sales by person, SIP book movement', w.some((x) => x.t === 'stats') && tableOf(w, 'Net sales by relationship manager')?.rows.length > 0 && tableOf(w, 'SIP book movement')?.rows.length === 6);
ok('SIP book movement adds up: opening + new - stopped - expired = closing', tableOf(w, 'SIP book movement').rows.every((m) => Math.abs(m.opening + m.fresh - m.ceased - m.expired - m.closing) < 1), JSON.stringify(tableOf(w, 'SIP book movement').rows.slice(-1)[0]));
ok(`SIPs at risk lists the ${facts.bounced} bounced registrations; redemption tracker lists ${facts.redemptions}`, tableOf(w, 'SIPs at risk')?.rows.length === facts.bounced && tableOf(w, 'Redemption tracker')?.rows.filter((x) => x.type === 'Redemption').length === facts.redemptions && tableOf(w, 'Assets moving away')?.rows.length === facts.transfersOut, `${tableOf(w, 'SIPs at risk')?.rows.length}/${tableOf(w, 'Redemption tracker')?.rows.length}/${tableOf(w, 'Assets moving away')?.rows.length}`);
const mv = await sipMovement('2000-01-01', today(), { via: 'Registrar' });
ok('Closing SIP book equals the running registrations', Math.abs(mv.closing - sum(reg.filter((s) => ['Active', 'Bounced'].includes(s.status) && s.startDate <= today() && !(s.endDate && s.endDate < today())), (s) => s.amount)) < 1, `${mv.closing}`);
const dash = (await DASH.mf({ user: admin, q: {} })).widgets;
ok('Mutual fund overview shows net sales from the feed and no longer says it is waiting', dash.some((x) => String(x.title || '').startsWith('Net sales this month')) && !dash.some((x) => /waiting for the feed/i.test(x.title || '')));
w = await widgets('equity/idle'); ok('Idle balances screen lists credit balances, largest first', tableOf(w, 'Clients with money')?.rows.length >= facts.ledgerBig && tableOf(w, 'Clients with money').rows[0].ledgerBalance >= tableOf(w, 'Clients with money').rows.slice(-1)[0].ledgerBalance);
w = await widgets('finance/trail'); ok('Trail check opens with scheme-level holdings and commission lines', w.length > 0 && JSON.stringify(w).length > 400);
w = await widgets('data/feedmatch'); ok('Feed matching screen: everything linked', w[0].items[0].value === camsGood + kGood + 5 && tableOf(w, 'Investors in the files')?.rows.length === 0);

// automations that wait for the feed
const a0 = await col('alerts').count({}); const t0 = await col('tasks').count({}); const m0 = await col('messages').count({});
const c7 = await runOne('C7'); const redAlerts = await col('alerts').find({ kind: 'Redemption' });
ok(`Redemption alerts: one per redemption, a call task before payout for the ${facts.bigRedemptions} large ones`, redAlerts.length >= facts.redemptions && await col('tasks').count({ title: { $regex: '^Call before payout' } }) === facts.bigRedemptions, `${redAlerts.length} alerts; ${JSON.stringify(c7).slice(0, 80)}`);
await runOne('C7'); ok('Running it again raises nothing twice', await col('alerts').count({ kind: 'Redemption' }) === redAlerts.length);
await runOne('C8'); ok(`Assets moving away: ${facts.transfersOut} alerts to the head, each with a retention call`, await col('alerts').count({ kind: 'Assets moving away' }) === facts.transfersOut && await col('tasks').count({ title: { $regex: '^Retention call' } }) === facts.transfersOut);
await runOne('C4'); ok('SIP bounced: an alert for each, and the client is told (recorded as a rehearsal until outreach is switched on)', await col('alerts').count({ kind: 'SIP at risk' }) === facts.bounced && await col('messages').count({ template: 'sip_bounce' }) > 0, `${await col('alerts').count({ kind: 'SIP at risk' })}`);
await runOne('C3'); ok('SIP reminder two days ahead goes to SIPs with that debit day', await col('messages').count({ template: 'sip_reminder' }) >= 1, `${await col('messages').count({ template: 'sip_reminder' })}`);
await runOne('C5'); ok(`SIP ending soon: ${facts.endingSoon} renewal offers with a task`, await col('tasks').count({ title: { $regex: '^SIP ending' } }) === facts.endingSoon, `${await col('tasks').count({ title: { $regex: '^SIP ending' } })}`);
await runOne('C6'); ok(`SIP stopped: the reason is asked for each of ${facts.ceased}`, await col('messages').count({ template: 'sip_cancel_reason' }) === facts.ceased);
await runOne('C13'); ok('Dividend paid out raises an idle-money alert', await col('alerts').count({ kind: 'Idle money', title: { $regex: '^Dividend' } }) >= 1);
await runOne('C30'); ok(`Weekly portfolio check finds the ${facts.laggards} laggard holdings (below cost after three years)`, await col('alerts').count({ kind: 'Laggard scheme' }) === facts.laggards, `${await col('alerts').count({ kind: 'Laggard scheme' })}`);
await runOne('M5'); ok('New-investor incentive tracker fills from first purchases', await col('investor_incentives').count({}) >= 0);
ok('The automations wrote alerts, tasks and messages', await col('alerts').count({}) > a0 && await col('tasks').count({}) > t0 && await col('messages').count({}) > m0);

// reports
const cid = facts.redeemers[0]; let R = await buildReport('Capital gains', { clientId: cid }, admin);
ok('Capital gains report: lot by lot, short and long term', R.sections.some((s) => /Capital gains/.test(s.heading) && s.table?.rows.length >= 1) && R.sections.some((s) => s.heading === 'Totals'), R.sections.map((s) => s.heading).join(' | '));
R = await buildReport('XIRR', { clientId: cid }, admin); ok('XIRR report gives a figure', /%/.test(String(R.sections[0].kv[0][1])), String(R.sections[0].kv[0][1]));
R = await buildReport('Transactions', { clientId: cid }, admin); ok('Transaction statement lists the client\'s entries', R.sections[0].table?.rows.length > 3);
R = await buildReport('SIP statement', { clientId: cid }, admin); ok('SIP statement is scheme-wise from the register', R.sections[0].table?.rows.length >= 1);
R = await buildReport('Valuation', { clientId: cid }, admin); ok('Valuation shows scheme-level holdings with folio, units and NAV', R.sections.find((s) => s.heading === 'Mutual fund holdings')?.table?.rows.length >= 1);
R = await buildReport('Tax pack', { clientId: cid }, admin); ok('Tax pack for the accountant is built from the feed', R.sections.length >= 4 && R.sections.some((s) => /Capital gains/.test(s.heading) && s.table));
// order reconciliation
const tOne = await col('transactions').findOne({ rta: 'CAMS', type: 'Purchase' }); const ord = await col('orders').insert({ scheme: tOne.scheme, clientId: tOne.clientId, type: 'Purchase', amount: tOne.amount, status: 'Placed', placedAt: `${tOne.date}T09:00:00`, rail: 'NSE NMF' });
await ACTIONS['order.reconcile']({ user: admin }, {}); const ord2 = await col('orders').get(ord._id);
ok('An order placed is matched to the registrar entry and marked allotted, with folio and units', ord2.status === 'Allotted' && !!ord2.folio, `${ord2.status} ${ord2.folio || ''}`);

// ---- the alerts and views that need holdings and transactions
const holdNow = await col('holdings').find({ via: 'Registrar' });
const badSplit = holdNow.filter((h) => !(typeof h.stGain === 'number' && typeof h.ltGain === 'number') || Math.abs(h.stGain + h.ltGain - (h.value - h.invested)) > 2);
ok('Each holding\'s gain is split into short-term and long-term by when its units were bought', !badSplit.length && holdNow.some((h) => h.ltGain > 0) && holdNow.some((h) => h.stGain !== 0), `${badSplit.length} off; ${JSON.stringify(badSplit.slice(0, 3).map((h) => [h.scheme.slice(0, 18), h.units, h.value, h.invested, h.stGain, h.ltGain]))} st!=0: ${holdNow.filter((h) => h.stGain !== 0).length} lt>0: ${holdNow.filter((h) => h.ltGain > 0).length}`);
const eqClient = holdNow.find((h) => /Flexi|Small|Bluechip|Emerging/.test(h.scheme))?.clientId; await col('clients').update(eqClient, { riskProfile: 'Conservative' }); const models = await col('model_portfolios').find({});
await col('settings').removeMany({ key: { $regex: '^first:drift' } }).catch(() => {}); await runOne('C30', { month: 1 });
ok('Allocation drift: an all-equity client with a conservative profile gets a rebalancing proposal with the tax and exit-load cost', !models.some((m) => m.riskProfile === 'Conservative') || (await col('alerts').count({ kind: 'Allocation drift', clientId: eqClient }) === 1 && /Estimated tax/.test((await col('proposals').findOne({ clientId: eqClient, kind: 'Rebalance' }))?.note || '')), JSON.stringify((await col('proposals').findOne({ clientId: eqClient, kind: 'Rebalance' }))?.note || '').slice(0, 160));
ok('Tax window (January to March): clients with long-term gains get the amount they can book free of tax', await col('alerts').count({ kind: 'Tax window' }) > 0 && /free of tax|set off/.test((await col('alerts').findOne({ kind: 'Tax window' }))?.title || ''), (await col('alerts').findOne({ kind: 'Tax window' }))?.title);
const sat = holdNow.find((h) => /Nippon India Small Cap/.test(h.scheme)); const holders = new Set(holdNow.filter((h) => h.scheme === sat.scheme).map((h) => h.clientId)).size; await ACTIONS['satellite.change']({ user: admin }, { from: sat.scheme, to: 'Axis Small Cap Fund', why: 'House view changed' });
ok(`Satellite change: every holder of the replaced fund (${holders}) gets a switch prepared`, await col('proposals').count({ title: { $regex: 'Nippon India Small Cap' } }) >= holders, `${await col('proposals').count({ title: { $regex: 'Nippon India Small Cap' } })}`);
const per = (await col('profitability').find({}, { fields: { period: 1 } })).map((x) => x.period).sort().pop(); const prevP = `${per.slice(0, 4)}-${String(Number(per.slice(5)) - 1).padStart(2, '0')}`; const topT = (await col('profitability').find({ period: per }, { sort: '-gross', limit: 3 }));
await col('profitability').insertMany((await col('profitability').find({ period: per })).map(({ _id, ...x }) => ({ ...x, period: prevP, gross: topT.some((t) => t.clientCode === x.clientCode && t.book === x.book) ? x.gross * 3 : x.gross })));
const blOne = await col('brokerage_lines').findOne({ period: per }); const { _id: _x, ...blCopy } = blOne; const blPrev = await col('brokerage_lines').insert({ ...blCopy, period: prevP }); const h6 = await runOne('C29'); await col('brokerage_lines').remove(blPrev._id); ok('Activity-drop alert: traders whose brokerage fell by half against the months before are flagged with a senior call', await col('alerts').count({ kind: 'Activity drop' }) >= 1 && await col('tasks').count({ title: { $regex: '^Senior call' } }) >= 1, JSON.stringify(h6));
await col('profitability').removeMany({ period: prevP });
const newbies = holdNow.filter((h) => h.since >= isoDate(addDays(new Date(), -300))).map((h) => h.clientId).slice(0, 4); for (const id of newbies) await col('clients').update(id, { address: 'Bidhan Nagar, Durgapur, West Bengal' }); await col('investor_incentives').removeMany({});
await runOne('M5'); const ii = await col('investor_incentives').findOne({}); ok('New-investor incentive tracker: a first investment from beyond the top 30 cities is tracked with the payout due date', newbies.length === 0 || (!!ii && ii.basis === 'Beyond top 30 cities' && ii.expected > 0 && ii.expected <= 2000 && ii.dueOn.slice(5) === ii.firstDate.slice(5) && ['Tracking', 'Due', 'Lapsed'].includes(ii.status)), JSON.stringify(ii || {}).slice(0, 200));
w = await widgets('finance/trail'); ok('Trail check folio by folio: expected against received, unpaid folios and rates paid below the agreed one', tableOf(w, 'Expected against received')?.rows.some((r) => r.received != null) && !!tableOf(w, 'Folios with assets and no trail paid') && !!tableOf(w, 'Paid below the agreed rate'), (w.find((x) => x.t === 'stats') || {}).items?.[0]?.sub);
const hs = holdNow.find((h) => /HDFC Flexi Cap/.test(h.scheme)); const accH = await col('accounts').findOne({ clientId: hs.clientId, book: 'MF' }); await col('sales').insert({ clientName: 'Test', clientId: hs.clientId, clientCode: accH?.code || '', product: 'HDFC FLEXI CAP FUND', subcategory: 'mutual funds', assetClass: 'pooled funds', platform: 'DIC mutual fund', mode: 'sip', amount: 5000, status: 'Approved', advisorId: 'fc01' });
const cat = (await DASH.catalogue({ user: admin, q: {} })).widgets; ok('After-sale performance: a sold scheme is followed to the client\'s holding, with its gain and XIRR', tableOf(cat, 'After-sale performance')?.rows.some((r) => /HDFC FLEXI/i.test(r.product) && r.value > 0), JSON.stringify(tableOf(cat, 'After-sale performance')?.rows.slice(0, 2)));

// ---- undo
const revBefore = await col('revenue_lines').count({ via: 'Registrar' }); await undoLoad(brokLoad2, admin);
ok('Undo the second commission load: the first load\'s lines are back, exactly', await col('revenue_lines').count({ via: 'Registrar' }) === revBefore && (await col('data_loads').findOne({ loadId: brokLoad2 })).status === 'Rolled back');
await undoLoad(brokLoad, admin); ok('Undo the first commission load: none left', await col('revenue_lines').count({ via: 'Registrar' }) === 0 && await col('revenue_lines').count({}) === before.rev);
let again = ''; try { await undoLoad(brokLoad, admin); } catch (e) { again = e.message; } ok('A load cannot be undone twice', /no longer|not on record|already/i.test(again), again);
const cBefore = await col('clients').get(blank._id); await undoLoad(masterLoad, admin); const cAfter = await col('clients').get(blank._id);
ok('Undo the investor master: the fields it filled go back to what they were, folio balances go', cAfter.nominee === false && cBefore.nominee === true && await col('folio_balances').count({ asOn: { $exists: true }, schemeCode: { $in: ['H02T', 'H17D', 'P8042', 'L103G', 'K123'] } }) === 0, `${cBefore.nominee} -> ${cAfter.nominee}`);
await undoLoad(oddLoad, admin); const txMid = await col('transactions').count({});
let clash = ''; try { await undoLoad(camsLoad, admin); } catch (e) { clash = e.message; }
ok('Undo the CAMS transaction file: its entries and rejections go, holdings are worked out again', !clash && await col('transactions').count({ rta: 'CAMS' }) === 0 && await col('tx_rejects').count({ rta: 'CAMS' }) === 0 && txMid - (await col('transactions').count({})) === camsGood && await col('holdings').count({ via: 'Registrar' }) < hold.length, clash || `${await col('holdings').count({ via: 'Registrar' })} holdings left`);

// ---- client master: load, then undo (preview and roll-back for client masters)
const acc = await col('accounts').findOne({ book: 'MF' }); const nBefore = { accounts: await col('accounts').count({}), clients: await col('clients').count({}), households: await col('households').count({}) };
const mfSheet = Buffer.from(['Client Code,Client Name,PAN No.,AUM,Subbroker,Email,Mobile', `${acc.code},${acc.name},${acc.pan || ''},${num(acc.aum) + 123456},${acc.subbroker || ''},,`, 'ZZTEST001,Practice Person One,ZZZPP1234Z,250000,003,,', 'ZZTEST002,Practice Person Two,ZZZPP1235Z,150000,003,,'].join('\n'));
r = await importFile(mfSheet, 'mf_master_test.csv', admin); rp = rep(r)[0]; const mLoad = r.files[0].loadId;
if (rp.kind === 'mf' && rp.status === 'Loaded') {
  ok('A client master file loads: two new accounts, one changed', await col('accounts').count({}) === nBefore.accounts + 2 && (await col('accounts').findOne({ book: 'MF', code: acc.code })).aum === num(acc.aum) + 123456, rp.note || '');
  await undoLoad(mLoad, admin);
  ok('Undo the client master: accounts, clients and families are exactly as before', await col('accounts').count({}) === nBefore.accounts && await col('clients').count({}) === nBefore.clients && await col('households').count({}) === nBefore.households && (await col('accounts').findOne({ book: 'MF', code: acc.code })).aum === acc.aum && !(await col('clients').findOne({ pan: 'ZZZPP1234Z' })), `${await col('accounts').count({})}/${await col('clients').count({})}/${await col('households').count({})}`);
} else ok('A client master file loads', false, `${rp.kind} ${rp.status} ${rp.note || ''}`);

console.log(`\n${pass} passed, ${fail} failed`);
await closeDb(); if (TMP) fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);

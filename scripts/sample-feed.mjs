// Builds a practice registrar feed for clients already in the database: transactions in the CAMS and KFintech
// mailback layouts, a SIP register, balances, an investor master, a commission file and a broker ledger file.
// The investors are real clients on your list; every amount, folio and date is made up. It exists so the
// screens that wait for the registrar feed can be seen working. Use it on a trial copy, or undo each load after.
//   npm run sample:feed            writes the files to samples/feed/
import fs from 'node:fs';
import path from 'node:path';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dCams = (s) => `${s.slice(8, 10)}-${MON[Number(s.slice(5, 7)) - 1]}-${s.slice(0, 4)}`; // 12-Nov-2026
const dKfin = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; // 12/11/2026
const csv = (head, rows) => [head, ...rows].map((r) => r.map((v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SCHEMES = [
  { rta: 'CAMS', amc: 'H', code: 'H02T', name: 'HDFC Flexi Cap Fund - Regular Plan - Growth', base: 1210, drift: 0.012 },
  { rta: 'CAMS', amc: 'H', code: 'H17D', name: 'HDFC Balanced Advantage Fund - Regular Plan - IDCW', base: 31, drift: 0.006, idcw: true },
  { rta: 'CAMS', amc: 'P', code: 'P8042', name: 'ICICI Prudential Bluechip Fund - Growth', base: 68, drift: 0.011 },
  { rta: 'CAMS', amc: 'L', code: 'L103G', name: 'SBI Small Cap Fund - Regular Plan - Growth', base: 112, drift: 0.014 },
  { rta: 'CAMS', amc: 'K', code: 'K123', name: 'Kotak Emerging Equity Fund - Growth', base: 74, drift: 0.013 },
  { rta: 'KFintech', amc: '127', code: 'SCGP', name: 'Nippon India Small Cap Fund - Growth Plan', base: 96, drift: 0.015 },
  { rta: 'KFintech', amc: '128', code: 'TSGP', name: 'Axis ELSS Tax Saver Fund - Regular Plan - Growth', base: 66, drift: 0.008 },
  { rta: 'KFintech', amc: '108', code: 'NIGP', name: 'UTI Nifty 50 Index Fund - Regular Plan - Growth', base: 118, drift: 0.01 },
  { rta: 'KFintech', amc: '117', code: 'LCGP', name: 'Mirae Asset Large Cap Fund - Regular Plan - Growth', base: 82, drift: 0.009 },
  { rta: 'KFintech', amc: '127', code: 'PSGP', name: 'Nippon India Power and Infra Fund - Growth Plan', base: 240, drift: -0.006 }, // a laggard: below cost after three years
];
const T0 = Date.UTC(2022, 0, 1);
const navOn = (s, day) => { const months = (Date.parse(`${day}T00:00:00Z`) - T0) / (30.4375 * 864e5); return Math.round(s.base * (1 + s.drift) ** months * 10000) / 10000; };

export async function makeSampleFeed({ col, n = 60, seed = 20261211, today = iso(new Date()) } = {}) {
  const R = rng(seed); const pick = (a) => a[Math.floor(R() * a.length)]; const between = (lo, hi, step = 1) => lo + Math.floor(R() * ((hi - lo) / step + 1)) * step;
  const clients = (await col('clients').find({ pan: { $ne: '' }, aumMf: { $gt: 0 } }, { sort: '-aumMf', limit: n * 3 })).filter((c) => c.name && String(c.name).trim().split(/\s+/).length >= 2).slice(0, n);
  if (clients.length < 5) throw new Error('The practice feed needs at least five mutual fund clients with a PAN in the database. Run the seed first.');
  const T = new Date(`${today}T00:00:00Z`); const ago = (days) => iso(new Date(T.getTime() - days * 864e5)); const monthsAgo = (m, day) => { const d = new Date(Date.UTC(T.getUTCFullYear(), T.getUTCMonth() - m, Math.min(day, 28))); return iso(d); };
  const cams = []; const kfin = []; const sips = []; const balances = new Map(); const master = []; const facts = { clients: clients.length, good: 0, rejects: 0, sipRegs: 0, bounced: 0, bigRedemptions: 0, redemptions: 0, transfersOut: 0, dividends: 0, endingSoon: 0, ceased: 0, remindDay: new Date(T.getTime() + 2 * 864e5).getUTCDate(), laggards: 0, redeemers: [], firstClient: clients[0]._id };
  let no = 500000; const bal = (folio, s) => { const k = `${folio}|${s.code}`; if (!balances.has(k)) balances.set(k, { folio, s, units: 0, c: null }); return balances.get(k); };
  const put = (c, folio, s, kind, day, amount, o = {}) => {
    const nav = navOn(s, day); const b = bal(folio, s); b.c = c; let units = o.units ?? Math.round((amount / nav) * 1000) / 1000; if (o.all) { units = Math.round(b.units * 1000) / 1000; amount = Math.round(units * nav * 100) / 100; }
    const K = { P: ['P', 'ADD', 'Purchase', 'Purchase'], S: ['P', 'SIN', 'Systematic Investment', 'Systematic Investment'], SX: ['PR', 'SINR', 'Systematic Investment - Rejection', 'Systematic Investment Rejection'], R: ['R', 'RED', 'Redemption', 'Redemption'], TO: ['TO', 'TRFO', 'Transfer Out - Change of Broker', 'Transfer Out'], SO: ['SO', 'LTOF', 'Switch Out', 'Lateral Shift Out'], SI: ['SI', 'LTIN', 'Switch In', 'Lateral Shift In'], DP: ['DP', 'DIV', 'IDCW Payout', 'Dividend Payout'] }[kind];
    if (kind === 'SX') { facts.rejects++; } else { facts.good++; if (['P', 'S', 'SI'].includes(kind)) b.units += units; else if (['R', 'TO', 'SO'].includes(kind)) b.units = Math.max(0, b.units - units); }
    const txn = String(++no); const remark = kind === 'SX' ? pick(['Insufficient Balance', 'Payment not received', 'Mandate not registered']) : '';
    if (s.rta === 'CAMS') cams.push([s.amc, folio, s.code, s.name, c.name.toUpperCase(), K[0], txn, 'N', kind === 'SX' ? 'Rejected' : 'Completed', dCams(day), dCams(day), nav, kind === 'DP' ? 0 : units, amount, 'ARN-49898', o.sub || '', K[2], remark, c.pan, kind === 'S' || kind === 'SX' ? o.reg || '' : '', 'E123456']);
    else kfin.push([s.amc, folio, s.name, /^(R|TO|SO|DP)$/.test(kind) ? 'R' : 'P', txn, s.code, c.name.toUpperCase(), kind === 'SX' ? 'Rejected' : 'Processed', dKfin(day), dKfin(day), nav, kind === 'DP' ? 0 : units, amount, 'ARN-49898', o.sub || '', K[3], K[1], c.pan, `INF${s.amc.padStart(3, '0')}K01${s.code.slice(0, 2)}9`, nav, remark, kind === 'S' || kind === 'SX' ? o.reg || '' : '']);
    return { units, amount, nav };
  };
  clients.forEach((c, i) => {
    const two = i % 5 !== 0; const plans = [SCHEMES[i % 5]]; if (two) plans.push(SCHEMES[5 + (i % 4)]); if (i % 7 === 0) plans.push(SCHEMES[9]); if (i % 6 === 0) plans.push(SCHEMES[1]);
    plans.forEach((s, j) => {
      const folio = String(10000000 + i * 37 + j * 3 + (s.rta === 'CAMS' ? 0 : 5000000)); const sub = pick(['003', '001', '024', '008', '026']);
      if (s === SCHEMES[9]) { put(c, folio, s, 'P', monthsAgo(40, 10), between(50000, 300000, 10000), { sub }); facts.laggards++; return; } // bought 40 months ago, now below cost
      if (s.idcw) { put(c, folio, s, 'P', monthsAgo(20, 12), between(200000, 900000, 50000), { sub }); const b = bal(folio, s); put(c, folio, s, 'DP', ago(i % 3), Math.round(b.units * 0.45), { sub }); facts.dividends++; return; }
      const months = between(6, 38); const amount = between(2000, 25000, 500); const day = i < 4 && j === 0 ? facts.remindDay : between(1, 28); const reg = `SIP${100000 + i * 10 + j}`; const start = monthsAgo(months, day);
      const bounce = i % 7 === 3 && j === 0 ? 1 + (i % 2) : 0; const ceasedOn = i % 11 === 5 && j === 0 ? ago(between(8, 25)) : ''; const endSoon = i % 13 === 4 && j === 0;
      put(c, folio, s, 'P', monthsAgo(months + 1, 5), between(10000, 400000, 5000), { sub });
      let sx = 0; for (let m = months; m >= 0; m--) { const d = monthsAgo(m, day); if (d > today || (ceasedOn && d > ceasedOn)) continue; if (bounce && m < bounce) { put(c, folio, s, 'SX', d, amount, { sub, reg }); sx++; } else { put(c, folio, s, 'S', d, amount, { sub, reg }); sx = 0; } }
      const end = endSoon ? iso(new Date(T.getTime() + between(6, 24) * 864e5)) : monthsAgo(-(60 - months), day);
      sips.push([s.amc, s.code, s.name, folio, c.name.toUpperCase(), c.pan, 'P', reg, amount, s.rta === 'CAMS' ? dCams(start) : dKfin(start), s.rta === 'CAMS' ? dCams(end) : dKfin(end), ceasedOn ? (s.rta === 'CAMS' ? dCams(ceasedOn) : dKfin(ceasedOn)) : '', 'Monthly', day, pick(['HDFC BANK', 'STATE BANK OF INDIA', 'ICICI BANK', 'AXIS BANK']), sub, ceasedOn ? 'Cancelled by investor' : '']);
      facts.sipRegs++; if (sx && !ceasedOn) facts.bounced++; if (ceasedOn) facts.ceased++; if (endSoon && !ceasedOn && !sx) facts.endingSoon++;
      if (j === 0 && i % 5 === 2) { const big = i % 10 === 2; const b = bal(folio, s); const want = big ? between(220000, 600000, 10000) : between(15000, 90000, 5000); const amt = Math.min(want, Math.floor(b.units * navOn(s, today) * 0.8)); if (amt > 5000) { put(c, folio, s, 'R', ago(between(1, 2)), amt, { sub }); facts.redemptions++; if (amt >= 200000) facts.bigRedemptions++; facts.redeemers.push(c._id); } }
      if (j === 0 && i % 17 === 9) { put(c, folio, s, 'TO', ago(between(1, 5)), 0, { sub, all: true }); facts.transfersOut++; }
      if (j === 0 && i % 9 === 6) { const to = SCHEMES.find((x) => x.rta === s.rta && x !== s && !x.idcw); const d = monthsAgo(3, 15); const r = put(c, folio, s, 'SO', d, between(20000, 60000, 5000), { sub }); put(c, folio, to, 'SI', d, r.amount, { sub }); }
    });
  });
  const txHeadC = ['AMC_CODE', 'FOLIO_NO', 'PRODCODE', 'SCHEME', 'INV_NAME', 'TRXNTYPE', 'TRXNNO', 'TRXNMODE', 'TRXNSTAT', 'TRADDATE', 'POSTDATE', 'PURPRICE', 'UNITS', 'AMOUNT', 'BROKCODE', 'SUBBROK', 'TRXN_NATURE', 'REMARKS', 'PAN', 'SIPTRXNNO', 'EUIN'];
  const txHeadK = ['FMCODE', 'TD_ACNO', 'FUNDDESC', 'TD_PURRED', 'TD_TRNO', 'SMCODE', 'INVNAME', 'TRNSTAT', 'TD_TRDT', 'TD_PRDT', 'TD_POP', 'TD_UNITS', 'TD_AMT', 'TD_AGENT', 'TD_BROKER', 'TRDESC', 'TD_TRTYPE', 'PAN1', 'SCHEMEISIN', 'TD_NAV', 'NCTREMARKS', 'SIPREGSLNO'];
  const sipHead = ['AMC_CODE', 'PRODUCT', 'SCHEME', 'FOLIO_NO', 'INV_NAME', 'PAN', 'AUT_TRNTYP', 'AUTO_TRNO', 'AUTO_AMOUN', 'FROM_DATE', 'TO_DATE', 'CEASE_DATE', 'PERIODICIT', 'PERIOD_DAY', 'BANK', 'SUBBROKER', 'REMARKS'];
  // balances (KFintech folios) and investor master with balances (CAMS folios)
  const balRows = []; const brok = []; const lastMonthEnd = iso(new Date(Date.UTC(T.getUTCFullYear(), T.getUTCMonth(), 0))); const lastMonthStart = `${lastMonthEnd.slice(0, 8)}01`;
  for (const b of balances.values()) {
    if (b.units < 0.001) continue; const nav = navOn(b.s, today); const value = Math.round(b.units * nav * 100) / 100;
    if (b.s.rta === 'KFintech') balRows.push([b.s.code, b.s.amc, b.folio, b.s.name, b.c.name.toUpperCase(), b.c.pan, Math.round(b.units * 1000) / 1000, nav, value, dKfin(today)]);
    else master.push([b.folio, b.c.name.toUpperCase(), b.c.city || '', b.s.code, b.s.name, dCams(today), Math.round(b.units * 1000) / 1000, value, b.c.email || '', 'SI', b.c.pan, 'Individual', pick(['HDFC BANK', 'STATE BANK OF INDIA']), `XXXXXXXX${between(1000, 9999)}`, b.c.mobile || '', R() < 0.8 ? 'REGISTERED' : '', R() < 0.93 ? 'KYC OK' : 'KYC ON HOLD']);
    brok.push([b.s.amc, b.folio, b.s.name, b.c.name.toUpperCase(), 'Trail', (b.s.rta === 'CAMS' ? dCams : dKfin)(lastMonthStart), (b.s.rta === 'CAMS' ? dCams : dKfin)(lastMonthEnd), value, 0.8, Math.round(((value * 0.008) / 12) * 100) / 100, Math.round(((value * 0.008) / 12) * 0.02 * 100) / 100]);
  }
  const accounts = await col('accounts').find({ book: { $in: ['MO', 'BAH'] }, clientId: { $ne: '' } }, { limit: 40, sort: '-aum', fields: { code: 1, name: 1 } });
  const ledger = accounts.map((a, i) => [a.code, a.name, i % 4 === 0 ? between(60000, 900000, 1000) : i % 4 === 1 ? between(500, 40000, 100) : i % 4 === 2 ? -between(1000, 50000, 100) : 0, dKfin(today)]); facts.ledgerBig = ledger.filter((l) => l[2] >= 50000).length; facts.ledgerRows = ledger.length;
  facts.balanceRows = balRows.length; facts.masterRows = master.length; facts.commissionRows = brok.length; facts.commissionTotal = Math.round(brok.reduce((a, r) => a + r[9], 0) * 100) / 100;
  const files = {
    'CAMS_WBR2_transactions.csv': csv(txHeadC, cams), 'KFIN_MFSD201_transactions.csv': csv(txHeadK, kfin), 'CAMS_WBR49_sip_register.csv': csv(sipHead, sips),
    'KFIN_MFSD203_balances.csv': csv(['Product Code', 'Fund', 'Folio Number', 'Scheme Name', 'Investor Name', 'PAN', 'Closing Balance', 'NAV', 'AUM', 'NAV Date'], balRows),
    'CAMS_WBR9_investor_master.csv': csv(['FOLIOCHK', 'INV_NAME', 'CITY', 'PRODUCT', 'SCH_NAME', 'REP_DATE', 'CLOS_BAL', 'RUPEE_BAL', 'EMAIL', 'HOLDING_NATURE', 'PAN_NO', 'TAX_STATUS', 'BANK_NAME', 'AC_NO', 'MOBILE_NO', 'NOM_NAME', 'KYC_STATUS'], master),
    'registrar_commission.csv': csv(['AMC_CODE', 'FOLIO_NO', 'SCHEME', 'INV_NAME', 'BROK_TYPE', 'FROM_DATE', 'TO_DATE', 'AVG_ASSETS', 'RATE', 'BROKERAGE', 'TDS'], brok),
    'broker_ledger_balances.csv': csv(['Client Code', 'Client Name', 'Ledger Balance', 'As On Date'], ledger),
  };
  facts.camsRows = cams.length; facts.kfinRows = kfin.length;
  return { files, facts, rows: { cams, kfin, sips, txHeadC, txHeadK, sipHead } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await import('../server/env.js'); const { initDb, closeDb, col } = await import('../server/db.js'); await initDb();
  const { files, facts } = await makeSampleFeed({ col }); const dir = path.resolve('samples/feed'); fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  console.log(`Practice feed written to ${dir} for ${facts.clients} clients: ${facts.camsRows + facts.kfinRows} transactions, ${facts.sipRegs} SIP registrations.`);
  console.log('Load the files in Data > Uploader (transactions first). Every amount in them is made up: use a trial copy of the data, or press "Undo this file" on each load when you have seen the screens.');
  await closeDb();
}

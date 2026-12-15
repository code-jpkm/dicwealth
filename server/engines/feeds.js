// Feeds: the registrars' mailback files (CAMS, KFintech), the broker's ledger file and commission files.
// A file is recognised by its column names, under any of the spellings in LAYOUTS, or by a column map an
// admin saved once for that file shape. Nothing is loaded twice: every row carries a key.
import { col, getSetting, setSetting } from '../db.js';
import { num, round2, uid, now, today, isoDate, anyToIsoDate, normPan, normMobile, normEmail, normName, titleCase } from '../../shared/util.js';
import { xirr } from '../../shared/calc.js';

const nk = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = (v) => { if (v == null) return ''; const s = String(v).trim(); return /^(nan|none|null|#n\/a|-)$/i.test(s) ? '' : s; };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Registrar dates come as 12-NOV-2026, 12/11/2026, 20261112, a spreadsheet serial or a real date. Day comes first.
export function feedDate(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' && v > 19000101 && v < 21001231) v = String(v);
  if (typeof v !== 'string') return anyToIsoDate(v);
  const s = v.trim(); let m;
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[-\/ .]([A-Za-z]{3})[A-Za-z]*[-\/ .,]+(\d{2,4})/))) { const mo = MON[m[2].toLowerCase()]; if (!mo) return ''; const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]); return `${y}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return anyToIsoDate(s);
}

// field -> spellings seen in the registrars' files (compared with spaces and punctuation removed)
export const LAYOUTS = {
  rta_tx: {
    label: 'Registrar transactions (CAMS WBR2, KFintech MFSD201)', need: ['folio', 'scheme', 'amount', 'date'], any: ['code', 'nature', 'purred'],
    fields: {
      folio: ['folio_no', 'foliono', 'folio', 'td_acno', 'acno', 'folionumber'], scheme: ['scheme', 'schemename', 'funddesc', 'schemedescription', 'funddescription'], schemeCode: ['prodcode', 'productcode', 'smcode', 'schemecode'], isin: ['isin', 'schemeisin'], amc: ['amc_code', 'amccode', 'amc', 'td_fund', 'fmcode', 'fundhouse', 'amcname'],
      investor: ['inv_name', 'invname', 'investorname', 'investor'], pan: ['pan', 'pan1', 'panno', 'pan_no'], code: ['trxntype', 'td_trtype', 'trtype', 'trxn_type'], nature: ['trxn_nature', 'trdesc', 'transactiondescription', 'trxndesc', 'transactiontype'], purred: ['td_purred', 'purred'],
      txnNo: ['trxnno', 'td_trno', 'trno', 'transactionno', 'transactionnumber'], date: ['traddate', 'td_trdt', 'trdt', 'transactiondate', 'tradedate', 'trxndate'], postDate: ['postdate', 'td_prdt', 'processdate'], amount: ['amount', 'td_amt', 'amt'], units: ['units', 'td_units'], nav: ['purprice', 'td_nav', 'td_pop', 'nav', 'price'],
      subbroker: ['subbrok', 'sub_brk_arn', 'td_broker', 'subbrokercode', 'subbroker', 'subarncode'], euin: ['euin'], remarks: ['remarks', 'nctremarks', 'rev_remark'], status: ['trxnstat', 'trnstat'], sipNo: ['siptrxnno', 'sipregslno'], origNo: ['original_trxnno', 'rejtrnoorgno'],
    },
  },
  rta_sip: {
    label: 'Registrar SIP, STP and SWP register (CAMS WBR49, KFintech MFSD243)', need: ['folio', 'scheme', 'amount', 'start'], any: ['freq', 'end', 'regNo', 'ceased'],
    fields: {
      folio: ['folio_no', 'foliono', 'folio', 'acno'], scheme: ['scheme', 'scheme_name', 'schemename', 'funddesc'], investor: ['inv_name', 'invname', 'investorname', 'investor'], pan: ['pan', 'pan_no', 'pan1'], amount: ['auto_amoun', 'auto_amount', 'autoamount', 'sipamount', 'installmentamount', 'instamt', 'amount'],
      start: ['from_date', 'fromdate', 'startdate', 'sipstartdate', 'sipstdt'], end: ['to_date', 'todate', 'enddate', 'sipenddate', 'sipenddt'], ceased: ['cease_date', 'ceasedate', 'ceaseddate', 'terminateddate', 'terminationdate', 'canceldate'], freq: ['periodicity', 'periodicit', 'frequency', 'freq'], day: ['period_day', 'sipday', 'debitday', 'day'],
      kind: ['aut_trntyp', 'auto_trntyp', 'autotrntype', 'sitype', 'regtype', 'systematictype', 'type'], regNo: ['auto_trno', 'autotrno', 'sipregno', 'registrationno', 'siprefno', 'ihno'], status: ['status', 'sipstatus'], reason: ['remarks', 'ceasereason', 'terminationreason'], bank: ['bank', 'bankname'], subbroker: ['subbrok', 'subbroker', 'sub_brk_arn'],
    },
  },
  rta_aum: {
    label: 'Registrar balances by folio (CAMS WBR22, KFintech MFSD203)', need: ['folio', 'scheme', 'units'], any: ['value', 'nav'],
    fields: {
      folio: ['folio_no', 'foliono', 'folio', 'acno', 'folio_number'], scheme: ['scheme', 'scheme_name', 'schemename', 'funddesc', 'sch_name'], schemeCode: ['prodcode', 'product', 'productcode', 'schemecode', 'scheme_code'], isin: ['isin'], amc: ['amc_code', 'amccode', 'amc', 'fund', 'amcname'],
      investor: ['inv_name', 'invname', 'investorname', 'investor'], pan: ['pan', 'pan_no', 'pan1'], units: ['clos_bal', 'closingbalance', 'closingunits', 'balanceunits', 'unitbalance', 'units', 'balance'], nav: ['nav'], value: ['rupee_bal', 'rupeebalance', 'aum', 'marketvalue', 'currentvalue', 'value'], date: ['rep_date', 'navdate', 'asondate', 'reportdate'],
    },
  },
  rta_folio: {
    label: 'Registrar investor master (CAMS WBR9, KFintech MFSD211)', need: ['folio', 'investor'], any: ['pan', 'email', 'mobile'],
    fields: {
      folio: ['foliochk', 'folio_no', 'foliono', 'folio', 'acno'], investor: ['inv_name', 'invname', 'investorname', 'investor'], pan: ['pan_no', 'pan', 'pan1', 'panno'], email: ['email', 'emailid', 'email_id'], mobile: ['mobile_no', 'mobile', 'mobileno', 'phone_res', 'phone'],
      address: ['address1', 'add1', 'address'], city: ['city'], pin: ['pincode', 'pin'], state: ['state'], bank: ['bank_name', 'bankname', 'bank'], account: ['ac_no', 'bankaccno', 'accountno', 'bank_ac_no'], ifsc: ['ifsc_code', 'ifsc'], nominee: ['nom_name', 'nominee', 'nominee1', 'nomineename'], taxStatus: ['tax_status', 'taxstatus', 'status'],
      holding: ['holding_nature', 'holding_na', 'holdingnature', 'modeofholding'], dob: ['inv_dob', 'dob', 'dateofbirth'], kyc: ['kyc_status', 'kycstatus', 'kyc'], amc: ['amc_code', 'amccode', 'amc', 'fund'], subbroker: ['subbroker', 'subbrok', 'sub_brk_arn'],
      // the CAMS investor master also carries each folio's balance
      scheme: ['sch_name', 'scheme', 'schemename'], schemeCode: ['product', 'prodcode'], units: ['clos_bal', 'closingbalance'], value: ['rupee_bal', 'rupeebalance'], date: ['rep_date'],
    },
  },
  rta_brok: {
    label: 'Registrar commission file (trail and upfront, by folio)', need: ['scheme', 'amount'], any: ['folio', 'investor'],
    fields: {
      folio: ['folio_no', 'foliono', 'folio', 'acno'], scheme: ['scheme', 'schemename', 'scheme_name', 'funddesc'], investor: ['inv_name', 'invname', 'investorname', 'investor'], amount: ['brokerage', 'brok_amt', 'brokcomm', 'brokerageamount', 'commission', 'grossbrokerage', 'payable'], kind: ['brok_type', 'brokeragetype', 'commissiontype', 'type'],
      from: ['from_date', 'fromdate', 'periodfrom'], to: ['to_date', 'todate', 'periodto', 'proc_date', 'processdate'], assets: ['avg_assets', 'averageassets', 'aum', 'assets'], rate: ['rate', 'brok_rate', 'brokperc'], amc: ['amc_code', 'amccode', 'amc', 'fund', 'amcname'], tds: ['tds', 'tdsamount'],
    },
  },
  ledger: {
    label: 'Broker ledger balances', need: ['code', 'balance'], any: ['name', 'date', 'code'],
    fields: { code: ['clientcode', 'client_code', 'ucc', 'clientid', 'partycode'], name: ['clientname', 'name', 'partyname'], balance: ['ledgerbalance', 'ledgerbal', 'ledger', 'netbalance', 'closingbalance', 'availablebalance', 'creditbalance'], date: ['date', 'asondate', 'ason'], book: ['book', 'broker'] },
  },
};
export const FEED_KINDS = Object.keys(LAYOUTS);

// Find the header row and the column of each field. `saved` is a column map an admin made by hand: field -> header text.
export function locate(rows, kind, saved) {
  const L = LAYOUTS[kind];
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const heads = (rows[i] || []).map(nk); if (heads.filter(Boolean).length < 3) continue; const idx = {};
    for (const [f, names] of Object.entries(L.fields)) { const want = saved?.[f] ? [nk(saved[f])] : names.map(nk); for (const w of want) { const j = heads.indexOf(w); if (j >= 0) { idx[f] = j; break; } } }
    if (L.need.every((f) => idx[f] != null) && (!L.any || L.any.some((f) => idx[f] != null))) {
      const body = rows.slice(i + 1).filter((r) => r && r.some((c) => clean(c) !== ''));
      return { idx, body, heads: rows[i].map(clean), g: (r, f) => (idx[f] == null ? '' : clean(r[idx[f]])), raw: (r, f) => (idx[f] == null ? '' : r[idx[f]]) };
    }
  }
  return null;
}
const shape = (rows) => { const h = (rows.find((r) => r && r.filter((c) => clean(c)).length >= 3) || []).map(nk).filter(Boolean); return h.sort().join('|').slice(0, 900); };
export async function detectFeed(rows) {
  const maps = (await getSetting('import_maps')) || {}; const hit = maps[shape(rows)];
  if (hit && LAYOUTS[hit.kind] && locate(rows, hit.kind, hit.map)) return { kind: hit.kind, map: hit.map, via: 'saved column map' };
  // the transaction file is the widest; the others are told apart by what they lack
  if (locate(rows, 'rta_tx')) return { kind: 'rta_tx' };
  if (locate(rows, 'rta_sip')) return { kind: 'rta_sip' };
  const heads = new Set((rows.slice(0, 15).find((r) => (r || []).filter((c) => clean(c)).length >= 3) || []).map(nk));
  const has = (kind, f) => LAYOUTS[kind].fields[f].some((x) => heads.has(nk(x)));
  if (locate(rows, 'rta_brok') && has('rta_brok', 'amount') && !has('rta_aum', 'units')) return { kind: 'rta_brok' };
  // a file with nominee, bank, tax status or address columns is the investor master, even when it also has balances
  if (locate(rows, 'rta_folio') && ['nominee', 'bank', 'taxStatus', 'address', 'holding'].some((f) => has('rta_folio', f))) return { kind: 'rta_folio' };
  if (locate(rows, 'rta_aum')) return { kind: 'rta_aum' };
  if (locate(rows, 'rta_folio')) return { kind: 'rta_folio' };
  if (locate(rows, 'ledger') && !heads.has('brokingaum')) return { kind: 'ledger' };
  return null;
}
export async function saveMap(rows, kind, map) { if (!LAYOUTS[kind]) throw new Error('Unknown kind of file'); if (!locate(rows, kind, map)) throw new Error(`With these columns the file still lacks: ${LAYOUTS[kind].need.filter((f) => !map[f]).join(', ') || 'one of ' + (LAYOUTS[kind].any || []).join(', ')}`); const maps = (await getSetting('import_maps')) || {}; maps[shape(rows)] = { kind, map, at: now() }; await setSetting('import_maps', maps); return true; }

// ---- what kind of transaction a row is
const CAMS = { P: 'Purchase', R: 'Redemption', SI: 'Switch In', SO: 'Switch Out', TI: 'Transfer In', TO: 'Transfer Out', DR: 'Dividend Reinvest', DP: 'Dividend', D: 'Dividend' };
const KFIN = { NEW: 'Purchase', ADD: 'Purchase', IPO: 'Purchase', NFO: 'Purchase', SIN: 'SIP Purchase', SIP: 'SIP Purchase', RED: 'Redemption', FUL: 'Redemption', SWIN: 'Switch In', LTIN: 'Switch In', SWOF: 'Switch Out', LTOF: 'Switch Out', SWOP: 'Switch Out', TRMI: 'Transfer In', TRFI: 'Transfer In', CNI: 'Transfer In', TRMO: 'Transfer Out', TRFO: 'Transfer Out', CNO: 'Transfer Out', DIR: 'Dividend Reinvest', DIV: 'Dividend', SWD: 'SWP Out', STPI: 'STP In', STPO: 'STP Out' };
export function classify({ code = '', nature = '', purred = '', amount = 0, units = 0, status = '' }) {
  const t = String(nature).toLowerCase(); const c = String(code).toUpperCase().replace(/[^A-Z]/g, ''); let type = ''; let known = true;
  let rejected = /reject|revers|bounce|dishon|cancel|refund/.test(`${t} ${String(status).toLowerCase()}`);
  if (/systematic invest|\bsip\b|\bs\.i\.p/.test(t)) type = 'SIP Purchase';
  else if (/systematic transfer|\bstp\b/.test(t)) type = /out/.test(t) ? 'STP Out' : 'STP In';
  else if (/systematic withdraw|\bswp\b/.test(t)) type = 'SWP Out';
  else if (/switch|lateral shift/.test(t)) type = /out/.test(t) ? 'Switch Out' : 'Switch In';
  else if (/transfer|transmission|consolidation|change of broker|ticob/.test(t)) type = /out/.test(t) ? 'Transfer Out' : 'Transfer In';
  else if (/(dividend|idcw).*re-?invest/.test(t)) type = 'Dividend Reinvest';
  else if (/dividend|idcw/.test(t)) type = 'Dividend';
  else if (/redemption|repurchase|withdraw/.test(t)) type = 'Redemption';
  else if (/purchase|subscription|additional|new fund|allot/.test(t)) type = 'Purchase';
  if (c) {
    if (CAMS[c] || KFIN[c]) type = type || CAMS[c] || KFIN[c];
    else if (c.endsWith('R') && (CAMS[c.slice(0, -1)] || KFIN[c.slice(0, -1)])) { rejected = true; type = type || CAMS[c.slice(0, -1)] || KFIN[c.slice(0, -1)]; }
  }
  if (!type) { known = false; type = /^r/i.test(purred) ? 'Redemption' : 'Purchase'; }
  if (/purchase|in$|reinvest/i.test(type) && (num(amount) < 0 || num(units) < 0)) rejected = true;
  return { type, rejected, known };
}
export const IN = /purchase|in$|reinvest/i; export const OUT = /redemption|out$/i;
const schemeKey = (t) => t.isin || (t.schemeCode ? `c:${t.schemeCode}` : `n:${nk(t.scheme)}`);

// ---- who a row belongs to: PAN first, then a folio already seen, then a name only one client has
async function matcher() {
  const clients = await col('clients').find({}, { fields: { pan: 1, name: 1, advisorId: 1, email: 1, mobile: 1, nominee: 1, dob: 1 } });
  const byPan = new Map(); const byName = new Map(); const byId = new Map(clients.map((c) => [c._id, c]));
  for (const c of clients) { if (c.pan) byPan.set(c.pan, c); const n = normName(c.name); if (n) byName.set(n, byName.has(n) ? null : c); }
  const byFolio = new Map(); for (const f of await col('folios').find({}, { fields: { folio: 1, clientId: 1 } })) if (f.clientId) byFolio.set(f.folio, f.clientId);
  const alias = (await getSetting('feed_alias')) || {};
  return { byId, find: ({ pan, folio, name }) => { const p = normPan(pan); const n = normName(name); return (p && byPan.get(p)) || (alias[p || n] && byId.get(alias[p || n])) || (folio && byId.get(byFolio.get(String(folio)))) || (n && byName.get(n)) || null; }, seeFolio: (folio, id) => { if (folio && id) byFolio.set(String(folio), id); } };
}
async function noteFolios(seen) { // remember each folio and whose it is
  if (!seen.size) return; const have = new Map((await col('folios').find({})).map((f) => [f.folio, f])); const add = []; const set = [];
  for (const [folio, f] of seen) { const ex = have.get(folio); if (!ex) add.push({ folio, ...f }); else { const patch = {}; for (const [k, v] of Object.entries(f)) if (v !== '' && v != null && ex[k] !== v && (k !== 'clientId' || !ex.clientId)) patch[k] = v; if (Object.keys(patch).length) set.push([ex._id, patch]); } }
  await col('folios').insertMany(add); await col('folios').bulkSet(set);
}

export const FEED = {
  async rta_tx(rows, map, ctx = {}) {
    const t = locate(rows, 'rta_tx', map); const M = await matcher(); const rta = t.idx.purred != null || (t.heads || []).some((h) => /^td_/i.test(h)) ? 'KFintech' : 'CAMS';
    const have = new Set((await col('transactions').find({ rta: { $in: ['CAMS', 'KFintech'] } }, { fields: { key: 1 } })).map((x) => x.key)); for (const x of await col('tx_rejects').find({}, { fields: { key: 1 } })) have.add(x.key); const docs = []; const rejects = []; const folios = new Map(); const odd = {}; let dup = 0, unmatched = 0;
    for (const r of t.body) {
      const folio = t.g(r, 'folio').replace(/\.0$/, ''); const scheme = t.g(r, 'scheme'); const date = feedDate(t.raw(r, 'date')) || feedDate(t.raw(r, 'postDate')); if (!folio || !scheme || !date) continue;
      const amount = num(t.raw(r, 'amount')); const units = num(t.raw(r, 'units')); const k = classify({ code: t.g(r, 'code'), nature: t.g(r, 'nature'), purred: t.g(r, 'purred'), amount, units, status: t.g(r, 'status') });
      if (!k.known) odd[t.g(r, 'code') || t.g(r, 'nature') || '?'] = (odd[t.g(r, 'code') || t.g(r, 'nature') || '?'] || 0) + 1;
      const pan = normPan(t.g(r, 'pan')); const c = M.find({ pan, folio, name: t.g(r, 'investor') }); if (c) M.seeFolio(folio, c._id); else unmatched++;
      const txnNo = t.g(r, 'txnNo').replace(/\.0$/, ''); const base = { rta, amc: t.g(r, 'amc'), folio, scheme, schemeCode: t.g(r, 'schemeCode'), isin: t.g(r, 'isin'), investorName: t.g(r, 'investor'), pan, clientId: c?._id || '', advisorId: c?.advisorId || '', type: k.type, amount: Math.abs(amount), units: Math.abs(units), nav: num(t.raw(r, 'nav')), date, txnNo, subbroker: t.g(r, 'subbroker'), euin: t.g(r, 'euin'), sipNo: t.g(r, 'sipNo'), reason: t.g(r, 'remarks') };
      const key = `${rta}:${folio}:${txnNo || `${date}:${nk(scheme).slice(0, 24)}:${Math.abs(amount)}`}:${k.type}${k.rejected ? ':x' : ''}`;
      if (!folios.has(folio)) folios.set(folio, { rta, amc: base.amc, clientId: c?._id || '', pan, name: base.investorName });
      if (have.has(key)) { dup++; continue; } have.add(key);
      if (k.rejected) rejects.push({ ...base, key, origNo: t.g(r, 'origNo') || txnNo }); else docs.push({ ...base, key });
    }
    // a reversal cancels the entry it refers to: same folio and number, or same folio, scheme and amount on the same day
    let cancelled = 0; if (rejects.length) { const pool = new Map(); for (const d of docs) { pool.set(`${d.folio}:${d.txnNo}`, d); pool.set(`${d.folio}:${schemeKey(d)}:${d.date}:${d.amount}`, d); } const gone = new Set(); for (const x of rejects) { const hit = (x.origNo && pool.get(`${x.folio}:${x.origNo}`)) || pool.get(`${x.folio}:${schemeKey(x)}:${x.date}:${x.amount}`); if (hit && !gone.has(hit)) { gone.add(hit); cancelled++; } else { const old = (x.origNo && await col('transactions').findOne({ folio: x.folio, txnNo: x.origNo, type: x.type })) || await col('transactions').findOne({ folio: x.folio, scheme: x.scheme, date: x.date, amount: x.amount, type: x.type }); if (old) { await col('transactions').remove(old._id); cancelled++; } } } for (let i = docs.length - 1; i >= 0; i--) if (gone.has(docs[i])) docs.splice(i, 1); }
    await col('transactions').insertMany(docs); await col('tx_rejects').insertMany(rejects.map((x) => ({ ...x, at: now() }))); await noteFolios(folios);
    const bounced = await sipBounces(); ctx.rebuild = true;
    const note = [dup ? `${dup} rows were already loaded` : '', rejects.length ? `${rejects.length} rejected or reversed entries kept apart (${cancelled} cancelled an earlier entry)` : '', bounced ? `${bounced} SIP instalments marked as bounced` : '', unmatched ? `${unmatched} rows are for investors not on the client list (see Data > Feed matching)` : '', Object.keys(odd).length ? `type codes read by their debit or credit side: ${Object.entries(odd).map(([k, n]) => `${k} (${n})`).slice(0, 8).join(', ')}` : ''].filter(Boolean).join('; ');
    return { inserted: docs.length, skipped: dup, rejects: rejects.length, unmatched, note, total: round2(docs.reduce((a, d) => a + (IN.test(d.type) ? d.amount : 0), 0)) };
  },
  async rta_sip(rows, map) {
    const t = locate(rows, 'rta_sip', map); const M = await matcher(); const have = new Map((await col('sips').find({ via: 'Registrar' })).map((s) => [s.key, s])); const add = []; const set = []; const folios = new Map(); let unmatched = 0;
    for (const r of t.body) {
      const folio = t.g(r, 'folio').replace(/\.0$/, ''); const scheme = t.g(r, 'scheme'); const amount = num(t.raw(r, 'amount')); const start = feedDate(t.raw(r, 'start')); if (!folio || !scheme || !amount) continue;
      const end = feedDate(t.raw(r, 'end')); const ceased = feedDate(t.raw(r, 'ceased')); const st = t.g(r, 'status').toLowerCase(); const kd = `${t.g(r, 'kind')}`.toLowerCase(); const kind = /stp|transfer|^s$/.test(kd) ? 'STP' : /swp|withdraw|^r$/.test(kd) ? 'SWP' : 'SIP';
      const fq = t.g(r, 'freq').toLowerCase(); const frequency = /week/.test(fq) ? 'Weekly' : /quart/.test(fq) ? 'Quarterly' : 'Monthly'; const c = M.find({ pan: t.g(r, 'pan'), folio, name: t.g(r, 'investor') }); if (!c) unmatched++; else M.seeFolio(folio, c._id);
      const status = ceased && ceased <= today() ? (end && ceased < end ? 'Cancelled' : 'Ended') : /cancel|ceas|terminat|stop/.test(st) ? 'Cancelled' : /paus/.test(st) ? 'Paused' : end && end < today() ? 'Ended' : 'Active';
      const key = `${folio}:${t.g(r, 'regNo') || `${nk(scheme).slice(0, 24)}:${start}:${amount}`}`; const d = { key, via: 'Registrar', folio, scheme, clientId: c?._id || '', advisorId: c?.advisorId || '', investorName: t.g(r, 'investor'), pan: normPan(t.g(r, 'pan')), kind, amount, frequency, day: num(t.raw(r, 'day')) || (start ? Number(start.slice(8, 10)) : 0), startDate: start, endDate: end, ceasedOn: ceased, status, reason: t.g(r, 'reason'), bank: t.g(r, 'bank'), regNo: t.g(r, 'regNo') };
      if (!folios.has(folio)) folios.set(folio, { clientId: c?._id || '', pan: d.pan, name: d.investorName });
      const ex = have.get(key); if (!ex) { add.push({ ...d, misses: 0 }); have.set(key, d); } else { const keep = ex.status === 'Bounced' && status === 'Active' ? { status: 'Bounced' } : {}; const patch = {}; for (const [k, v] of Object.entries({ ...d, ...keep })) if (ex[k] !== v) patch[k] = v; if (Object.keys(patch).length && ex._id) set.push([ex._id, patch]); }
    }
    await col('sips').insertMany(add); await col('sips').bulkSet(set); await noteFolios(folios); const bounced = await sipBounces();
    return { inserted: add.length, updated: set.length, unmatched, bounced, total: round2(add.reduce((a, d) => a + (d.status === 'Active' ? d.amount : 0), 0)), note: [bounced ? `${bounced} registrations marked as bounced from rejected instalments on record` : '', unmatched ? `${unmatched} registrations are for investors not on the client list` : ''].filter(Boolean).join('; ') };
  },
  async rta_aum(rows, map, ctx = {}) {
    const t = locate(rows, 'rta_aum', map); const M = await matcher(); const docs = []; const folios = new Map(); let unmatched = 0; let asOn = '';
    for (const r of t.body) {
      const folio = t.g(r, 'folio').replace(/\.0$/, ''); const scheme = t.g(r, 'scheme'); const units = num(t.raw(r, 'units')); if (!folio || !scheme) continue; const nav = num(t.raw(r, 'nav')); const value = num(t.raw(r, 'value')) || round2(units * nav);
      const c = M.find({ pan: t.g(r, 'pan'), folio, name: t.g(r, 'investor') }); if (!c) unmatched++; else M.seeFolio(folio, c._id); asOn = feedDate(t.raw(r, 'date')) || asOn;
      docs.push({ key: `${folio}:${t.g(r, 'isin') || t.g(r, 'schemeCode') || nk(scheme)}`, folio, scheme, schemeCode: t.g(r, 'schemeCode'), isin: t.g(r, 'isin'), amc: t.g(r, 'amc'), investorName: t.g(r, 'investor'), pan: normPan(t.g(r, 'pan')), clientId: c?._id || '', units, nav: nav || (units ? round2(value / units) : 0), value, asOn: feedDate(t.raw(r, 'date')) });
      if (!folios.has(folio)) folios.set(folio, { amc: t.g(r, 'amc'), clientId: c?._id || '', pan: normPan(t.g(r, 'pan')), name: t.g(r, 'investor') });
    }
    const fl = [...new Set(docs.map((d) => d.folio))]; for (let i = 0; i < fl.length; i += 500) await col('folio_balances').removeMany({ folio: { $in: fl.slice(i, i + 500) } });
    await col('folio_balances').insertMany(docs); await noteFolios(folios); ctx.rebuild = true;
    return { inserted: docs.length, unmatched, total: round2(docs.reduce((a, d) => a + d.value, 0)), note: [asOn ? `balances as on ${asOn}` : '', unmatched ? `${unmatched} rows are for investors not on the client list` : ''].filter(Boolean).join('; ') };
  },
  async rta_folio(rows, map, ctx = {}) {
    const t = locate(rows, 'rta_folio', map); const M = await matcher(); const folios = new Map(); const fill = new Map(); let unmatched = 0; const bals = []; const withBal = t.idx.scheme != null && t.idx.units != null;
    for (const r of t.body) {
      const folio = t.g(r, 'folio').replace(/\.0$/, ''); const name = t.g(r, 'investor'); if (!folio || !name) continue; const pan = normPan(t.g(r, 'pan')); const c = M.find({ pan, folio, name }); if (!c) unmatched++; else M.seeFolio(folio, c._id);
      const email = normEmail(t.g(r, 'email')); const mobile = normMobile(t.g(r, 'mobile')); const nominee = t.g(r, 'nominee'); const kyc = t.g(r, 'kyc');
      if (withBal && t.g(r, 'scheme')) { const units = num(t.raw(r, 'units')); const value = num(t.raw(r, 'value')); bals.push({ key: `${folio}:${t.g(r, 'schemeCode') || nk(t.g(r, 'scheme'))}`, folio, scheme: t.g(r, 'scheme'), schemeCode: t.g(r, 'schemeCode'), isin: '', amc: t.g(r, 'amc'), investorName: name, pan, clientId: c?._id || '', units, nav: units ? round2(value / units) : 0, value, asOn: feedDate(t.raw(r, 'date')) }); }
      folios.set(folio, { amc: t.g(r, 'amc'), clientId: c?._id || '', pan, name, email, mobile, bank: t.g(r, 'bank'), account: t.g(r, 'account').slice(-4), ifsc: t.g(r, 'ifsc'), nominee, taxStatus: t.g(r, 'taxStatus'), holding: t.g(r, 'holding'), kyc, city: t.g(r, 'city') });
      // contact enrichment: the registrar's record fills a blank on ours, never overwrites
      if (c) { const p = fill.get(c._id) || {}; if (!c.pan && pan) p.pan = pan; if (!c.email && email) p.email = email; if (!c.mobile && mobile) p.mobile = mobile; if (!c.dob && feedDate(t.raw(r, 'dob'))) p.dob = feedDate(t.raw(r, 'dob')); if (nominee && c.nominee !== true) p.nominee = true; if (/hold|reject|fail|not/i.test(kyc)) p.kycStatus = 'On hold'; else if (/ok|verified|valid|regist|complete|^y/i.test(kyc)) p.kycStatus = 'Verified'; if (Object.keys(p).length) fill.set(c._id, p); }
    }
    await noteFolios(folios); await col('clients').bulkSet([...fill.entries()]);
    if (bals.length) { const fl = [...new Set(bals.map((d) => d.folio))]; for (let i = 0; i < fl.length; i += 500) await col('folio_balances').removeMany({ folio: { $in: fl.slice(i, i + 500) } }); await col('folio_balances').insertMany(bals); ctx.rebuild = true; }
    return { inserted: folios.size, updated: fill.size, unmatched, note: [bals.length ? `${bals.length} folio balances taken from the same file` : '', fill.size ? `${fill.size} clients had a blank filled from the registrar's record` : '', unmatched ? `${unmatched} folios are for investors not on the client list` : ''].filter(Boolean).join('; ') };
  },
  async rta_brok(rows, map) {
    const t = locate(rows, 'rta_brok', map); const M = await matcher(); const docs = [];
    for (const r of t.body) {
      const amount = num(t.raw(r, 'amount')); const scheme = t.g(r, 'scheme'); if (!amount || !scheme) continue; const folio = t.g(r, 'folio').replace(/\.0$/, ''); const c = M.find({ folio, name: t.g(r, 'investor') }); const to = feedDate(t.raw(r, 'to')) || feedDate(t.raw(r, 'from')) || today(); const kd = t.g(r, 'kind').toLowerCase();
      docs.push({ kind: 'MF trail', via: 'Registrar', sub: /upfront|up-front|one.?time/.test(kd) ? 'Upfront' : /incent/.test(kd) ? 'Incentive' : /claw/.test(kd) ? 'Clawback' : 'Trail', source: scheme, product: scheme, amc: t.g(r, 'amc'), folio, clientId: c?._id || '', clientCode: c ? '' : t.g(r, 'investor'), advisorId: c?.advisorId || '', period: to.slice(0, 7), amount, assets: num(t.raw(r, 'assets')), rate: num(t.raw(r, 'rate')), tds: num(t.raw(r, 'tds')), received: true, receivedOn: to, note: folio ? `folio ${folio}` : '' });
    }
    const periods = [...new Set(docs.map((d) => d.period))]; for (const p of periods) await col('revenue_lines').removeMany({ kind: 'MF trail', via: 'Registrar', period: p });
    await col('revenue_lines').insertMany(docs);
    return { inserted: docs.length, periods, total: round2(docs.reduce((a, d) => a + d.amount, 0)), note: `Replaces the registrar commission lines of ${periods.join(', ')}` };
  },
  async ledger(rows, map) {
    const t = locate(rows, 'ledger', map); const acc = new Map((await col('accounts').find({ book: { $in: ['MO', 'BAH'] } }, { fields: { code: 1, clientId: 1, book: 1 } })).map((a) => [String(a.code).toUpperCase(), a])); const set = []; const per = new Map(); let unknown = 0; let asOn = '';
    for (const r of t.body) { const code = t.g(r, 'code').replace(/\.0$/, '').toUpperCase(); if (!code) continue; const a = acc.get(code); if (!a) { unknown++; continue; } const bal = num(t.raw(r, 'balance')); asOn = feedDate(t.raw(r, 'date')) || asOn; set.push([a._id, { ledgerBalance: bal, ledgerOn: feedDate(t.raw(r, 'date')) || today() }]); if (a.clientId) per.set(a.clientId, (per.get(a.clientId) || 0) + bal); }
    await col('accounts').bulkSet(set); await col('clients').bulkSet([...per.entries()].map(([id, v]) => [id, { ledgerBalance: round2(v), ledgerOn: asOn || today() }]));
    // money lying idle above the set amount raises one alert a month for the relationship manager
    const { getRules } = await import('./incentive.js'); const { first } = await import('./automation.js'); const lim = num((await getRules()).engage?.idleBalanceAbove) || 50000; const bigIds = [...per.entries()].filter(([, v]) => v >= lim).map(([id]) => id); let alerts = 0;
    for (let i = 0; i < bigIds.length; i += 500) for (const c of await col('clients').find({ _id: { $in: bigIds.slice(i, i + 500) } }, { fields: { name: 1, advisorId: 1 } })) { if (!(await first(`idle:${c._id}:${today().slice(0, 7)}`))) continue; await col('alerts').insert({ title: `Idle balance in the broking ledger: ${c.name}`, kind: 'Idle money', clientId: c._id, ownerId: c.advisorId || 'admin', severity: per.get(c._id) >= lim * 5 ? 'High' : 'Medium', amount: round2(per.get(c._id)), status: 'Open', at: now(), detail: 'Credit balance lying in the ledger; suggest where it could go' }); alerts++; }
    return { updated: set.length, alerts, total: round2([...per.values()].reduce((a, v) => a + Math.max(0, v), 0)), note: [alerts ? `${alerts} idle-money alerts raised` : '', `credit balances total ${Math.round([...per.values()].reduce((a, v) => a + Math.max(0, v), 0)).toLocaleString('en-IN')}`, unknown ? `${unknown} codes are not on the client list` : ''].filter(Boolean).join('; ') };
  },
};

// A rejected SIP instalment marks its registration as bounced; a later good instalment clears it. Worked out from
// what is on record (rejected entries and SIP purchases of the last five months), so the order files arrive in does not matter.
export async function sipBounces() {
  const sips = await col('sips').find({ status: { $in: ['Active', 'Bounced'] }, kind: { $nin: ['STP', 'SWP'] } }); if (!sips.length) return 0; const since = isoDate(new Date(Date.now() - 150 * 864e5));
  const by = new Map(); const put = (k, s2) => { const l = by.get(k); if (l) l.push(s2); else by.set(k, [s2]); }; for (const s2 of sips) { if (s2.folio) put(`${s2.folio}:${nk(s2.scheme)}`, s2); if (s2.clientId) put(`${s2.clientId}:${nk(s2.scheme)}`, s2); }
  const pick = (x) => { const list = (x.folio && by.get(`${x.folio}:${nk(x.scheme)}`)) || (x.clientId && by.get(`${x.clientId}:${nk(x.scheme)}`)) || []; return list.find((s2) => Math.abs(num(s2.amount) - num(x.amount)) < 1) || list[0]; };
  const ev = new Map(); const note = (x, okay) => { const s2 = pick(x); if (!s2) return; const l = ev.get(s2._id); const e = { date: x.date, okay, reason: x.reason || '' }; if (l) l.push(e); else ev.set(s2._id, [e]); };
  for (const x of await col('tx_rejects').find({ date: { $gte: since } })) if (x.type === 'SIP Purchase' || x.sipNo) note(x, false);
  for (const x of await col('transactions').find({ type: 'SIP Purchase', date: { $gte: since } }, { fields: { folio: 1, scheme: 1, clientId: 1, amount: 1, date: 1 } })) note(x, true);
  const set = []; let n = 0; const byId = new Map(sips.map((s2) => [s2._id, s2]));
  for (const [id, list] of ev) {
    const s2 = byId.get(id); list.sort((a, b) => a.date.localeCompare(b.date) || (a.okay ? 1 : -1)); let misses = 0; let reason = ''; for (let i = list.length - 1; i >= 0 && !list[i].okay; i--) { misses++; reason = reason || list[i].reason; }
    const lastGood = [...list].reverse().find((e) => e.okay)?.date || s2.lastDebit || ''; const lastBad = [...list].reverse().find((e) => !e.okay)?.date || s2.lastBounce || '';
    const status = misses ? 'Bounced' : s2.status === 'Bounced' ? 'Active' : s2.status; const patch = {};
    if (num(s2.misses) !== misses) patch.misses = misses; if (s2.status !== status) patch.status = status; if (lastGood && s2.lastDebit !== lastGood) patch.lastDebit = lastGood; if (lastBad && s2.lastBounce !== lastBad) patch.lastBounce = lastBad; if (misses && (reason || 'Payment not received') !== s2.reason) patch.reason = reason || 'Payment not received';
    if (Object.keys(patch).length) { set.push([id, patch]); if (misses > num(s2.misses)) n++; }
  }
  await col('sips').bulkSet(set); return n;
}

// Scheme-level holdings worked out from the registrar feed: units and cost from the transactions (first in, first
// out), units and value from the balance file when one is loaded, price from the scheme master when it has one.
export async function rebuildHoldings() {
  const tx = await col('transactions').find({ rta: { $in: ['CAMS', 'KFintech'] } }); const bal = await col('folio_balances').find({}); if (!tx.length && !bal.length) return { holdings: 0 };
  const schemes = await col('schemes').find({}, { fields: { code: 1, isin: 1, name: 1, nav: 1, amc: 1, category: 1 } }); const sIsin = new Map(); const sName = new Map(); for (const s of schemes) { if (s.isin) sIsin.set(s.isin, s); sName.set(nk(s.name), s); }
  // one scheme can be named three ways across files (ISIN, registrar code, name): learn which belong together
  const canon = new Map(); const learn = (o) => { const k = schemeKey(o); if (o.schemeCode && (o.isin || !canon.has(`c:${o.schemeCode}`))) canon.set(`c:${o.schemeCode}`, k); if (o.scheme && (o.isin || o.schemeCode || !canon.has(`n:${nk(o.scheme)}`)) && !(canon.get(`n:${nk(o.scheme)}`) || '').startsWith('INF')) canon.set(`n:${nk(o.scheme)}`, k); };
  for (const t of tx) learn(t); for (const b of bal) learn(b);
  const keyOf = (o) => { let k = schemeKey(o); for (let i = 0; i < 3; i++) { const n = canon.get(k); if (!n || n === k) break; k = n; } return k; };
  const G = new Map(); const grp = (folio, o) => { const k = `${folio}:${keyOf(o)}`; let g = G.get(k); if (!g) { g = { folio, scheme: o.scheme, isin: o.isin || '', schemeCode: o.schemeCode || '', amc: o.amc || '', clientId: o.clientId || '', investorName: o.investorName || '', lots: [], flows: [], lastNav: 0, lastDate: '' }; G.set(k, g); } if (!g.clientId && o.clientId) g.clientId = o.clientId; return g; };
  for (const t of tx.sort((a, b) => a.date.localeCompare(b.date))) {
    const g = grp(t.folio, t); const u = num(t.units) || (num(t.nav) ? num(t.amount) / num(t.nav) : 0); if (num(t.nav)) { g.lastNav = num(t.nav); g.lastDate = t.date; }
    if (IN.test(t.type)) { g.lots.push({ units: u, cost: num(t.amount), date: t.date }); if (!/reinvest/i.test(t.type)) g.flows.push({ date: t.date, amount: -num(t.amount) }); }
    else if (OUT.test(t.type)) { let left = u; while (left > 1e-6 && g.lots.length) { const lot = g.lots[0]; const use = Math.min(left, lot.units); lot.cost -= lot.units ? (lot.cost * use) / lot.units : 0; lot.units -= use; left -= use; if (lot.units <= 1e-6) g.lots.shift(); } g.flows.push({ date: t.date, amount: num(t.amount) }); }
    else if (t.type === 'Dividend') g.flows.push({ date: t.date, amount: num(t.amount) });
  }
  for (const b of bal) { const g = grp(b.folio, b); g.bal = b; if (!g.isin && b.isin) g.isin = b.isin; }
  const goalOf = new Map((await col('holdings').find({ via: 'Registrar', goalId: { $nin: ['', null] } }, { fields: { key: 1, goalId: 1 } })).map((h) => [h.key, h.goalId]));
  const docs = []; for (const [key, g] of G) {
    let units = g.lots.reduce((a, l) => a + l.units, 0); let invested = g.lots.reduce((a, l) => a + l.cost, 0); const s = (g.isin && sIsin.get(g.isin)) || sName.get(nk(g.scheme));
    if (g.bal) { if (units > 1e-6 && Math.abs(units - g.bal.units) > 0.01) invested = (invested * g.bal.units) / units; units = g.bal.units; }
    if (units < 0.001) continue; const nav = num(s?.nav) || num(g.bal?.nav) || g.lastNav; const value = g.bal && !s?.nav ? num(g.bal.value) : round2(units * nav);
    const r = g.flows.length ? xirr([...g.flows, { date: today(), amount: value }]) : null;
    // gains split by how long each lot has been held (one year makes equity gains long-term); the balance file's units win
    const k = units && g.lots.length ? units / Math.max(1e-9, g.lots.reduce((a, l) => a + l.units, 0)) : 1; const yr = isoDate(new Date(Date.now() - 365 * 864e5)); let st = 0, lt = 0, su = 0, lu = 0; for (const l of g.lots) { const u = l.units * k; const gain = u * nav - l.cost * k; if (l.date <= yr) { lt += gain; lu += u; } else { st += gain; su += u; } } const diff = value - round2(invested) - (st + lt); if (su + lu > 0) { st += (diff * su) / (su + lu); lt += (diff * lu) / (su + lu); } // rounding of units and the balance file's own value, shared out
    docs.push({ key, via: 'Registrar', source: 'Feed', folio: g.folio, scheme: s?.name || g.scheme, schemeCode: s?.code || g.schemeCode, isin: g.isin || s?.isin || '', amc: s?.amc || g.amc, category: s?.category || '', clientId: g.clientId, investorName: g.investorName, units: Math.round(units * 1000) / 1000, nav, value, invested: round2(invested), xirr: r == null || !isFinite(r) ? null : Math.round(r * 10000) / 10000, stGain: round2(st), ltGain: round2(lt), since: g.lots[0]?.date || '', goalId: goalOf.get(key) || '' });
  }
  await col('holdings').removeMany({ via: 'Registrar' }); await col('holdings').insertMany(docs);
  return { holdings: docs.length, value: round2(docs.reduce((a, d) => a + d.value, 0)) };
}

// Rows that came without a client: link once (by PAN or name), then every file after that knows.
export async function unmatchedInvestors(limit = 200) {
  const out = new Map(); const add = (x, what) => { const k = x.pan || normName(x.investorName || x.name || ''); if (!k) return; const o = out.get(k) || { key: k, pan: x.pan || '', name: x.investorName || x.name || '', folios: new Set(), rows: 0, value: 0, what: new Set() }; o.rows++; if (x.folio) o.folios.add(x.folio); o.value += num(x.value); o.what.add(what); out.set(k, o); };
  for (const x of await col('folios').find({ clientId: '' })) add(x, 'folio'); for (const x of await col('transactions').find({ clientId: '', rta: { $in: ['CAMS', 'KFintech'] } }, { fields: { pan: 1, investorName: 1, folio: 1 } })) add(x, 'transactions'); for (const x of await col('folio_balances').find({ clientId: '' })) add(x, 'balances'); for (const x of await col('sips').find({ clientId: '', via: 'Registrar' })) add(x, 'SIPs');
  return [...out.values()].sort((a, b) => b.value - a.value || b.rows - a.rows).slice(0, limit).map((o) => ({ ...o, folios: [...o.folios].slice(0, 6).join(', '), what: [...o.what].join(', '), value: round2(o.value) }));
}
export async function rematch() {
  const M = await matcher(); let n = 0;
  for (const [name, extra] of [['folios', {}], ['transactions', { rta: { $in: ['CAMS', 'KFintech'] } }], ['folio_balances', {}], ['sips', { via: 'Registrar' }]]) { const set = []; for (const x of await col(name).find({ clientId: '', ...extra })) { const c = M.find({ pan: x.pan, folio: x.folio, name: x.investorName || x.name }); if (c) { set.push([x._id, name === 'folios' || name === 'folio_balances' ? { clientId: c._id } : { clientId: c._id, advisorId: c.advisorId || '' }]); M.seeFolio(x.folio, c._id); } } await col(name).bulkSet(set); n += set.length; }
  const h = await rebuildHoldings(); return { linked: n, ...h };
}
export async function linkInvestor(key, clientId) { const a = (await getSetting('feed_alias')) || {}; a[key] = clientId; await setSetting('feed_alias', a); return rematch(); }
// Investors in the registrar's files who are not on the client list at all: add them as clients (PAN must be present and new).
export async function adoptInvestors(user) {
  const have = new Set((await col('clients').find({ pan: { $ne: '' } }, { fields: { pan: 1 } })).map((c) => c.pan)); const add = new Map();
  for (const f of await col('folios').find({ clientId: '' })) { if (!f.pan || have.has(f.pan) || add.has(f.pan)) continue; add.set(f.pan, { name: titleCase(f.name || ''), pan: f.pan, email: f.email || '', mobile: f.mobile || '', city: f.city || '', nominee: !!f.nominee, books: ['MF'], source: 'Registrar file', status: 'Active', aumMf: 0, aumEquity: 0, aumTotal: 0, advisorId: '', tier: 'Bronze', addedBy: user?.name || '' }); }
  await col('clients').insertMany([...add.values()]); const r = await rematch(); return { added: add.size, ...r };
}

// SIP book movement between two dates, from the register.
export async function sipMovement(from, to, filter = {}) {
  const s = await col('sips').find({ kind: 'SIP', ...filter }); const live = (x, d) => x.startDate && x.startDate <= d && !(x.ceasedOn && x.ceasedOn <= d) && !(x.endDate && x.endDate < d) && !(['Cancelled', 'Ended'].includes(x.status) && !x.ceasedOn && !x.endDate);
  const A = (list) => round2(list.reduce((a, x) => a + num(x.amount), 0)); const open = s.filter((x) => live(x, from)); const close = s.filter((x) => live(x, to)); const fresh = s.filter((x) => x.startDate > from && x.startDate <= to);
  const ceased = s.filter((x) => x.ceasedOn && x.ceasedOn > from && x.ceasedOn <= to && (!x.endDate || x.ceasedOn < x.endDate)); const expired = s.filter((x) => x.endDate && x.endDate >= from && x.endDate < to && !(x.ceasedOn && x.ceasedOn < x.endDate));
  return { from, to, count: close.length, opening: A(open), fresh: A(fresh), freshCount: fresh.length, ceased: A(ceased), ceasedCount: ceased.length, expired: A(expired), expiredCount: expired.length, closing: A(close), bounced: s.filter((x) => x.status === 'Bounced').length };
}
export { nk, isoDate, uid };

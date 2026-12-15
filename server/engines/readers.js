// Reading documents by rule, on this server: bills, bank statements, mutual fund account statements (CAS) and the
// tax credit statement (Form 26AS). Filling a PDF form and signing a document. No language model is needed for any of it.
import crypto from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { pdfLines, docText } from './intake.js';
import { num, round2 } from '../../shared/util.js';

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const p2 = (n) => String(n).padStart(2, '0');
const yr = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
const DATE = /\b(\d{1,2})[\/\-. ](\d{1,2}|[A-Za-z]{3,4})[\/\-. ,]+(\d{4}|\d{2})\b/;
export function readDate(s) { const m = String(s || '').match(DATE); if (!m) return ''; const mo = /\d/.test(m[2]) ? Number(m[2]) : MON[m[2].toLowerCase()]; const d = Number(m[1]); if (!mo || mo > 12 || d < 1 || d > 31) return ''; return `${yr(m[3])}-${p2(mo)}-${p2(d)}`; }
const AMT = /(?<![\d.])(\d{1,3}(?:,\d{2,3})+|\d+)\.(\d{2})(?!\d)/g;
const amounts = (s) => [...String(s).matchAll(AMT)].map((m) => ({ v: Number(`${m[1].replace(/,/g, '')}.${m[2]}`), at: m.index, len: m[0].length }));

// ---- a bill or receipt: total, date, seller, GST number
export function readBill(text) {
  const lines = String(text || '').split(/\n/).map((l) => l.trim()).filter(Boolean); let amount = 0; let how = '';
  const pri = [/grand\s*total|total\s*amount|amount\s*payable|net\s*payable|net\s*amount|total\s*payable|bill\s*amount|amount\s*paid/i, /\btotal\b/i];
  for (const re of pri) { for (const l of [...lines].reverse()) { if (re.test(l) && !/sub\s*-?\s*total|total\s*(qty|items|quantity)|tax\s*total/i.test(l)) { const a = amounts(l); if (a.length) { amount = a[a.length - 1].v; how = l; break; } } } if (amount) break; }
  if (!amount) { const all = lines.flatMap((l) => (/(rs\.?|₹|inr)/i.test(l) ? amounts(l) : [])); if (all.length) { amount = Math.max(...all.map((a) => a.v)); how = 'largest rupee amount on the bill'; } }
  const date = lines.map(readDate).find(Boolean) || ''; const gstin = (String(text).match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/) || [])[0] || '';
  const vendor = lines.find((l) => /[A-Za-z]{3}/.test(l) && !/invoice|bill|receipt|tax|date|gst|phone|ph[:.]|mob|www|@/i.test(l)) || '';
  const kind = /petrol|diesel|fuel|hpcl|iocl|bpcl|indian oil|bharat petroleum/i.test(text) ? 'Conveyance' : /hotel|lodg|train|irctc|flight|airline|bus|cab|uber|ola|rapido/i.test(text) ? 'Travel' : /restaurant|cafe|food|meal|dine|swiggy|zomato/i.test(text) ? 'Client meeting' : /airtel|jio|vodafone|\bvi\b|recharge|mobile|broadband/i.test(text) ? 'Phone' : 'Other';
  return { amount: round2(amount), date, vendor: vendor.slice(0, 80), gstin, kind, how };
}

// ---- bank statement: rows from a spreadsheet or lines from a PDF, then categories and a monthly cash-flow picture
const CATS = [
  ['Salary and income', 'in', /\bsal(ary)?\b|payroll|\bsalary\b|stipend|pension|wages/i],
  ['Interest and dividend', 'in', /\bint(erest)?\b.*\b(cr|credit|paid)|int\.pd|interest|dividend|\bdiv\b|idcw/i],
  ['Mutual funds and SIPs', 'out', /mutual fund|\bmf\b|\bsip\b|bse ?star|nse ?clear|nsccl|icclmf|cams|kfin|indian clearing|amc\b/i],
  ['Insurance', 'out', /\blic\b|insurance|premium|policy/i],
  ['EMIs and loans', 'out', /\bemi\b|loan|home ?fin|bajaj fin|hdfc ltd|ach\s*d|nach.*(fin|loan)|ecs.*(loan|fin)/i],
  ['Rent', 'out', /\brent\b/i],
  ['Home and bills', 'out', /electric|power|wbsedcl|cesc|bses|tata power|water|gas\b|lpg|indane|hp gas|bharat gas|broadband|airtel|jio|vodafone|\bvi\b|dth|tata ?play|maintenance|society/i],
  ['Food and daily', 'out', /swiggy|zomato|bigbasket|blinkit|zepto|dmart|grocer|kirana|restaurant|cafe|food|milk|instamart|more retail|spencer/i],
  ['Shopping', 'out', /amazon|flipkart|myntra|ajio|nykaa|meesho|reliance (retail|digital)|croma/i],
  ['Travel and fuel', 'out', /petrol|diesel|fuel|hpcl|iocl|bpcl|uber|ola|rapido|irctc|makemytrip|indigo|air india|fastag/i],
  ['Health', 'out', /pharma|medic|hospital|clinic|apollo|diagnos|lab\b|1mg|netmeds|pharmeasy/i],
  ['Education', 'out', /school|college|tuition|fees|university|byju|academy/i],
  ['Tax', 'out', /\btds\b|income tax|\bgst\b|advance tax|challan|cbdt/i],
  ['Cash withdrawn', 'out', /\batm\b|cash wd|cash withdrawal|\bcwdr\b|nwd|atw/i],
  ['Charges', 'out', /charge|fee\b|\bsms\b chg|amc chg|penal|gst on/i],
];
export function categorize(narr, dir) { for (const [cat, side, re] of CATS) if (side === dir && re.test(narr)) return cat; return dir === 'in' ? 'Other money in' : /upi|imps|neft|rtgs|transfer|trf/i.test(narr) ? 'Transfers and UPI' : 'Other spending'; }
const clean = (s) => String(s || '').replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, ' ').replace(/\b\d{9,}\b/g, ' ').replace(/\s{2,}/g, ' ').trim();
// rows: arrays of cells (spreadsheet); finds the header and reads each row
export function statementFromRows(rows) {
  const nk = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, ''); let h = -1; let I = {};
  for (let i = 0; i < Math.min(rows.length, 40); i++) { const hd = (rows[i] || []).map(nk); const f = (...xs) => hd.findIndex((c) => xs.some((x) => c === x || c.startsWith(x))); const d = f('txndate', 'transactiondate', 'date', 'valuedate', 'postdate', 'trandate'); const n = f('narration', 'description', 'particulars', 'remarks', 'details', 'transactiondetails', 'transactionremarks'); const dr = f('withdrawal', 'debit', 'withdrawalamt', 'dr', 'debitamount', 'withdrawals'); const cr = f('deposit', 'credit', 'depositamt', 'cr', 'creditamount', 'deposits'); const bal = f('balance', 'closingbalance', 'runningbalance'); const amt = f('amount', 'transactionamount', 'amountinr'); const drcr = f('drcr', 'type', 'crdr', 'debitcredit'); if (d >= 0 && n >= 0 && ((dr >= 0 && cr >= 0) || amt >= 0)) { h = i; I = { d, n, dr, cr, bal, amt, drcr }; break; } }
  if (h < 0) return null; const out = [];
  for (const r of rows.slice(h + 1)) { if (!r) continue; const date = typeof r[I.d] === 'number' ? new Date(Math.round((r[I.d] - 25569) * 864e5)).toISOString().slice(0, 10) : readDate(r[I.d]); if (!date) continue; let debit = I.dr >= 0 ? Math.abs(num(r[I.dr])) : 0; let credit = I.cr >= 0 ? Math.abs(num(r[I.cr])) : 0; if (I.amt >= 0 && !debit && !credit) { const a = num(r[I.amt]); const t = String(r[I.drcr] ?? '').toLowerCase(); if (/^d|dr|debit|withdraw/.test(t) || a < 0) debit = Math.abs(a); else credit = Math.abs(a); } if (!debit && !credit) continue; out.push({ date, narration: clean(r[I.n]), debit, credit, balance: I.bal >= 0 && r[I.bal] !== '' && r[I.bal] != null ? num(r[I.bal]) : null }); }
  return out;
}
// lines: printed lines of a PDF statement. A row starts with a date; its last amount is the balance; the change in
// balance tells money in from money out. Lines without a date continue the row above.
export function statementFromLines(lines) {
  const rows = []; let cur = null;
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue; const start = l.match(/^(\d{1,2}[\/\-. ](?:\d{1,2}|[A-Za-z]{3})[\/\-. ,]+(?:\d{4}|\d{2}))\b/);
    if (start && readDate(start[1])) { const a = amounts(l); if (!a.length) { cur = null; continue; } const balance = a.length >= 2 ? a[a.length - 1].v : null; const nums = a.length >= 2 ? a.slice(0, -1) : a; const firstAmt = nums[0]; let narr = l.slice(start[0].length, firstAmt.at).replace(/^\s*\d{1,2}[\/\-. ](?:\d{1,2}|[A-Za-z]{3})[\/\-. ,]+(?:\d{4}|\d{2})\s*/, ''); const tagged = /\b(cr|dr)\b\.?\s*$/i.exec(l.slice(0, a[a.length - 1].at)) || /\b(cr|dr)\b/i.exec(l.slice(firstAmt.at)); const moneyCells = nums.filter((x) => x.v !== 0); const amt = moneyCells.length ? moneyCells[moneyCells.length - 1].v : 0; cur = { date: readDate(start[1]), narration: clean(narr), amt, balance, tag: tagged ? tagged[1].toLowerCase() : '' }; if (amt) rows.push(cur); }
    else if (cur && !/^(page|statement|opening|closing|total|date\b|txn|value date)/i.test(l) && !amounts(l).length) cur.narration = clean(`${cur.narration} ${l}`).slice(0, 200);
  }
  const out = []; let prev = null;
  for (const r of rows) { let dir = r.tag === 'cr' ? 'in' : r.tag === 'dr' ? 'out' : ''; if (!dir && prev != null && r.balance != null) dir = Math.abs(prev + r.amt - r.balance) < 0.02 ? 'in' : Math.abs(prev - r.amt - r.balance) < 0.02 ? 'out' : ''; if (!dir) dir = /\b(by|cr|credit|neft cr|imps cr|upi cr|salary|interest|refund|reversal)\b/i.test(r.narration) ? 'in' : 'out'; out.push({ date: r.date, narration: r.narration, debit: dir === 'out' ? r.amt : 0, credit: dir === 'in' ? r.amt : 0, balance: r.balance }); if (r.balance != null) prev = r.balance; }
  return out;
}
export function analyseStatement(txns) {
  const t = txns.filter((x) => x.date).sort((a, b) => a.date.localeCompare(b.date)); if (!t.length) return null; const months = new Map();
  for (const x of t) { const m = x.date.slice(0, 7); const o = months.get(m) || { month: m, income: 0, spend: 0, by: {} }; const dir = x.credit ? 'in' : 'out'; x.category = categorize(x.narration, dir); if (dir === 'in') o.income += x.credit; else o.spend += x.debit; o.by[x.category] = (o.by[x.category] || 0) + (x.credit || x.debit); months.set(m, o); }
  const list = [...months.values()]; const full = list.length > 2 ? list.slice(1, -1) : list; const n = full.length || 1; const avg = (f) => round2(full.reduce((a, m) => a + f(m), 0) / n);
  const cats = {}; for (const m of full) for (const [k, v] of Object.entries(m.by)) cats[k] = (cats[k] || 0) + v; const inCats = new Set(['Salary and income', 'Interest and dividend', 'Other money in']);
  const salary = t.filter((x) => x.category === 'Salary and income'); const salaryDay = salary.length ? Math.round(salary.reduce((a, x) => a + Number(x.date.slice(8, 10)), 0) / salary.length) : null;
  const rec = new Map(); for (const x of t.filter((y) => y.debit && ['EMIs and loans', 'Mutual funds and SIPs', 'Insurance', 'Rent'].includes(y.category))) { const k = `${x.category}|${Math.round(x.debit)}`; const o = rec.get(k) || { category: x.category, amount: round2(x.debit), months: new Set(), example: x.narration.slice(0, 60) }; o.months.add(x.date.slice(0, 7)); rec.set(k, o); }
  const bal = t.filter((x) => x.balance != null).map((x) => x.balance);
  return { from: t[0].date, to: t[t.length - 1].date, rows: t.length, months: list.map((m) => ({ month: m.month, income: round2(m.income), spend: round2(m.spend), net: round2(m.income - m.spend) })), income: avg((m) => Object.entries(m.by).filter(([k]) => k === 'Salary and income' || k === 'Interest and dividend').reduce((a, [, v]) => a + v, 0)) || avg((m) => m.income), allIn: avg((m) => m.income), spend: avg((m) => m.spend),
    expenses: Object.entries(cats).filter(([k]) => !inCats.has(k)).map(([cat, v]) => ({ cat, amount: round2(v / n) })).sort((a, b) => b.amount - a.amount), recurring: [...rec.values()].filter((r) => r.months.size >= 2).map((r) => ({ ...r, months: r.months.size })), salaryDay, latestBalance: bal.length ? bal[bal.length - 1] : null, minBalance: bal.length ? Math.min(...bal) : null, avgBalance: bal.length ? round2(bal.reduce((a, v) => a + v, 0) / bal.length) : null };
}
export async function readBankStatement({ data, mime, name, password }) {
  const buf = Buffer.from(data, 'base64'); let txns = null;
  if (buf.subarray(0, 5).toString() === '%PDF-' || /pdf/i.test(mime || '')) { const pages = await pdfLines(buf, password); txns = statementFromLines(pages.flat()); if (!txns.length) { const t = pages.flat().join(' '); if (t.replace(/\s/g, '').length < 40) throw new Error('This PDF is a scanned picture: download the statement from net banking as a PDF or Excel file instead'); } }
  else { const { readWorkbook } = await import('./importers.js'); const sheets = await readWorkbook(buf); for (const rows of Object.values(sheets)) { txns = statementFromRows(rows); if (txns?.length) break; } }
  if (!txns?.length) throw new Error(`No transactions were recognised in ${name || 'this file'}. Use the statement downloaded from net banking (PDF, Excel or CSV).`);
  return { txns, analysis: analyseStatement(txns) };
}

// ---- consolidated account statement (CAMS / KFintech CAS): closing balance of every scheme
export function casFromLines(lines) {
  const out = []; let folio = ''; let scheme = null; const L = lines.map((l) => l.replace(/\s+/g, ' ').trim());
  for (let i = 0; i < L.length; i++) {
    const l = L[i]; const f = l.match(/Folio No\s*[:.]?\s*([A-Z0-9\/ ]+?)(?:\s{1,}(?:PAN|KYC|Nominee)|$)/i); if (f) folio = f[1].replace(/\s+/g, ' ').trim();
    const isin = l.match(/\b(INF[A-Z0-9]{9})\b/); if (isin && /ISIN/i.test(l)) { const name = l.split(/\s*-?\s*ISIN/i)[0].replace(/^[A-Z0-9]{2,8}\s*-\s*/, '').replace(/\((?:Non-Demat|Demat)\)/i, '').replace(/\s*-\s*$/, '').trim(); const reg = (l.match(/Registrar\s*:\s*(\w+)/i) || [])[1] || ''; scheme = { folio, scheme: name, isin: isin[1], amc: '', registrar: reg }; }
    if (/Closing Unit Balance/i.test(l) && scheme) { const w = [l, L[i + 1] || '', L[i + 2] || ''].join(' '); const units = num((w.match(/Closing Unit Balance\s*:?\s*([\d,]+\.\d+)/i) || [])[1]); const nav = num((w.match(/NAV on [^:]*:\s*(?:INR|Rs\.?)?\s*([\d,]+\.\d+)/i) || [])[1]); const cost = num((w.match(/(?:Total )?Cost Value\s*:?\s*(?:INR|Rs\.?)?\s*([\d,]+\.\d+)/i) || [])[1]); const value = num((w.match(/(?:Market|Valuation) Value[^:]*:\s*(?:INR|Rs\.?)?\s*([\d,]+\.\d+)/i) || [])[1]) || round2(units * nav); const asOn = readDate((w.match(/NAV on ([0-9A-Za-z-]+)/i) || [])[1] || ''); if (units > 0) out.push({ ...scheme, units, nav, invested: cost, value, asOn }); scheme = null; }
  }
  if (!out.length) for (const l of L) { const m = l.match(/^([A-Z0-9]+(?: ?\/ ?\d+)?)\s+(.{8,120}?)\s+([\d,]+\.\d{3,4})\s+([\d,]+\.\d{2,4})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/); if (m) out.push({ folio: m[1], scheme: m[2].trim(), units: num(m[3]), nav: num(m[4]), invested: num(m[5]), value: num(m[6]) }); }
  return out;
}
export async function readCas({ data, password }) { const pages = await pdfLines(Buffer.from(data, 'base64'), password); const h = casFromLines(pages.flat()); const pan = (pages.flat().join(' ').match(/\b[A-Z]{5}\d{4}[A-Z]\b/) || [])[0] || ''; return { holdings: h, pan }; }

// ---- Form 26AS (TRACES text download, ^ separated) or a CSV with deductor, TAN, amount and tax deducted
export function read26as(text) {
  const out = []; const lines = String(text || '').split(/\r?\n/); let part = ''; let cur = null; let assessYear = (String(text).match(/Assessment Year\s*\^?\s*(\d{4}-\d{2,4})/i) || [])[1] || '';
  for (const l of lines) {
    const c = l.split('^').map((x) => x.trim()); if (/^PART[- ]?(I|A)\b/i.test(c[0] || c[1] || '')) part = 'A'; else if (/^PART/i.test(c[0] || c[1] || '')) part = 'other';
    if (part === 'A' && c.length >= 6 && /^\d+$/.test(c[0]) && /^[A-Z]{4}\d{5}[A-Z]$/.test(c[2] || '')) { cur = { deductor: c[1], tan: c[2], paid: num(c[3]), tds: num(c[4]), deposited: num(c[5]), rows: [] }; out.push(cur); continue; }
    if (part === 'A' && cur && c.length >= 8 && c[0] === '' && /^\d+$/.test(c[1]) && /^\d{3}[A-Z]*$/.test(c[2])) cur.rows.push({ section: c[2], date: readDate(c[3]), paid: num(c[7]), tds: num(c[8]) });
  }
  if (!out.length) { const rows = lines.map((l) => l.split(/,|\t/).map((x) => x.replace(/^"|"$/g, '').trim())); const hd = (rows[0] || []).map((x) => x.toLowerCase()); const ix = (re) => hd.findIndex((h) => re.test(h)); const d = ix(/deductor|name/); const t = ix(/tan/); const p = ix(/paid|credited|amount/); const x = ix(/tax deducted|tds/); if (d >= 0 && t >= 0 && x >= 0) for (const r of rows.slice(1)) if (/^[A-Z]{4}\d{5}[A-Z]$/.test(r[t] || '')) out.push({ deductor: r[d], tan: r[t], paid: num(r[p]), tds: num(r[x]), deposited: num(r[x]), rows: [] }); }
  return { assessYear, deductors: out };
}
// quarter of the financial year a date falls in (Apr-Jun = Q1)
export const fyQuarter = (d) => { const m = Number(String(d).slice(5, 7)); const y = Number(String(d).slice(0, 4)); const fy = m >= 4 ? y : y - 1; return `FY${String(fy).slice(2)}-${String(fy + 1).slice(2)} Q${m >= 4 ? Math.ceil((m - 3) / 3) : 4}`; };

// ---- fill a PDF form: its own form fields by name, and text placed at a spot for printed forms without fields
export async function pdfFields(buf) { const pdf = await PDFDocument.load(buf, { ignoreEncryption: true }); const form = pdf.getForm(); return { pages: pdf.getPageCount(), fields: form.getFields().map((f) => ({ name: f.getName(), type: f.constructor.name.replace(/^PDF/, '').replace(/Field$/, '') })), size: pdf.getPage(0).getSize() }; }
export async function fillPdf(buf, map, values, { flatten = true } = {}) {
  const pdf = await PDFDocument.load(buf, { ignoreEncryption: true }); const form = pdf.getForm(); const font = await pdf.embedFont(StandardFonts.Helvetica); const filled = []; const missing = [];
  for (const m of map) {
    const v = m.source === 'fixed' ? m.text : values[m.source]; const s = v == null ? '' : String(v); if (!s && m.source !== 'fixed') { missing.push(m.label || m.source); continue; }
    if (m.field) { let f = null; try { f = form.getField(m.field); } catch { missing.push(m.field); continue; } const kind = f.constructor.name; if (kind === 'PDFTextField') { f.setText(s); f.updateAppearances?.(font); } else if (kind === 'PDFCheckBox') { if (/^(y|yes|true|1|on|x)$/i.test(s)) f.check(); else f.uncheck(); } else if (kind === 'PDFDropdown' || kind === 'PDFOptionList') { try { f.select(s); } catch { missing.push(m.field); continue; } } else if (kind === 'PDFRadioGroup') { try { f.select(s); } catch { missing.push(m.field); continue; } } filled.push(m.field); }
    else if (m.page) { const page = pdf.getPage(Math.max(0, Math.min(pdf.getPageCount() - 1, Number(m.page) - 1))); page.drawText(s, { x: Number(m.x) || 0, y: Number(m.y) || 0, size: Number(m.size) || 10, font, color: rgb(0, 0, 0.35) }); filled.push(`${m.label || m.source} on page ${m.page}`); }
  }
  if (flatten) { try { form.updateFieldAppearances(font); form.flatten(); } catch { /* a form with odd fields stays editable */ } }
  return { bytes: Buffer.from(await pdf.save()), filled, missing };
}

// ---- a signed copy: the document with the drawn signature on its last page, and a certificate page that records
// who signed, when, from where, how they proved it was them, and the fingerprint of the document they saw.
export async function signPdf(buf, { signerName, signature, when, ip, device, place, otpVerified, docName }) {
  const pdf = await PDFDocument.load(buf, { ignoreEncryption: true }); const before = crypto.createHash('sha256').update(buf).digest('hex'); const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const last = pdf.getPage(pdf.getPageCount() - 1); const { width } = last.getSize();
  if (signature) { const png = await pdf.embedPng(Buffer.from(String(signature).replace(/^data:image\/png;base64,/, ''), 'base64')); const w = 150; const h = (png.height / png.width) * w; last.drawImage(png, { x: width - w - 50, y: 60, width: w, height: h }); last.drawText(`Signed by ${signerName} on ${when.slice(0, 16).replace('T', ' ')}`, { x: width - w - 50, y: 48, size: 7.5, font, color: rgb(0.3, 0.3, 0.3) }); }
  const cert = pdf.addPage([595, 842]); let y = 780; const line = (k, v) => { cert.drawText(k, { x: 50, y, size: 10, font: bold }); cert.drawText(String(v ?? '-').slice(0, 95), { x: 210, y, size: 10, font }); y -= 22; };
  cert.drawText('Signature certificate', { x: 50, y: 800, size: 18, font: bold }); y = 760;
  line('Document', docName); line('Signed by', signerName); line('Signed at', `${when.replace('T', ' ').slice(0, 19)} (India time)`); line('Proof of identity', otpVerified ? 'One-time code sent to the registered mobile or email, entered correctly' : 'Signed while signed in to the client app'); line('Signed from', ip || '-'); line('Device', String(device || '-').slice(0, 90)); line('Place (if shared)', place || 'Not shared'); line('Document fingerprint', `${before.slice(0, 32)}`); line('', before.slice(32));
  cert.drawText('The fingerprint is the SHA-256 of the document as it was shown for signing. Any change to that document changes the fingerprint.', { x: 50, y: y - 10, size: 8.5, font, color: rgb(0.35, 0.35, 0.35), maxWidth: 495, lineHeight: 11 });
  cert.drawText('This is an electronic record of consent. It is not an Aadhaar e-signature; that needs a licensed e-sign service provider.', { x: 50, y: y - 40, size: 8.5, font, color: rgb(0.35, 0.35, 0.35), maxWidth: 495, lineHeight: 11 });
  const bytes = Buffer.from(await pdf.save()); return { bytes, before, after: crypto.createHash('sha256').update(bytes).digest('hex') };
}
export { docText };

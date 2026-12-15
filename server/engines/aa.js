// Live bank balances through an Account Aggregator: India's RBI-licensed consent layer. The firm joins as a
// Financial Information User through a technology partner. Setu's FIU API (v2) is supported as it stands:
// AA_URL https://fiu-sandbox.setu.co for testing, https://fiu.setu.co when live. The client approves on the
// Account Aggregator's own screen with an OTP; the firm never sees bank logins, and only gets the accounts and dates
// the client approved. A balance fetched here is used by the minimum-balance watch before SIP debits.
import crypto from 'node:crypto';
import { col } from '../db.js';
import { num, isoDate, addDays, normMobile, now } from '../../shared/util.js';
import { analyseStatement } from './readers.js';

const env = (k) => process.env[k] || '';
export const aaReady = () => !!(env('AA_URL') && env('AA_CLIENT_ID') && env('AA_CLIENT_SECRET'));
export const aaSig = () => crypto.createHmac('sha256', env('HOOK_KEY') || env('JWT_SECRET') || 'x').update('aa-notify').digest('base64url').slice(0, 24);
export const aaHookUrl = () => `${(env('APP_URL') || 'http://localhost:3000').replace(/\/+$/, '')}/api/hooks/aa/${aaSig()}`;
const OPEN = ['PENDING', 'ACTIVE'];
const CLOSED = /REJECTED|REVOKED|EXPIRED|PAUSED|FAILED|DENIED/;

let token = null;
async function headers() {
  const h = { 'content-type': 'application/json', accept: 'application/json' };
  if (env('AA_PRODUCT_ID')) h['x-product-instance-id'] = env('AA_PRODUCT_ID');
  if (env('AA_TOKEN_URL')) {
    // partners that hand out a short-lived token for the client id and secret
    if (!token || token.until < Date.now() + 30000) {
      const r = await fetch(env('AA_TOKEN_URL'), { method: 'POST', headers: { 'content-type': 'application/json', client: 'bridge' }, body: JSON.stringify({ clientID: env('AA_CLIENT_ID'), secret: env('AA_CLIENT_SECRET'), grant_type: 'client_credentials' }), signal: AbortSignal.timeout(20000) });
      const j = await r.json().catch(() => ({})); const t = j.access_token || j.accessToken || j.token || j.data?.token || j.data?.access_token;
      if (!r.ok || !t) throw new Error(`The Account Aggregator partner refused the login (${r.status})`);
      token = { t, until: Date.now() + (num(j.expires_in || j.expiresIn || j.data?.expiresIn) || 1500) * 1000 };
    }
    h.authorization = `Bearer ${token.t}`;
  } else { h['x-client-id'] = env('AA_CLIENT_ID'); h['x-client-secret'] = env('AA_CLIENT_SECRET'); }
  return h;
}
async function call(method, p, body) {
  if (!aaReady()) throw new Error('Live bank balances need an Account Aggregator partner: set AA_URL, AA_CLIENT_ID, AA_CLIENT_SECRET and AA_PRODUCT_ID in .env');
  const url = `${env('AA_URL').replace(/\/+$/, '')}${p}`; const go = async () => fetch(url, { method, headers: await headers(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  let r = await go(); if (r.status === 401 && env('AA_TOKEN_URL')) { token = null; r = await go(); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`The Account Aggregator said: ${j.errorMsg || j.message || j.error?.message || j.error || r.status}`);
  return j;
}
const iso = (d) => new Date(d).toISOString();

// 1. Ask the client: a link to the Account Aggregator's approval screen, sent to the client and kept here.
export async function askConsent(client, by) {
  const mobile = normMobile(client.mobile); if (!mobile) throw new Error('The client needs a mobile number: the Account Aggregator identifies people by it');
  const open = await col('aa_consents').findOne({ clientId: client._id, status: { $in: OPEN } }, { sort: '-askedAt' });
  if (open?.status === 'ACTIVE') return { ...open, already: true };
  if (open?.status === 'PENDING' && open.url && Date.now() - Date.parse(open.askedAt) < 3 * 864e5) return open;
  const months = Math.min(Math.max(num(env('AA_CONSENT_MONTHS')) || 12, 1), 60); const periodic = env('AA_FETCH').toUpperCase() === 'PERIODIC';
  const from = iso(addDays(new Date(), -180)); const to = periodic ? iso(addDays(new Date(), months * 30)) : iso(new Date());
  const body = { consentDuration: { unit: 'MONTH', value: String(months) }, vua: env('AA_HANDLE') ? `${mobile}@${env('AA_HANDLE')}` : mobile, dataRange: { from, to }, context: [], redirectUrl: `${(env('APP_URL') || 'http://localhost:3000').replace(/\/+$/, '')}/portal?bank=linked` };
  const j = await call('POST', '/v2/consents', body);
  if (!j.id || !j.url) throw new Error('The Account Aggregator did not return an approval link');
  if (open) await col('aa_consents').update(open._id, { status: 'REPLACED' });
  return col('aa_consents').insert({ clientId: client._id, consentId: j.id, url: j.url, status: String(j.status || 'PENDING').toUpperCase(), from, to, periodic, months, askedAt: now(), askedBy: by, accounts: [] });
}

// 2. Where the client's approval stands. An approval starts the first fetch at once.
export async function checkConsent(c) {
  const j = await call('GET', `/v2/consents/${encodeURIComponent(c.consentId)}`); let st = String(j.status || c.status).toUpperCase(); if (st === 'APPROVED') st = 'ACTIVE';
  if (st !== c.status) await col('aa_consents').update(c._id, { status: st, ...(st === 'ACTIVE' ? { approvedAt: now() } : {}), ...(CLOSED.test(st) ? { closedAt: now() } : {}) });
  if (st === 'ACTIVE' && c.status !== 'ACTIVE') await startFetch({ ...c, status: st });
  return st;
}

// 3. A fetch: a data session for the approved accounts. The data comes when the banks are ready (minutes).
export async function startFetch(c) {
  const from = c.periodic ? iso(Math.max(Date.parse(c.from), Date.now() - 31 * 864e5)) : c.from; const to = c.periodic ? iso(Math.min(Date.parse(c.to), Date.now())) : c.to;
  const j = await call('POST', '/v2/sessions', { consentId: c.consentId, dataRange: { from, to }, format: 'json' });
  if (!j.id) throw new Error('The Account Aggregator did not start the fetch');
  await col('aa_consents').update(c._id, { lastAsked: now(), sessionId: j.id, sessionStatus: String(j.status || 'PENDING').toUpperCase() });
  return j.id;
}

// 4. Read a finished fetch: balances per account, and the transactions as a cash-flow picture.
export function readFi(j) {
  const accounts = []; const txns = [];
  for (const fip of j.fips || []) for (const a of fip.accounts || []) {
    const acc = a.data?.account || a.decryptedFI?.account; const st = String(a.status || a.FIstatus || '').toUpperCase(); if (!acc) { accounts.push({ fip: fip.fipID || fip.fipId || '', masked: a.maskedAccNumber || '', status: st || 'NO DATA', balance: null }); continue; }
    const s = acc.summary || acc.Summary || {}; const bal = Number(s.currentBalance ?? s.CurrentBalance); const kind = String(s.type || acc.type || '').toUpperCase();
    accounts.push({ fip: fip.fipID || fip.fipId || '', masked: a.maskedAccNumber || acc.maskedAccNumber || '', type: kind, status: st || 'DELIVERED', balance: Number.isFinite(bal) ? bal : null, at: s.balanceDateTime || now(), ifsc: s.ifscCode || '' });
    const list = acc.transactions?.transaction || acc.Transactions?.Transaction || [];
    for (const t of Array.isArray(list) ? list : [list]) { const amt = Math.abs(num(t.amount)); if (!amt) continue; const dt = String(t.valueDate || t.transactionTimestamp || '').slice(0, 10); if (!dt) continue; const debit = /DEBIT/i.test(t.type || '') ? amt : 0; txns.push({ date: dt, narration: String(t.narration || t.reference || t.mode || ''), debit, credit: debit ? 0 : amt, balance: t.currentBalance != null ? num(t.currentBalance) : null }); }
  }
  return { accounts, txns };
}
export async function checkFetch(c) {
  if (!c.sessionId) return 'NONE';
  const j = await call('GET', `/v2/sessions/${encodeURIComponent(c.sessionId)}`); const st = String(j.status || 'PENDING').toUpperCase();
  if (!/PARTIAL|COMPLETED/.test(st)) { await col('aa_consents').update(c._id, { sessionStatus: st, ...(CLOSED.test(st) ? { lastError: `The fetch ended: ${st}` } : {}) }); return st; }
  await applyFi(c, j, st); return st;
}
export async function applyFi(c, j, st = 'COMPLETED') {
  const { accounts, txns } = readFi(j); const live = accounts.filter((a) => a.balance != null && !/LOAN|CREDIT_CARD|OVERDRAFT/.test(a.type || ''));
  await col('aa_consents').update(c._id, { sessionStatus: st, sessionId: '', accounts, lastFetch: now(), lastError: live.length ? '' : 'No balance came back from the bank' });
  if (!live.length) return null;
  const client = await col('clients').get(c.clientId); if (!client) return null;
  const balance = Math.round(live.reduce((a, x) => a + x.balance, 0)); const prev = client.profile?.cashflow || {};
  const cashflow = { ...prev, balance, balanceOn: isoDate(new Date()), balanceVia: 'Account Aggregator', balanceAccounts: live.map((a) => `${a.fip} ${a.masked}`.trim()) }; if (!Array.isArray(cashflow.expenses)) cashflow.expenses = [];
  const a = txns.length >= 10 ? analyseStatement(txns) : null;
  if (a) { cashflow.income = Math.round(a.income || a.allIn || prev.income || 0); cashflow.expenses = a.expenses.slice(0, 10).map((e) => ({ cat: e.cat, amount: Math.round(e.amount) })); }
  await col('clients').update(client._id, { profile: { ...(client.profile || {}), cashflow, ...(a ? { statement: { from: a.from, to: a.to, rows: a.rows, months: a.months, recurring: a.recurring.map((x) => ({ category: x.category, amount: x.amount, months: x.months })), salaryDay: a.salaryDay, minBalance: a.minBalance, avgBalance: a.avgBalance, at: now(), by: 'Account Aggregator' } } : {}) } });
  return { balance, accounts: live.length, txns: txns.length };
}

// The client stops sharing: the approval is withdrawn at the Account Aggregator and the account details kept here are
// cleared. The balance already on the client's plan stays, marked as no longer live.
export async function stopConsent(c) {
  try { await call('POST', `/v2/consents/${encodeURIComponent(c.consentId)}/revoke`, {}); } catch (e) { if (!/404|not found|already/i.test(e.message)) throw e; }
  await col('aa_consents').update(c._id, { status: 'REVOKED', closedAt: now(), accounts: [], sessionId: '' });
  const client = await col('clients').get(c.clientId); const cf = client?.profile?.cashflow;
  if (cf?.balanceVia === 'Account Aggregator') await col('clients').update(client._id, { profile: { ...client.profile, cashflow: { ...cf, balanceVia: 'Account Aggregator (sharing stopped)', balanceAccounts: [] } } });
}

// The partner's notice that something changed. The notice itself is not trusted: we ask the partner again.
export async function onNotice(body = {}) {
  const ids = [body.consentId, body.consent_id, body.data?.consentId, body.dataSessionId, body.sessionId, body.data?.sessionId, body.id].filter((x) => typeof x === 'string' && x.length < 100);
  const c = (await col('aa_consents').findOne({ consentId: { $in: ids } })) || (await col('aa_consents').findOne({ sessionId: { $in: ids } })); if (!c) return null;
  if (c.status !== 'ACTIVE') return checkConsent(c);
  return c.sessionId ? checkFetch(c) : c.status;
}

// Every half hour: approvals still open, fetches waiting, and one fresh fetch a day for each linked client.
export async function aaSweep() {
  if (!aaReady()) return 'Not set up';
  let asked = 0; let fetched = 0; let errors = 0; const day = isoDate(new Date());
  for (const c of await col('aa_consents').find({ status: { $in: OPEN } })) {
    try {
      if (c.status === 'PENDING') { if (Date.now() - Date.parse(c.askedAt) > 30 * 864e5) { await col('aa_consents').update(c._id, { status: 'EXPIRED', closedAt: now() }); continue; } if ((await checkConsent(c)) === 'ACTIVE') asked++; continue; }
      if (c.sessionId) { const st = await checkFetch(c); if (/PARTIAL|COMPLETED/.test(st)) fetched++; else if (Date.now() - Date.parse(c.lastAsked || 0) > 864e5) await col('aa_consents').update(c._id, { sessionId: '', lastError: 'The banks did not answer within a day' }); continue; }
      if (String(c.lastAsked || '').slice(0, 10) !== day && (await checkConsent(c)) === 'ACTIVE') await startFetch(c);
    } catch (e) { errors++; await col('aa_consents').update(c._id, { lastError: String(e.message || e).slice(0, 200) }); }
  }
  return `${asked} approved, ${fetched} balances fetched${errors ? `, ${errors} could not be checked` : ''}`;
}

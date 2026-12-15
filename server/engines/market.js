// Live market prices and the dealing desk's orders.
//
// Two ways in, chosen by what is set in .env:
//  1. Motilal Oswal OpenAPI (the firm is a Motilal Oswal sub-broker, and the API is free to its users). Set MOSL_API_KEY,
//     MOSL_USER_ID, MOSL_PASSWORD, MOSL_2FA (date of birth dd/mm/yyyy or PAN) and MOSL_TOTP_SECRET (the 32-character key
//     from the API portal). The server signs in once a day (tokens end at 6 a.m.), reads index and stock prices, and
//     places dealer orders for a client code.
//  2. Any JSON price feed (MARKET_FEED_URL) that answers { indices: [...], quotes: [...], sectors: [...] }, each item with
//     name or symbol, last, change, changePct (open, high, low, prevClose optional): a data vendor or a small bridge.
// With neither, the screen says so plainly and shows only the market's hours, news and dates: no made-up prices.
import crypto from 'node:crypto';
import { col, getSetting } from '../db.js';
import { getRules } from './incentive.js';
import { marketState } from '../../shared/market.js';

const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const BASE = () => (process.env.MOSL_BASE_URL || 'https://openapi.motilaloswal.com').replace(/\/+$/, '');
export const moslReady = () => !!(process.env.MOSL_API_KEY && process.env.MOSL_USER_ID && process.env.MOSL_PASSWORD);
export const feedReady = () => !!process.env.MARKET_FEED_URL;
export const marketProvider = () => (moslReady() ? 'mosl' : feedReady() ? 'feed' : 'none');

export const DEFAULT_INDICES = [{ name: 'Nifty 50', exchange: 'NSE', code: '26000' }];
export const DEFAULT_WATCH = [];

// ---------- one-time codes (RFC 6238) from the authenticator key, so the daily sign-in needs nobody
function base32(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of String(s).replace(/[\s=-]/g, '').toUpperCase()) { const v = A.indexOf(c); if (v < 0) throw new Error('MOSL_TOTP_SECRET is not a valid authenticator key'); bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
export function totp(secret, at = Date.now(), step = 30, digits = 6) {
  const key = base32(secret); const ctr = Buffer.alloc(8); let c = Math.floor(at / 1000 / step); for (let i = 7; i >= 0; i--) { ctr[i] = c & 0xff; c = Math.floor(c / 256); }
  const h = crypto.createHmac('sha1', key).update(ctr).digest(); const o = h[h.length - 1] & 0xf; const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// ---------- Motilal Oswal OpenAPI
let session = { token: '', until: 0 };
const nextSix = () => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCHours(6, 0, 0, 0); let t = d.getTime() - 5.5 * 3600e3; if (t <= Date.now()) t += 86400e3; return t - 60e3; };
function headers(token) {
  return { 'content-type': 'application/json', Accept: 'application/json', 'User-Agent': 'MOSL/V.1.1.0', ...(token ? { Authorization: token } : {}), ApiKey: process.env.MOSL_API_KEY || '', ...(process.env.MOSL_API_SECRET ? { apisecretkey: process.env.MOSL_API_SECRET } : {}),
    ClientLocalIp: process.env.MOSL_LOCAL_IP || '127.0.0.1', ClientPublicIp: process.env.MOSL_PUBLIC_IP || '127.0.0.1', MacAddress: process.env.MOSL_MAC || '00:00:00:00:00:00', SourceId: 'WEB', vendorinfo: process.env.MOSL_VENDOR || process.env.MOSL_USER_ID || '',
    osname: 'Server', osversion: process.version, devicemodel: 'Server', manufacturer: 'DIC Wealth', productname: 'DIC Wealth', productversion: '5', browsername: 'Chrome', browserversion: '120.0' };
}
async function moslPost(path, body, retry = true) {
  const token = await moslToken();
  const r = await fetch(`${BASE()}${path}`, { method: 'POST', headers: headers(token), body: JSON.stringify(body || {}), signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if ((r.status === 401 || /auth|token|session/i.test(`${j.errorcode || ''} ${j.message || ''}`)) && String(j.status).toUpperCase() !== 'SUCCESS' && retry) { session = { token: '', until: 0 }; return moslPost(path, body, false); }
  if (!r.ok || String(j.status).toUpperCase() === 'FAILURE' || String(j.status).toUpperCase() === 'ERROR') throw new Error(`Motilal Oswal: ${j.message || `HTTP ${r.status}`}`);
  return j;
}
export async function moslToken() {
  if (session.token && Date.now() < session.until) return session.token;
  if (!moslReady()) throw new Error('Set MOSL_API_KEY, MOSL_USER_ID and MOSL_PASSWORD in .env to connect Motilal Oswal.');
  const password = crypto.createHash('sha256').update(`${process.env.MOSL_PASSWORD}${process.env.MOSL_API_KEY}`).digest('hex');
  const body = { userid: process.env.MOSL_USER_ID, password, ...(process.env.MOSL_2FA ? { '2FA': process.env.MOSL_2FA } : {}), ...(process.env.MOSL_TOTP_SECRET ? { totp: totp(process.env.MOSL_TOTP_SECRET) } : {}) };
  const r = await fetch(`${BASE()}/rest/login/v3/authdirectapi`, { method: 'POST', headers: headers(''), body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.AuthToken) throw new Error(`Motilal Oswal sign-in: ${j.message || `HTTP ${r.status}`}`);
  session = { token: j.AuthToken, until: nextSix() }; return session.token;
}
async function moslIndex(ix) {
  const j = await moslPost('/rest/report/v1/getindexltpdata', { exchangename: ix.exchange || 'NSE', scripcode: String(ix.code) });
  const d = Array.isArray(j.data) ? j.data[0] : j.data; if (!d) return null;
  const last = num(d.ltp); const prev = num(d.close); return { name: ix.name, last, open: num(d.open), high: num(d.high), low: num(d.low), prevClose: prev, change: last != null && prev ? last - prev : null, changePct: last != null && prev ? ((last - prev) / prev) * 100 : null };
}
async function moslQuote(q) {
  const j = await moslPost('/rest/report/v1/getltpdata', { exchange: q.exchange || 'NSE', scripcode: Number(q.code) });
  const d = Array.isArray(j.data) ? j.data[0] : j.data; if (!d) return null; const p = (v) => (num(v) == null ? null : num(v) / 100); // prices come in paise
  const last = p(d.ltp); const prev = p(d.close); return { symbol: q.symbol, name: q.name || q.symbol, code: q.code, exchange: q.exchange || 'NSE', last, open: p(d.open), high: p(d.high), low: p(d.low), prevClose: prev, volume: num(d.volume), change: last != null && prev ? last - prev : null, changePct: last != null && prev ? ((last - prev) / prev) * 100 : null };
}

// ---------- a plain JSON feed
const pick = (o, ...ks) => { for (const k of ks) if (o?.[k] != null && o[k] !== '') return o[k]; return null; };
const normal = (x) => { const last = num(pick(x, 'last', 'ltp', 'price', 'lastPrice', 'close', 'value')); const prev = num(pick(x, 'prevClose', 'previousClose', 'pc')); let change = num(pick(x, 'change', 'chg')); let pct = num(pick(x, 'changePct', 'pChange', 'percentChange', 'pct')); if (change == null && last != null && prev) change = last - prev; if (pct == null && change != null && last != null && last - change) pct = (change / (last - change)) * 100;
  return { name: String(pick(x, 'name', 'index', 'symbol') || ''), symbol: String(pick(x, 'symbol', 'name') || ''), last, change, changePct: pct, open: num(x.open), high: num(x.high), low: num(x.low), prevClose: prev, volume: num(x.volume), sector: x.sector || '', marketCap: num(pick(x, 'marketCap', 'mcap')) }; };

// ---------- the snapshot every screen uses, kept for 20 seconds
let snap = { at: 0, value: null };
export async function marketSnapshot({ force = false } = {}) {
  if (!force && snap.value && Date.now() - snap.at < 20000) return snap.value;
  const R = await getRules(); const state = marketState(new Date(), { preOpen: R.market?.preOpen, open: R.market?.open, close: R.market?.close, holidays: R.market?.holidays });
  const provider = marketProvider(); const out = { provider, at: new Date().toISOString(), state: { state: state.state, label: state.label, line: state.line }, indices: [], quotes: [], sectors: [], errors: [] };
  try {
    if (provider === 'mosl') {
      const ixs = (await getSetting('market.indices')) || DEFAULT_INDICES; const watch = (await getSetting('market.watch')) || DEFAULT_WATCH;
      const a = await Promise.allSettled(ixs.map(moslIndex)); a.forEach((r, i) => (r.status === 'fulfilled' ? r.value && out.indices.push(r.value) : out.errors.push(`${ixs[i].name}: ${r.reason?.message}`)));
      const b = await Promise.allSettled(watch.filter((w) => w.code).map(moslQuote)); b.forEach((r) => (r.status === 'fulfilled' ? r.value && out.quotes.push(r.value) : out.errors.push(r.reason?.message)));
    } else if (provider === 'feed') {
      const r = await fetch(process.env.MARKET_FEED_URL, { signal: AbortSignal.timeout(8000), headers: process.env.MARKET_FEED_KEY ? { authorization: `Bearer ${process.env.MARKET_FEED_KEY}` } : {} });
      if (!r.ok) throw new Error(`Price feed: HTTP ${r.status}`); const j = await r.json();
      out.indices = (j.indices || []).map(normal).filter((x) => x.name && x.last != null);
      out.quotes = (j.quotes || j.stocks || []).map(normal).filter((x) => x.symbol && x.last != null);
      out.sectors = (j.sectors || []).map((s) => ({ label: s.name || s.label, changePct: num(pick(s, 'changePct', 'pChange', 'change')), value: num(pick(s, 'weight', 'marketCap', 'value')) || 1 })).filter((s) => s.label && s.changePct != null);
    }
  } catch (e) { out.errors.push(e.message); }
  // the index feed already used by the market-fall trigger fills the gap when nothing else gives an index
  if (!out.indices.length && process.env.INDEX_FEED_URL) { try { const j = await (await fetch(process.env.INDEX_FEED_URL, { signal: AbortSignal.timeout(6000) })).json(); const x = normal({ name: j.name || R.market?.index || 'Nifty 50', ...j }); if (x.last != null || x.changePct != null) out.indices.push(x); } catch (e) { out.errors.push(`Index feed: ${e.message}`); } }
  const q = out.quotes.filter((x) => x.changePct != null).sort((a, b) => b.changePct - a.changePct);
  out.gainers = q.filter((x) => x.changePct > 0).slice(0, 5); out.losers = q.filter((x) => x.changePct < 0).reverse().slice(0, 5);
  if (!out.sectors.length && out.quotes.some((x) => x.sector)) { const g = {}; for (const x of out.quotes) if (x.sector && x.changePct != null) { const s = (g[x.sector] = g[x.sector] || { label: x.sector, n: 0, sum: 0, value: 0 }); s.n++; s.sum += x.changePct; s.value += x.marketCap || 1; } out.sectors = Object.values(g).map((s) => ({ label: s.label, changePct: s.sum / s.n, value: s.value })); }
  out.live = out.indices.length > 0 || out.quotes.length > 0;
  snap = { at: Date.now(), value: out }; return out;
}
export const clearMarketCache = () => { snap = { at: 0, value: null }; session = { token: '', until: 0 }; };

// ---------- the dealing desk
const SIDES = ['BUY', 'SELL']; const TYPES = ['MARKET', 'LIMIT']; const PRODUCTS = ['DELIVERY', 'NORMAL'];
export async function placeOrder({ user, client, clientCode, exchange = 'NSE', code, symbol, side, qty, type = 'MARKET', price = 0, product = 'DELIVERY', confirm }) {
  if (!SIDES.includes(side)) throw new Error('Choose buy or sell'); if (!TYPES.includes(type)) throw new Error('Choose market or limit'); if (!PRODUCTS.includes(product)) throw new Error('Choose delivery or normal');
  const q = Math.floor(Number(qty)); if (!(q > 0) || q > 1e6) throw new Error('Enter a quantity'); if (type === 'LIMIT' && !(Number(price) > 0)) throw new Error('Enter the limit price');
  if (!clientCode) throw new Error('This client has no Motilal Oswal client code on record'); if (!code) throw new Error('Choose a stock from the watch list');
  if (!confirm) throw new Error('Record how the client confirmed this order first');
  const row = { kind: 'equity', clientId: client?._id || '', clientName: client?.name || '', clientCode, exchange, scripCode: String(code), symbol: symbol || '', side, qty: q, orderType: type, price: type === 'LIMIT' ? Number(price) : 0, product, confirmedBy: confirm, placedBy: user.code || user.email, status: 'sending', at: new Date().toISOString() };
  const saved = await col('orders').insert(row);
  if (!moslReady()) { await col('orders').update(saved._id, { status: 'not sent', note: 'Motilal Oswal is not connected: set MOSL_* in .env' }); throw new Error('Motilal Oswal is not connected yet, so the order was saved but not sent. Set the MOSL_ keys in .env.'); }
  try {
    const j = await moslPost('/rest/trans/v1/placeorder', { clientcode: clientCode, exchange, symboltoken: Number(code), buyorsell: side, ordertype: type, producttype: product, orderduration: 'DAY', price: type === 'LIMIT' ? Number(price) : 0, triggerprice: 0, quantityinlot: q, disclosedquantity: 0, amoorder: 'N', algoid: '', goodtilldate: '', tag: String(saved._id).slice(-10) });
    await col('orders').update(saved._id, { status: 'sent', brokerOrderId: j.uniqueorderid || '', note: j.message || '' });
    return { ...row, _id: saved._id, status: 'sent', brokerOrderId: j.uniqueorderid || '' };
  } catch (e) { await col('orders').update(saved._id, { status: 'refused', note: e.message }); throw e; }
}
export async function orderBook(clientCode) { if (!moslReady()) return []; const j = await moslPost('/rest/book/v2/getorderbook', clientCode ? { clientcode: clientCode } : {}); return Array.isArray(j.data) ? j.data : []; }

/** The broker's list of NSE stocks, for adding to the watch list by name. Read once a day. */
let master = { at: 0, rows: [] };
export async function findScrip(text) {
  const t = String(text || '').trim().toUpperCase(); if (t.length < 2) return [];
  if (!master.rows.length || Date.now() - master.at > 86400e3) {
    if (!moslReady()) return [];
    const r = await fetch(`${BASE()}/getscripmastercsv?name=NSE`, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Scrip list: HTTP ${r.status}`);
    const lines = (await r.text()).split(/\r?\n/).filter(Boolean); const head = lines.shift().split(',').map((h) => h.trim().toLowerCase());
    const ic = head.findIndex((h) => /scripcode|token/.test(h)); const is = head.findIndex((h) => /symbol|shortname/.test(h)); const iname = head.findIndex((h) => /scripname|name|description/.test(h));
    master = { at: Date.now(), rows: lines.map((l) => l.split(',')).map((c) => ({ code: c[ic]?.trim(), symbol: (c[is] || '').trim().toUpperCase(), name: (c[iname] || c[is] || '').trim() })).filter((x) => x.code && x.symbol) };
  }
  return master.rows.filter((x) => x.symbol.startsWith(t) || x.name.toUpperCase().includes(t)).slice(0, 12);
}

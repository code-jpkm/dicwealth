// Sign-in, sessions and data scope.
import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { col } from './db.js';
import { ROLES } from '../shared/roles.js';

const secret = () => new TextEncoder().encode(process.env.JWT_SECRET || 'dev-secret-change-me');
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `s1$${salt}$${hash}`;
}
export function checkPassword(pw, stored) {
  if (!stored || !stored.startsWith('s1$')) return false;
  const [, salt, hash] = stored.split('$');
  const h = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(hash, 'hex'));
}
export const signToken = (payload, days = 7) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(`${days}d`).sign(secret());
export async function readToken(t) { try { return (await jwtVerify(t, secret())).payload; } catch { return null; } }
export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
export function setCookie(res, name, value, days = 7) {
  const secure = process.env.NODE_ENV === 'production' && String(process.env.APP_URL || '').startsWith('https') ? '; Secure' : '';
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? days * 86400 : 0}${secure}`);
}

// Ensure the single admin from env exists (and is the only admin).
export async function ensureAdmin() {
  const email = String(process.env.ADMIN_EMAIL || 'admin@dicwealth.com').toLowerCase();
  const users = col('users');
  const ex = await users.findOne({ email });
  if (!ex) await users.insert({ email, name: 'Admin', role: 'admin', active: true, passHash: hashPassword(process.env.ADMIN_PASSWORD || 'admin@123') });
  else if (ex.role !== 'admin' || ex.active === false) await users.update(ex._id, { role: 'admin', active: true });
  for (const u of await users.find({ role: 'admin' })) if (u.email !== email) await users.update(u._id, { role: 'head' });
}

export async function loadUser(req) {
  const c = parseCookies(req);
  const p = c.ws_token ? await readToken(c.ws_token) : null;
  if (!p?.uid) return null;
  const u = await col('users').get(p.uid);
  if (!u || u.active === false || (p.tv || 0) !== (u.tokenVersion || 0)) return null; // remote sign-out bumps tokenVersion
  let emp = null;
  if (u.employeeId) emp = await col('employees').get(u.employeeId);
  const user = { _id: u._id, email: u.email, loginId: u.email, name: emp?.name || u.name, role: u.role, code: emp?.code || (u.role === 'admin' ? 'admin' : ''), employeeId: u.employeeId || null, job: emp?.job || '', lang: u.lang || 'en', theme: u.theme || 'light', mustChange: !!u.mustChange };
  // a director: the team head's screens and rights, over the whole firm (set by the admin on the login, never by HR on the record)
  if (u.role === 'head' && u.firmWide) { user.scope = 'all'; user.firmWide = true; user.team = (await col('employees').find({}, { fields: { code: 1 } })).map((e) => e.code); }
  else if (u.role === 'head' && emp) { const kids = {}; for (const e of await col('employees').find({})) if (e.reportsTo) (kids[e.reportsTo] = kids[e.reportsTo] || []).push(e.code); const team = []; const seen = new Set(); const q = [emp.code]; while (q.length) { const c = q.shift(); if (seen.has(c)) continue; seen.add(c); team.push(c); for (const k of kids[c] || []) q.push(k); } user.team = team; } // the whole team under the head, every level
  if (u.role === 'associate' && emp) user.team = [emp.code, ...(await col('employees').find({ parentCode: emp.code })).map((e) => e.code)];
  return user;
}
// A login made with a temporary password can do one thing until its owner chooses a password: choose it (/auth/password).
export function auth(req, res, next) {
  loadUser(req).then((u) => { if (!u) return res.status(401).json({ error: 'Please sign in' }); if (u.mustChange) return res.status(403).json({ error: 'Choose your own password first', code: 'SET_PASSWORD' }); req.user = u; next(); }).catch(next);
}
export const need = (...roles) => (req, res, next) => (req.user && (req.user.role === 'admin' || roles.includes(req.user.role)) ? next() : res.status(403).json({ error: 'Not allowed for your role' }));

// Row filter for an entity given the user's scope. ent.scope = field holding the owner code (or list of fields).
export function scopeFilter(user, ent) {
  if (!ent?.scope) return {};
  const sc = user.scope || ROLES[user.role]?.scope || 'own';
  if (sc === 'all') return {};
  const codes = sc === 'team' || user.team ? (user.team || [user.code]) : [user.code];
  const fields = Array.isArray(ent.scope) ? ent.scope : [ent.scope];
  const ors = fields.map((f) => ({ [f]: { $in: codes } }));
  return ors.length === 1 ? ors[0] : { $or: ors };
}
export async function audit(user, action, entity, id, detail) {
  try { await col('audit').insert({ at: new Date().toISOString(), userId: user?._id || 'system', userName: user?.name || 'System', action, entity, refId: id || '', detail: detail || '' }); } catch { /* never block on audit */ }
}

// Client portal sessions
export async function loadClient(req) {
  const c = parseCookies(req);
  const p = c.ws_client ? await readToken(c.ws_client) : null;
  if (!p?.cid) return null;
  const client = await col('clients').get(p.cid); if (!client) return null;
  if (p.lid) { // signed in with a login ID and password: the login must still be on, and not renewed since
    const l = await col('client_logins').findOne({ loginId: p.lid });
    if (!l || l.active === false || l.clientId !== client._id || (Number(p.tv) || 0) !== (Number(l.tokenVersion) || 0)) return null;
    Object.defineProperty(client, '_login', { value: l, enumerable: false });
  }
  return client;
}
// Who is calling. The host's own proxies (private addresses) and Cloudflare, which Render puts in front of every service, are
// stepped over, so req.ip is the person's own address. Trusting "one proxy" took the host's proxy for the person: everybody
// looked like one caller and shared one sign-in limit. Cloudflare's list is at https://www.cloudflare.com/ips (the range of its
// Workers, 2a06:98c0::/29, is left out on purpose: anyone can send requests from there).
export const PROXIES = ['loopback', 'linklocal', 'uniquelocal', '100.64.0.0/10', '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2c0f:f248::/32'];
// Throttle by caller: too many tries from one address in a window get a polite refusal (kept in memory; one process).
// A refused try is not counted, so the wait ends by itself even while people keep trying.
const hits = new Map();
export function limited(key, max, ms) { const t = Date.now(); const a = (hits.get(key) || []).filter((x) => x > t - ms); const over = a.length >= max; if (!over) a.push(t); hits.set(key, a); if (hits.size > 20000) for (const [k, v] of hits) if (!v.some((x) => x > t - 36e5)) hits.delete(k); return over; }
// counted without adding: used where only failures count (a wrong password), and cleared on success
export const strikes = (key, ms) => (hits.get(key) || []).filter((x) => x > Date.now() - ms).length;
export const clearHits = (key) => hits.delete(key);
// Signing in with a password: only wrong passwords count, 8 for one login and 120 for one address in 15 minutes. An office has
// one address for everybody, so counting every sign-in there locked out the whole team, right passwords included.
const SIGN_IN = 15 * 60000;
export const signInBlock = (kind, ip, id) => (strikes(`${kind}:${ip}:${id}`, SIGN_IN) >= 8 ? 'login' : strikes(`${kind}-from:${ip}`, SIGN_IN) >= 120 ? 'address' : '');
export const signInWrong = (kind, ip, id) => { limited(`${kind}:${ip}:${id}`, 8, SIGN_IN); limited(`${kind}-from:${ip}`, 120, SIGN_IN); };
export const signInRight = (kind, ip, id) => clearHits(`${kind}:${ip}:${id}`);
export const TOO_MANY_HERE = 'Too many wrong passwords from this connection. Please wait 15 minutes, or use another network (for example mobile data).';
export const rate = (name, max, ms) => (req, res, next) => (limited(`${name}:${req.ip}`, max, ms) ? res.status(429).json({ error: 'Too many tries from this connection. Please wait a few minutes.' }) : next());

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
  const user = { _id: u._id, email: u.email, name: emp?.name || u.name, role: u.role, code: emp?.code || (u.role === 'admin' ? 'admin' : ''), employeeId: u.employeeId || null, job: emp?.job || '', lang: u.lang || 'en', theme: u.theme || 'light' };
  if (u.role === 'head' && emp) { const kids = {}; for (const e of await col('employees').find({})) if (e.reportsTo) (kids[e.reportsTo] = kids[e.reportsTo] || []).push(e.code); const team = []; const seen = new Set(); const q = [emp.code]; while (q.length) { const c = q.shift(); if (seen.has(c)) continue; seen.add(c); team.push(c); for (const k of kids[c] || []) q.push(k); } user.team = team; } // the whole team under the head, every level
  if (u.role === 'associate' && emp) user.team = [emp.code, ...(await col('employees').find({ parentCode: emp.code })).map((e) => e.code)];
  return user;
}
export function auth(req, res, next) {
  loadUser(req).then((u) => { if (!u) return res.status(401).json({ error: 'Please sign in' }); req.user = u; next(); }).catch(next);
}
export const need = (...roles) => (req, res, next) => (req.user && (req.user.role === 'admin' || roles.includes(req.user.role)) ? next() : res.status(403).json({ error: 'Not allowed for your role' }));

// Row filter for an entity given the user's scope. ent.scope = field holding the owner code (or list of fields).
export function scopeFilter(user, ent) {
  if (!ent?.scope) return {};
  const sc = ROLES[user.role]?.scope || 'own';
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
  return col('clients').get(p.cid);
}
// Throttle by caller: too many tries from one address in a window get a polite refusal (kept in memory; one process).
const hits = new Map();
export function limited(key, max, ms) { const t = Date.now(); const a = (hits.get(key) || []).filter((x) => x > t - ms); a.push(t); hits.set(key, a); if (hits.size > 20000) for (const [k, v] of hits) if (!v.some((x) => x > t - 36e5)) hits.delete(k); return a.length > max; }
// counted without adding: used where only failures count (a wrong password), and cleared on success
export const strikes = (key, ms) => (hits.get(key) || []).filter((x) => x > Date.now() - ms).length;
export const clearHits = (key) => hits.delete(key);
export const rate = (name, max, ms) => (req, res, next) => (limited(`${name}:${req.ip}`, max, ms) ? res.status(429).json({ error: 'Too many tries from this connection. Please wait a few minutes.' }) : next());

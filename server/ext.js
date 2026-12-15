// The browser helper: an extension each person connects once. It fills a vendor portal's sign-in from the vault
// without showing the password, brings the relayed OTP, and runs a portal's download steps (stopping wherever a
// person must act: a CAPTCHA, a consent, an unknown screen). Every use is logged against the person.
import crypto from 'node:crypto';
import express from 'express';
import { col } from './db.js';
import { auth } from './auth.js';
import { useLogin, requestOtp } from './engines/vault.js';
import { unseal } from './engines/vault.js';
import { takeFile, DATA_FILE } from './engines/intake.js';
import { now } from '../shared/util.js';

export const ext = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const sameSite = (a, b) => { let u, v; try { u = new URL(a); v = new URL(b); } catch { return false; } if (u.protocol !== v.protocol || u.port !== v.port) return false; const x = host(a); const y = host(b); return !!x && !!y && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`)); }; // same scheme, same port, same host or a sub-host of it

// connect: made from the platform while signed in; shown once; kept only as a fingerprint
ext.post('/token', auth, wrap(async (req, res) => { if (!req.user.code && req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' }); const token = crypto.randomBytes(32).toString('base64url'); await col('ext_tokens').insert({ hash: hash(token), userId: req.user._id, code: req.user.code || 'admin', name: req.user.name, at: now(), lastUsed: '', ua: String(req.body?.ua || '').slice(0, 120) }); res.json({ token, origin: `${req.protocol}://${req.get('host')}` }); }));
ext.post('/token/revoke', auth, wrap(async (req, res) => { const t = await col('ext_tokens').get(String(req.body?.id || '')); if (!t || (t.code !== (req.user.code || 'admin') && req.user.role !== 'admin')) return res.sendStatus(404); await col('ext_tokens').remove(t._id); res.json({ ok: true }); }));
// everything below is called by the extension with its token
ext.use(wrap(async (req, res, next) => {
  const tok = String(req.headers['x-ext-token'] || ''); if (tok.length < 30) return res.status(401).json({ error: 'Connect the browser helper again' });
  const t = await col('ext_tokens').findOne({ hash: hash(tok) }); if (!t) return res.status(401).json({ error: 'This browser helper was disconnected' });
  const u = await col('users').get(t.userId); if (!u || u.active === false) return res.status(401).json({ error: 'This login is switched off' }); const emp = u.employeeId ? await col('employees').get(u.employeeId) : null; if (emp && emp.status === 'Left') return res.status(401).json({ error: 'This login is switched off' });
  req.user = { ...u, code: emp?.code || (u.role === 'admin' ? 'admin' : ''), name: emp?.name || u.name, team: [emp?.code].filter(Boolean) }; req.tok = t; await col('ext_tokens').update(t._id, { lastUsed: now() }); next();
}));
const visible = async (user) => { const { allowedFor } = await import('./engines/vault.js'); const all = await col('vault').find({}, { sort: 'portal' }); const out = []; for (const v of all) if (await allowedFor(user, v)) out.push(v); return out; };
// which saved sign-ins belong to the page the person is on (names only)
ext.get('/entries', wrap(async (req, res) => { const page = String(req.query.page || ''); const list = (await visible(req.user)).filter((v) => !page || sameSite(v.url, page)); res.json({ who: req.user.name, entries: list.map((v) => ({ id: v._id, portal: v.portal, url: v.url, user: v.username ? `${String(v.username).slice(0, 2)}…` : '', otp: !!v.otpRelay, totp: !!v.totp, steps: (v.recipe || []).length })) }); }));
// the sign-in itself: only to the portal's own address, never shown on the screen
ext.post('/fill', wrap(async (req, res) => { const v = await col('vault').get(String(req.body?.id || '')); if (!v) return res.sendStatus(404); if (!sameSite(v.url, req.body?.page)) { await col('vault_log').insert({ portal: v.portal, userName: req.user.name, userCode: req.user.code, action: 'Denied', at: now(), note: `Asked from ${host(req.body?.page)}` }); return res.status(403).json({ error: `This sign-in is for ${host(v.url)} only` }); } const r = await useLogin(v._id, req.user); const code = v.totp && req.body?.totp ? (await useLogin(v._id, req.user, 'totp')).code : ''; res.json({ username: r.username, password: r.copy, totp: code }); }));
ext.post('/otp', wrap(async (req, res) => { const v = await col('vault').get(String(req.body?.id || '')); if (!v) return res.sendStatus(404); if (req.body?.ask) { await requestOtp(v.portal, req.user); return res.json({ asked: true }); } const o = await col('otps').findOne({ portal: v.portal, forUser: req.user.code, status: 'Relayed', receivedAt: { $gte: new Date(Date.now() - 10 * 60000).toISOString() } }, { sort: '-receivedAt' }); if (!o) return res.json({ code: '' }); await col('otps').update(o._id, { status: 'Used' }); res.json({ code: unseal(o.code) }); }));
// the portal's download steps, and the files the helper fetched in the person's own signed-in browser
ext.get('/recipe/:id', wrap(async (req, res) => { const v = await col('vault').get(req.params.id); if (!v || !(await visible(req.user)).some((x) => x._id === v._id)) return res.sendStatus(404); res.json({ portal: v.portal, url: v.url, steps: v.recipe || [] }); }));
ext.post('/file', wrap(async (req, res) => { const v = await col('vault').get(String(req.body?.id || '')); if (!v || !(await visible(req.user)).some((x) => x._id === v._id)) return res.sendStatus(404); const name = String(req.body?.name || 'download.csv').replace(/[\\/]/g, '_'); if (!DATA_FILE.test(name)) return res.status(400).json({ error: 'Only data files (xlsx, xls, csv, txt, dbf, zip) are taken' }); await col('vault_log').insert({ portal: v.portal, userName: req.user.name, userCode: req.user.code, action: 'File fetched', at: now(), note: name }); res.json(await takeFile(name, String(req.body?.data || ''), `Browser robot: ${v.portal}`)); }));
ext.use((err, req, res, next) => { res.status(/not authorised|not allowed/i.test(String(err?.message)) ? 403 : 400).json({ error: String(err?.message || err) }); }); // eslint-disable-line no-unused-vars

// Passkeys (WebAuthn): sign in with the device's fingerprint, face or screen lock instead of a password or a one-time code.
// The browser hands over the public key at registration; each sign-in is a signature over a fresh challenge, checked here.
import crypto from 'node:crypto';
import { col } from './db.js';
import { now } from '../shared/util.js';

const b64u = (b) => Buffer.from(b).toString('base64url');
const from = (s) => Buffer.from(String(s || ''), 'base64url');
const hostOf = (req) => String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
export const rpIdOf = (req) => (process.env.APP_URL && !/localhost|127\.0\.0\.1/.test(hostOf(req)) ? new URL(process.env.APP_URL).hostname : hostOf(req).split(':')[0]);
const originOk = (req, origin) => { const ok = new Set([`${req.protocol}://${hostOf(req)}`, `https://${hostOf(req)}`, `http://${hostOf(req)}`]); if (process.env.APP_URL) ok.add(new URL(process.env.APP_URL).origin); return ok.has(origin); };

export async function pkChallenge(req, purpose, owner = '') { const c = b64u(crypto.randomBytes(32)); await col('settings').insert({ key: `pk:${c}`, value: { purpose, owner, exp: Date.now() + 5 * 60000 } }); await col('settings').removeMany({ key: { $regex: '^pk:' }, 'value.exp': { $lt: Date.now() - 36e5 } }); return { challenge: c, rpId: rpIdOf(req) }; }
async function take(c, purpose) { const s = await col('settings').findOne({ key: `pk:${c}` }); if (!s) return null; await col('settings').remove(s._id); return s.value.exp > Date.now() && s.value.purpose === purpose ? s.value : null; }
function clientData(req, raw, type) { let cd; try { cd = JSON.parse(from(raw).toString('utf8')); } catch { throw new Error('The passkey response could not be read'); } if (cd.type !== type) throw new Error('Wrong kind of passkey response'); if (!originOk(req, cd.origin)) throw new Error('This passkey was used from another site'); return cd; }
const keyOf = (spki) => crypto.createPublicKey({ key: from(spki), format: 'der', type: 'spki' });

// owner: { kind: 'user' | 'client', id, name }
export async function pkRegister(req, owner, b) {
  const cd = clientData(req, b.clientDataJSON, 'webauthn.create'); const ch = await take(cd.challenge, 'create'); if (!ch || ch.owner !== owner.id) throw new Error('The passkey request expired. Try again.');
  if (![-7, -257].includes(b.alg)) throw new Error('This device offers a key type that is not supported'); try { keyOf(b.publicKey); } catch { throw new Error('The device did not hand over a usable key'); }
  if (!b.id || (await col('passkeys').findOne({ credId: b.id }))) throw new Error('This passkey is already registered');
  return col('passkeys').insert({ credId: b.id, publicKey: b.publicKey, alg: b.alg, kind: owner.kind, ownerId: owner.id, ownerName: owner.name, count: 0, ua: String(req.headers['user-agent'] || '').slice(0, 160), lastUsed: '' });
}
export async function pkVerify(req, b, kind) {
  const cd = clientData(req, b.clientDataJSON, 'webauthn.get'); const ch = await take(cd.challenge, 'get'); if (!ch) throw new Error('The sign-in request expired. Try again.');
  const pk = await col('passkeys').findOne({ credId: b.id, kind }); if (!pk) throw new Error('This passkey is not registered here');
  const ad = from(b.authenticatorData); if (ad.length < 37 || !ad.subarray(0, 32).equals(crypto.createHash('sha256').update(rpIdOf(req)).digest())) throw new Error('This passkey belongs to another site');
  if (!(ad[32] & 1) || !(ad[32] & 4)) throw new Error('The device did not confirm it is you'); const count = ad.readUInt32BE(33); if (count && count <= (pk.count || 0)) throw new Error('This passkey looks copied. Sign in another way and remove it.');
  const data = Buffer.concat([ad, crypto.createHash('sha256').update(from(b.clientDataJSON)).digest()]); const key = keyOf(pk.publicKey);
  if (!crypto.verify('sha256', data, pk.alg === -7 ? { key, dsaEncoding: 'der' } : key, from(b.signature))) throw new Error('The passkey signature is not valid');
  await col('passkeys').update(pk._id, { count, lastUsed: now() }); return pk;
}
export const pkList = async (kind, ownerId) => (await col('passkeys').find({ kind, ownerId })).map((p) => ({ _id: p._id, ua: p.ua, createdAt: p.createdAt, lastUsed: p.lastUsed }));

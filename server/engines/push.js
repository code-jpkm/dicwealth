// Notifications on phones and computers (web push). The keys that sign them are made once and kept encrypted.
import * as webpush from 'web-push';
import { col, getSetting, setSetting } from '../db.js';
import { seal, unseal } from './vault.js';
import { now } from '../../shared/util.js';

let keys = null;
export async function vapid() {
  if (keys) return keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  else { const s = await getSetting('vapid'); if (s?.publicKey && s?.privateKey) keys = { publicKey: s.publicKey, privateKey: unseal(s.privateKey) }; if (!keys?.privateKey) { const k = webpush.generateVAPIDKeys(); await setSetting('vapid', { publicKey: k.publicKey, privateKey: seal(k.privateKey), at: now() }); keys = k; } }
  const subject = process.env.APP_URL && /^https:/.test(process.env.APP_URL) ? process.env.APP_URL : `mailto:${process.env.ADMIN_EMAIL || 'admin@example.com'}`; webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey); return keys;
}
const okSub = (s) => s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth;
export async function subscribe(owner, sub, ua) { if (!okSub(sub)) throw new Error('Not a valid subscription'); const ex = await col('push_subs').findOne({ endpoint: sub.endpoint }); const d = { ...owner, endpoint: sub.endpoint, keys: sub.keys, ua: String(ua || '').slice(0, 120), at: now() }; if (ex) await col('push_subs').update(ex._id, d); else await col('push_subs').insert(d); return true; }
export async function unsubscribe(endpoint, owner) { const ex = await col('push_subs').findOne({ endpoint }); if (ex && (ex.code === owner.code || ex.clientId === owner.clientId)) await col('push_subs').remove(ex._id); }
// to: an employee code, 'admin', or { clientId }. Delivery is best effort: a phone that is off gets it later.
export async function pushTo(to, { title, body, url, tag }) {
  const q = typeof to === 'object' ? { clientId: to.clientId } : { code: String(to) }; const subs = await col('push_subs').find(q); if (!subs.length) return 0; await vapid(); let sent = 0;
  const payload = JSON.stringify({ title: String(title || '').slice(0, 120), body: String(body || '').slice(0, 300), url: url || '/', tag: tag || '' });
  for (const s of subs) { try { await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 24 * 3600, urgency: 'normal', timeout: 10000 }); sent++; } catch (e) { if ([404, 410].includes(e?.statusCode)) await col('push_subs').remove(s._id); } }
  return sent;
}

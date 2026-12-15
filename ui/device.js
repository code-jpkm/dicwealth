// The phone side of the app: install, notifications, keeping the screen awake while travelling, and a steadier
// location trail while the app is open.
import { api } from './kit.jsx';

export function registerSw() { if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return; window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); }, { once: true }); if (document.readyState === 'complete') navigator.serviceWorker.register('/sw.js').catch(() => {}); }
export function useManifest(href) { if (typeof document === 'undefined') return; const l = document.querySelector('link[rel="manifest"]'); if (l && l.getAttribute('href') !== href) l.setAttribute('href', href); }

// ---- install prompt (Android and desktop Chrome); iPhone users add it from the Share menu
let deferred = null; const waiters = new Set();
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; waiters.forEach((f) => f(true)); });
export const canInstall = () => !!deferred;
export const onInstallable = (f) => { waiters.add(f); return () => waiters.delete(f); };
export async function install() { if (!deferred) return false; deferred.prompt(); const r = await deferred.userChoice.catch(() => null); deferred = null; return r?.outcome === 'accepted'; }
export const installed = () => typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);

// ---- notifications on this device (web push)
const b64u = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); };
export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export async function pushState() { if (!pushSupported()) return 'unsupported'; if (Notification.permission === 'denied') return 'blocked'; const reg = await navigator.serviceWorker.getRegistration(); const sub = await reg?.pushManager.getSubscription(); return sub ? 'on' : 'off'; }
export async function pushOn(base = '') { if (!pushSupported()) throw new Error('This browser cannot show notifications. On an iPhone, add the app to the home screen first.'); const perm = await Notification.requestPermission(); if (perm !== 'granted') throw new Error('Notifications were not allowed'); const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; const { key } = await api(`${base}/push/key`); const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) })); await api(`${base}/push/subscribe`, { body: { subscription: sub.toJSON(), ua: navigator.userAgent.slice(0, 120) } }); return true; }
export async function pushOff(base = '') { const reg = await navigator.serviceWorker.getRegistration(); const sub = await reg?.pushManager.getSubscription(); if (sub) { await api(`${base}/push/unsubscribe`, { body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); } }

// ---- keep the screen on while travelling (the browser only records places while the app is on screen)
let lock = null; let wantLock = false;
const relock = async () => { if (wantLock && document.visibilityState === 'visible' && !lock) { try { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } catch { lock = null; } } };
export const wakeSupported = () => typeof navigator !== 'undefined' && 'wakeLock' in navigator;
export async function keepAwake(on) { wantLock = on; if (on) { document.addEventListener('visibilitychange', relock); await relock(); return !!lock; } document.removeEventListener('visibilitychange', relock); try { await lock?.release(); } catch { /* already released */ } lock = null; return false; }

// ---- a steadier trail: while the app is open, every move of 40 m or more is kept (at most one a minute)
export function watchTrail(push) {
  if (typeof navigator === 'undefined' || !navigator.geolocation?.watchPosition) return () => {}; let last = null;
  const id = navigator.geolocation.watchPosition((p) => { const pt = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0), at: new Date(p.timestamp || Date.now()).toISOString() }; if (last) { const R = 6371000; const toR = (d) => (d * Math.PI) / 180; const dLat = toR(pt.lat - last.lat); const dLng = toR(pt.lng - last.lng); const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(last.lat)) * Math.cos(toR(pt.lat)) * Math.sin(dLng / 2) ** 2; const m = 2 * R * Math.asin(Math.sqrt(h)); if (m < 40 || Date.parse(pt.at) - Date.parse(last.at) < 60000) return; } last = pt; push(pt); }, () => {}, { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 });
  return () => navigator.geolocation.clearWatch(id);
}

// ---- the firm's Android app (mobile/): these same pages inside a native shell, which records the route with the
// screen off and tells a GPS fix from a fake-location app. The shell is detected by the message channel it puts on
// the page (window.ReactNativeWebView); in a browser there is none and nothing here runs.
const shell = () => (typeof window !== 'undefined' ? window.ReactNativeWebView : null);
export const nativeApp = () => !!shell()?.postMessage;
export async function startNativeTrail({ everyMetres = 40, onState } = {}) {
  const sh = shell(); if (!sh?.postMessage) return null;
  window.__dicNative = (raw) => { try { const m = typeof raw === 'string' ? JSON.parse(raw) : raw; onState?.(m.state, m); } catch { /* not ours */ } };
  const { token } = await api('/act/field.trailkey', { body: {} }); // the day's key: the phone posts points with it, screen off
  sh.postMessage(JSON.stringify({ type: 'trail.start', token, everyMetres }));
  return () => { sh.postMessage(JSON.stringify({ type: 'trail.stop' })); };
}

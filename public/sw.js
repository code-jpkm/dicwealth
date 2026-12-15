// Service worker: lets the app install on a phone, open without a signal, and show notifications.
// Pages and data always come from the network; only the app's own files are kept for offline use.
const VERSION = 'dw-v1';
const SHELL = ['/offline.html', '/icons/icon-192.png', '/icons/client-192.png', '/icons/badge-72.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request; if (r.method !== 'GET') return; const u = new URL(r.url); if (u.origin !== self.location.origin || u.pathname.startsWith('/api/')) return;
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match('/offline.html'))); return; }
  if (u.pathname.startsWith('/_next/static/') || u.pathname.startsWith('/icons/') || u.pathname.startsWith('/fonts/')) {
    e.respondWith(caches.open(VERSION).then(async (c) => { const hit = await c.match(r); const net = fetch(r).then((res) => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => hit); return hit || net; }));
  }
});
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'DIC Wealth', body: e.data ? e.data.text() : '' }; }
  const client = String(d.url || '').startsWith('/portal');
  e.waitUntil(self.registration.showNotification(d.title || 'DIC Wealth', { body: d.body || '', tag: d.tag || undefined, data: { url: d.url || '/' }, icon: client ? '/icons/client-192.png' : '/icons/icon-192.png', badge: '/icons/badge-72.png', renotify: !!d.tag }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => { for (const w of list) { if (new URL(w.url).origin === self.location.origin && 'focus' in w) { w.navigate(url).catch(() => {}); return w.focus(); } } return self.clients.openWindow(url); }));
});

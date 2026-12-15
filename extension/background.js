// The helper's engine. It talks to the platform with the person's own helper code, fills sign-ins on the portal's
// own page, and runs a portal's download steps across page loads. A password never reaches the popup.
const get = (k) => chrome.storage.local.get(k).then((r) => r[k]);
async function platform(path, body) {
  const origin = await get('origin'); const token = await get('token'); if (!origin || !token) throw new Error('Connect the helper to the platform first');
  const res = await fetch(`${origin}/api/ext${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-ext-token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `The platform answered ${res.status}`); return j;
}
const tabOf = async (tabId) => (tabId ? chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]);
const inPage = (tabId, func, args = []) => chrome.scripting.executeScript({ target: { tabId }, func, args }).then((r) => r?.[0]?.result);

// ---- runs inside the portal's page
function pageFill(user, pass, userSel, passSel) {
  const vis = (e) => !!e && e.offsetParent !== null && !e.disabled && e.type !== 'hidden';
  const set = (el, v) => { const proto = Object.getPrototypeOf(el); const d = Object.getOwnPropertyDescriptor(proto, 'value'); d?.set ? d.set.call(el, v) : (el.value = v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const pw = passSel ? document.querySelector(passSel) : [...document.querySelectorAll('input[type=password]')].find(vis); if (!pw) return { ok: false, why: 'No password box on this page' };
  let us = userSel ? document.querySelector(userSel) : null; if (!us) { const all = [...document.querySelectorAll('input')].filter((e) => vis(e) && /^(text|email|tel|number|)$/.test(e.type || '')); const before = all.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING); us = before.reverse().find((e) => /user|login|email|id|name|client|code/i.test(`${e.name} ${e.id} ${e.placeholder} ${e.autocomplete}`)) || before[0] || null; }
  if (us && user) set(us, user); set(pw, pass); pw.setAttribute('type', 'password'); return { ok: true, user: !!us };
}
function pageStep(step, value) {
  const el = step.sel ? document.querySelector(step.sel) : null; const set = (e, v) => { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value'); d?.set ? d.set.call(e, v) : (e.value = v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
  if (step.do === 'exists') return { ok: !!el };
  if (!el && step.do !== 'fetch') return { ok: false, why: `Not on this page: ${step.sel}` };
  if (step.do === 'fill') { set(el, value); return { ok: true }; }
  if (step.do === 'click') { el.click(); return { ok: true }; }
  return { ok: false, why: `Unknown step ${step.do}` };
}
async function pageFetch(selOrUrl) { const el = /^https?:|^\//.test(selOrUrl) ? null : document.querySelector(selOrUrl); const href = el ? el.href || el.getAttribute('data-href') || el.getAttribute('href') : selOrUrl; if (!href) return { ok: false, why: 'No link to fetch' }; const res = await fetch(href, { credentials: 'include' }); if (!res.ok) return { ok: false, why: `The portal answered ${res.status}` }; const buf = new Uint8Array(await res.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000)); const cd = res.headers.get('content-disposition') || ''; return { ok: true, data: btoa(s), name: (cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || href.split('/').pop().split('?')[0] }; }

// ---- what the popup (and the tests) call
const api = {
  async connect({ origin, token }) { const o = String(origin || '').trim().replace(/\/+$/, ''); if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) throw new Error('Give the platform address, starting with https://'); await chrome.storage.local.set({ origin: o, token: String(token || '').trim() }); return platform('/entries'); },
  async entries({ tabId } = {}) { const t = await tabOf(tabId); return platform(`/entries?page=${encodeURIComponent(t?.url || '')}`); },
  async fill({ id, tabId, totp }) { const t = await tabOf(tabId); const c = await platform('/fill', { id, page: t.url, totp: !!totp }); const r = await inPage(t.id, pageFill, [c.username, c.password, null, null]); return { ok: !!r?.ok, why: r?.why || '', totp: c.totp ? 'ready' : '' }; },
  async otp({ id, tabId, sel, waitMs = 180000 }) { await platform('/otp', { id, ask: true }); const end = Date.now() + waitMs; while (Date.now() < end) { const r = await platform('/otp', { id }); if (r.code) { const t = await tabOf(tabId); if (sel) await inPage(t.id, pageStep, [{ do: 'fill', sel }, r.code]); return { ok: true }; } await new Promise((z) => setTimeout(z, 3000)); } throw new Error('No OTP arrived in time'); },
  // a portal's steps: go, fill (username, password, otp, totp or text:...), click, wait, human, fetch
  async run({ id, tabId }) {
    const rec = await platform(`/recipe/${id}`); if (!rec.steps.length) throw new Error('No download steps are saved for this portal'); const t = await tabOf(tabId); const tid = t.id; let creds = null; const out = []; const paused = (await chrome.storage.session.get('pause')).pause; const from = paused?.id === id ? paused.step + 1 : 0; await chrome.storage.session.remove('pause');
    const waitLoad = () => new Promise((ok) => { const f = (i, info) => { if (i === tid && info.status === 'complete') { chrome.tabs.onUpdated.removeListener(f); ok(); } }; chrome.tabs.onUpdated.addListener(f); setTimeout(() => { chrome.tabs.onUpdated.removeListener(f); ok(); }, 30000); });
    for (const [i, st] of rec.steps.entries()) { if (i < from) continue;
      if (st.go) { const w = waitLoad(); await chrome.tabs.update(tid, { url: new URL(st.go, rec.url).href }); await w; out.push(`went to ${st.go}`); continue; }
      if (st.wait) { const end = Date.now() + (st.timeout || 20000); let ok = false; while (Date.now() < end && !ok) { ok = !!(await inPage(tid, pageStep, [{ do: 'exists', sel: st.wait }]))?.ok; if (!ok) await new Promise((z) => setTimeout(z, 400)); } if (!ok) throw new Error(`Step ${i + 1}: ${st.wait} did not appear`); continue; }
      if (st.human) { await chrome.storage.session.set({ pause: { id, step: i, text: st.human } }); throw Object.assign(new Error(`Your turn: ${st.human}. Then press Continue.`), { pause: true }); }
      if (st.fill) { if (!creds && /^(username|password|totp)$/.test(st.value)) creds = await platform('/fill', { id, page: (await chrome.tabs.get(tid)).url, totp: st.value === 'totp' }); const v = st.value === 'username' ? creds.username : st.value === 'password' ? creds.password : st.value === 'totp' ? creds.totp : String(st.value || '').replace(/^text:/, ''); if (st.value === 'otp') { await api.otp({ id, tabId: tid, sel: st.fill }); continue; } const r = await inPage(tid, pageStep, [{ do: 'fill', sel: st.fill }, v]); if (!r?.ok) throw new Error(`Step ${i + 1}: ${r?.why}`); continue; }
      if (st.click) { const nav = st.navigates ? waitLoad() : null; const r = await inPage(tid, pageStep, [{ do: 'click', sel: st.click }]); if (!r?.ok) throw new Error(`Step ${i + 1}: ${r?.why}`); if (nav) await nav; continue; }
      if (st.fetch) { const r = await inPage(tid, pageFetch, [st.fetch]); if (!r?.ok) throw new Error(`Step ${i + 1}: ${r?.why}`); const name = st.name || r.name || 'download.csv'; const up = await platform('/file', { id, name, data: r.data }); out.push(`${name}: ${up.loaded} sheets loaded`); continue; }
    }
    creds = null; return { ok: true, done: out };
  },
};
self.helper = api; // the popup calls through messages; tests call it directly
chrome.runtime.onMessage.addListener((m, _s, reply) => { const fn = api[m?.fn]; if (!fn) return false; fn(m.args || {}).then((r) => reply({ ok: true, r }), (e) => reply({ ok: false, error: String(e.message || e), pause: !!e.pause })); return true; });

// Attacks the running server the way an outsider or a curious insider would, on a COPY of the data:
// every route without a session, forged and tampered sessions, other people's records, injection, uploads that try
// to run script, headers, throttling and the client app's family boundary.   npm run test:security
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import C from 'node:crypto';

const URI = String(process.env.MONGODB_URI || ''); const MM = URI.startsWith('memory://');
if (URI && !MM) { console.log('This test changes data, so it runs on the local file store or the memory stand-in only.'); process.exit(0); }
const SRC = MM ? path.resolve(URI.slice(9)) : path.resolve(process.env.DATA_DIR || '.data'); const TMP = path.resolve('.data-test-sec'); const PORT = 3997; const B = `http://localhost:${PORT}`;
if (!fs.existsSync(path.join(SRC, MM ? 'memory-mongo.json' : 'clients.json'))) { console.log('Run `npm run seed` first.'); process.exit(1); }
fs.rmSync(TMP, { recursive: true, force: true }); fs.cpSync(SRC, TMP, { recursive: true });
const store = MM ? { MONGODB_URI: `memory://${TMP}` } : { DATA_DIR: TMP, MONGODB_URI: '' };
const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, ...store, API_ONLY: '1', PORT: String(PORT), SCHEDULER: 'off', HOOK_KEY: 'sec-test-hook-key-0123456789', NODE_ENV: 'production', APP_URL: 'https://wealth.example.in' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const stop = (code) => { srv.kill(); setTimeout(() => { fs.rmSync(TMP, { recursive: true, force: true }); process.exit(code); }, 300); };
for (let i = 0; i < 240 && !log.includes('running on'); i++) await new Promise((r) => setTimeout(r, 250));
if (!log.includes('running on')) { console.log('Server did not start:\n', log); stop(1); }

let pass = 0, fail = 0; const ok = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + String(detail).slice(0, 300) : ''}`); };
const jar = {}; const fwd = (who) => ({ 'x-forwarded-for': `10.9.${Object.keys(jar).indexOf(who) + 2}.7` });
async function call(method, url, body, who, extra = {}) { const res = await fetch(B + url, { method, redirect: 'manual', headers: { ...(body !== undefined && !(body instanceof Buffer) ? { 'content-type': 'application/json' } : {}), ...(who && jar[who] ? { cookie: jar[who] } : {}), ...fwd(who), ...extra }, body: body === undefined ? undefined : body instanceof Buffer ? body : JSON.stringify(body) }); const sc = res.headers.getSetCookie?.() || []; for (const c of sc) { const [kv] = c.split(';'); if (who && kv.split('=')[1]) jar[who] = kv; } const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, data, headers: res.headers, raw: sc }; }

try {
  // ---- sign in as the admin and make an advisor and a second advisor
  let r = await call('POST', '/api/auth/login', { email: 'admin@dicwealth.com', password: 'admin@123' }, 'admin'); ok('Admin signs in', r.status === 200);
  await call('POST', '/api/act/set.rules', { section: 'staff', panel: 'portal', __note: 'test' }, 'admin'); // the wider surface is the one to attack; test-panel.mjs covers the dashboard
  const cookieFlags = r.raw.join(' '); ok('The session cookie cannot be read by page script, is not sent cross-site, and travels only over https', /HttpOnly/i.test(cookieFlags) && /SameSite=Lax/i.test(cookieFlags) && /Secure/i.test(cookieFlags), cookieFlags.replace(/ws_token=[^;]+/, 'ws_token=…'));
  const emps = (await call('GET', '/api/e/employees?limit=200', undefined, 'admin')).data.rows.filter((e) => e.status === 'Active' && e.type === 'Employee'); const clientsA = (await call('GET', '/api/e/clients?limit=50&sort=-aumTotal', undefined, 'admin')).data.rows;
  const advA = emps.find((e) => clientsA.some((c) => c.advisorId === e.code)); const advB = emps.find((e) => e.code !== advA.code && clientsA.some((c) => c.advisorId === e.code));
  for (const [who, e] of [['advA', advA], ['advB', advB]]) { await call('POST', '/api/act/hr.login', { _id: e._id, email: `${who}@example.com`, password: 'Str0ng-pass!', role: 'advisor' }, 'admin'); r = await call('POST', '/api/auth/login', { email: `${who}@example.com`, password: 'Str0ng-pass!' }, who); if (r.status === 403 && /device/i.test(JSON.stringify(r.data))) { const dev = (await call('GET', '/api/e/devices?limit=50&sort=-firstSeen', undefined, 'admin')).data.rows.find((d) => d.userName === e.name && d.status === 'Waiting'); if (dev) await call('PATCH', `/api/e/devices/${dev._id}`, { status: 'Registered' }, 'admin'); r = await call('POST', '/api/auth/login', { email: `${who}@example.com`, password: 'Str0ng-pass!' }, who); } }
  for (const who of ['advA', 'advB']) await call('POST', '/api/auth/password', { password: 'Str0ng-pass-2!' }, who); // a new login chooses its own password first
  ok('Two advisors sign in', !!jar.advA && !!jar.advB);
  const cA = clientsA.find((c) => c.advisorId === advA.code); const cB = clientsA.find((c) => c.advisorId === advB.code);

  // ---- every route, without a session
  const open = new Set(['/api/auth/me', '/api/auth/login', '/api/auth/logout', '/api/auth/passkey/challenge', '/api/auth/passkey/login', '/api/push/key', '/api/public', '/api/portal/otp', '/api/portal/verify', '/api/portal/passkey/challenge', '/api/portal/passkey/login', '/api/portal/push/key', '/api/lead', '/api/join', '/api/portal/logout', '/api/portal/join', '/api/hooks/lead']);
  const routes = []; for (const [file, prefix, name] of [['server/api.js', '/api', 'api'], ['server/portal.js', '/api/portal', 'portal']]) { const src = fs.readFileSync(file, 'utf8'); for (const m of src.matchAll(new RegExp(`\\b${name}\\.(get|post|patch|put|delete)\\('([^']+)'`, 'g'))) routes.push([m[1].toUpperCase(), `${prefix}${m[2]}`]); }

  const loose = []; let tried = 0;
  for (const [m, p] of routes) { if ((/^\/api\/hooks\//.test(p) && p !== '/api/hooks/lead') || /^\/api\/public/.test(p) || /^\/api\/s\//.test(p) || /share/.test(p) || [...open].some((o) => p === o || p.startsWith(`${o}/`))) continue; const url = p.replace(/:[a-zA-Z]+/g, 'x1'); const res = await call(m, url, m === 'GET' ? undefined : {}, null); tried++; if (![401, 403, 404].includes(res.status)) loose.push(`${m} ${p} -> ${res.status}`); }
  ok(`Every private route refuses a caller without a session (${tried} tried)`, tried > 40 && !loose.length, loose.slice(0, 6).join('; ') || `${routes.length} routes found`);
  const hooks = routes.filter(([, p]) => /^\/api\/hooks\//.test(p) && !/call-status|whatsapp|unsubscribe|\/lead$/.test(p)); const looseH = []; for (const [m, p] of hooks) { const res = await call(m, p.replace(/:[a-zA-Z]+/g, 'x1'), {}, null); if (res.status !== 403) looseH.push(`${p} -> ${res.status}`); }
  ok(`Every inbound hook refuses a caller without the hook key (${hooks.length})`, hooks.length >= 4 && !looseH.length, looseH.join('; '));

  // ---- forged and tampered sessions
  const [, tok] = jar.advA.split('='); const parts = decodeURIComponent(tok).split('.'); const body = JSON.parse(Buffer.from(parts[1], 'base64url')); const admins = (await call('GET', '/api/e/users?limit=5', undefined, 'admin')).data.rows || [];
  const forge = (hdr, pl, sig) => `ws_token=${encodeURIComponent([Buffer.from(JSON.stringify(hdr)).toString('base64url'), Buffer.from(JSON.stringify(pl)).toString('base64url'), sig].join('.'))}`;
  const asAdmin = { ...body, uid: admins.find((u) => u.role === 'admin')?._id || body.uid };
  for (const [label, ck] of [['a session with its user swapped for the admin', forge({ alg: 'HS256', typ: 'JWT' }, asAdmin, parts[2])], ['an unsigned session ("alg": "none")', forge({ alg: 'none', typ: 'JWT' }, asAdmin, '')], ['a session signed with a guessed key', `ws_token=${encodeURIComponent([parts[0], Buffer.from(JSON.stringify(asAdmin)).toString('base64url'), C.createHmac('sha256', 'secret').update(`${parts[0]}.${Buffer.from(JSON.stringify(asAdmin)).toString('base64url')}`).digest('base64url')].join('.'))}`]]) { const res = await fetch(`${B}/api/e/audit`, { headers: { cookie: ck } }); ok(`Refused: ${label}`, [401, 403].includes(res.status), res.status); }

  // ---- other people's records
  r = await call('GET', `/api/e/clients/${cB._id}`, undefined, 'advA'); ok('An advisor cannot open another advisor\'s client', [403, 404].includes(r.status), r.status);
  r = await call('PATCH', `/api/e/clients/${cB._id}`, { notes: 'x' }, 'advA'); ok('…nor change it', [403, 404].includes(r.status), r.status);
  r = await call('GET', `/api/client/${cB._id}`, undefined, 'advA'); ok('…nor open it in the client screen', [403, 404].includes(r.status), r.status);
  r = await call('GET', '/api/e/clients?limit=500', undefined, 'advA'); ok('An advisor\'s client list holds only their own book', r.status === 200 && r.data.rows.length > 0 && r.data.rows.every((c) => c.advisorId === advA.code || (c.owners || []).includes(advA.code)), `${r.data?.rows?.length} rows`);
  r = await call('GET', `/api/e/clients/${cA._id}`, undefined, 'advA'); ok('An advisor sees PAN and mobile masked on their own client', r.status === 200 && (!r.data.pan || /\*|x|X|•/.test(r.data.pan)) && (!r.data.mobile || /\*|x|X|•/.test(r.data.mobile)), `${String(r.data.pan).slice(0, 4)}… ${String(r.data.mobile).slice(0, 3)}…`);
  for (const ent of ['audit', 'vault', 'payroll_runs', 'reveals', 'sec_scans', 'users', 'passkeys', 'push_subs']) { r = await call('GET', `/api/e/${ent}`, undefined, 'advA'); ok(`An advisor cannot list ${ent}`, [403, 404].includes(r.status), r.status); }
  r = await call('GET', `/api/e/employees/${advB._id}`, undefined, 'advA'); ok('An advisor does not see a colleague\'s salary or bank details', r.status !== 200 || (r.data.salary == null && r.data.bank == null), JSON.stringify({ s: r.data?.salary, b: r.data?.bank }));
  r = await call('POST', '/api/e/users', { email: 'x@y.z', role: 'admin', passHash: 'x' }, 'advA'); ok('An advisor cannot make a login', [403, 404].includes(r.status), r.status);
  r = await call('PATCH', `/api/e/employees/${advA._id}`, { access: 'head', salary: 999999 }, 'advA'); ok('An advisor cannot raise their own role or salary', [403, 404].includes(r.status), r.status);
  r = await call('POST', '/api/act/sec.scan', {}, 'advA'); ok('An advisor cannot run admin actions', [403, 404].includes(r.status), r.status);

  // ---- injection
  r = await call('POST', '/api/auth/login', { email: { $ne: '' }, password: { $ne: '' } }, 'inj'); ok('Login with query operators instead of text is refused', [400, 401, 429].includes(r.status), r.status);
  r = await call('GET', `/api/e/clients?q=${encodeURIComponent('.*')}&limit=500`, undefined, 'advA'); ok('A search pattern cannot widen an advisor\'s list beyond their book', r.status === 200 && r.data.rows.every((c) => c.advisorId === advA.code || (c.owners || []).includes(advA.code)));
  r = await call('GET', `/api/e/clients?advisorId[$ne]=zz&limit=500`, undefined, 'advA'); ok('An operator in a filter cannot widen the list either', r.status >= 400 || r.data.rows.every((c) => c.advisorId === advA.code || (c.owners || []).includes(advA.code)), r.status);
  r = await call('GET', '/api/e/clients?sort=__proto__&limit=2', undefined, 'admin'); ok('An odd sort key does not break the server', r.status < 500, r.status);
  r = await call('POST', '/api/act/__proto__', {}, 'admin'); ok('An action named after a built-in is refused, not run', [400, 403, 404].includes(r.status), r.status);
  r = await call('GET', '/api/e/constructor', undefined, 'admin'); ok('A record type named after a built-in is refused', [400, 403, 404].includes(r.status), r.status);

  // ---- uploads that try to run script on this site
  for (const [label, name, mime, data] of [['a web page', 'x.html', 'text/html', '<script>alert(document.cookie)</script>'], ['an SVG with script', 'x.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], ['a web page dressed as a picture', 'x.png', 'image/png', '<html><script>alert(1)</script></html>']]) {
    const up = await call('POST', '/api/files', { name, mime, data: Buffer.from(data).toString('base64') }, 'advA'); const res = await fetch(`${B}/api/files/${up.data.id}`, { headers: { cookie: jar.advA } });
    ok(`An uploaded file that is ${label} is handed over as a download, never shown`, res.status === 200 && /attachment/.test(res.headers.get('content-disposition') || '') && res.headers.get('content-type') === 'application/octet-stream' && /sandbox/.test(res.headers.get('content-security-policy') || ''), `${res.headers.get('content-type')} ${res.headers.get('content-disposition')}`); }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f4a3c40000000049454e44ae426082', 'hex'); const up = await call('POST', '/api/files', { name: 'dot.png', mime: 'image/png', data: png.toString('base64') }, 'advA'); const pr = await fetch(`${B}/api/files/${up.data.id}`, { headers: { cookie: jar.advA } });
  ok('A real picture is shown in the browser', pr.headers.get('content-type') === 'image/png' && /inline/.test(pr.headers.get('content-disposition') || ''));
  { const pcm = Buffer.alloc(8000); const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40); const wavB = Buffer.concat([h, pcm]);
    const upA = await call('POST', '/api/files', { name: 'note.wav', mime: 'audio/wav', data: wavB.toString('base64') }, 'advA'); const rr = await fetch(`${B}/api/files/${upA.data.id}`, { headers: { cookie: jar.advA, range: 'bytes=0-99' } }); const tail = await fetch(`${B}/api/files/${upA.data.id}`, { headers: { cookie: jar.advA, range: 'bytes=99999-' } });
    ok('A recording answers part requests (phones need them to play and skip), and refuses a range past its end', rr.status === 206 && rr.headers.get('content-range') === `bytes 0-99/${wavB.length}` && (await rr.arrayBuffer()).byteLength === 100 && tail.status === 416, `${rr.status} ${rr.headers.get('content-range')} / ${tail.status}`); }
  r = await call('POST', '/api/files', { name: 'big.bin', mime: 'application/octet-stream', data: Buffer.alloc(26 * 1024 * 1024).toString('base64') }, 'advA'); ok('A file over the size limit is refused', r.status >= 400 && r.status < 500, r.status);
  r = await call('GET', '/api/files/..%2f..%2fetc%2fpasswd', undefined, 'advA'); ok('A path trick in a file address finds nothing', r.status === 404, r.status);
  r = await call('POST', '/api/files', { name: 'n.txt', mime: 'text/plain', data: 'aGk=', clientId: cB._id }, 'advA'); ok('An advisor cannot attach a file to another advisor\'s client', [403, 404].includes(r.status), r.status);

  // ---- headers, throttling
  const hd = (await fetch(`${B}/api/auth/me`)).headers; ok('Security headers: no framing, no type guessing, https only, no server banner', /deny|sameorigin/i.test(hd.get('x-frame-options') || '') && hd.get('x-content-type-options') === 'nosniff' && /max-age=\d+/.test(hd.get('strict-transport-security') || '') && !hd.get('x-powered-by'));
  let codes = []; for (let i = 0; i < 10; i++) codes.push((await call('POST', '/api/auth/login', { email: 'advA@example.com', password: `wrong-${i}` }, 'brute')).status); ok('Guessing a password is slowed down after a few tries', codes.includes(429), codes.join(','));
  { // behind the host's proxies, as on Render (person, Cloudflare, Render): right passwords always get in, and a forged address in front does not help
    const from = async (list, password) => (await call('POST', '/api/auth/login', { email: 'advA@example.com', password }, undefined, { 'x-forwarded-for': `${list}, 172.70.80.9, 10.204.1.15` })).status; let no = 0;
    for (let i = 0; i < 90; i++) if ((await from(i < 45 ? '117.99.5.5' : `49.36.${i}.7`, 'Str0ng-pass-2!')) !== 200) no++; ok('Ninety sign-ins in a row, half from one office and half from elsewhere, all get in', no === 0, no ? `${no} refused` : '');
    codes = []; for (let i = 0; i < 10; i++) codes.push(await from(`1.2.3.${i}, 185.220.1.9`, `wrong-${i}`)); ok('A made-up address in front of the real one does not get round the limit', codes.includes(429), codes.join(',')); }
  let realMobile = ''; try { realMobile = JSON.parse(fs.readFileSync(path.join(SRC, 'clients.json'), 'utf8')).find((c) => c._id === cA._id)?.mobile || ''; } catch { realMobile = ''; }
  if (realMobile) { codes = []; for (let i = 0; i < 7; i++) codes.push((await call('POST', '/api/portal/otp', { id: realMobile }, 'otpb')).status); ok('Asking for one-time codes for one client again and again is slowed down', codes.includes(429), codes.join(',')); }

  // ---- the client app: a family sees only its own
  r = await call('GET', '/api/portal/home', undefined, 'nobody'); ok('The client app needs its own sign-in', r.status === 401);
  r = await call('GET', '/api/portal/home', undefined, 'advA'); ok('A staff session does not open the client app', r.status === 401);
  const doc = (await call('GET', `/api/e/documents?limit=200`, undefined, 'admin')).data.rows.find((d) => d.visibleToClient && d.fileId && d.clientId !== cA._id);
  if (doc) { r = await call('GET', `/api/portal/file/${doc.fileId}`, undefined, 'nobody'); ok('A client document cannot be fetched without the client\'s sign-in', [401, 404].includes(r.status), r.status); }

  // ---- the Android app's route key: names one person for one day, can only post points, refuses any tampering
  r = await call('POST', '/api/act/field.trailkey', {}, 'advA'); const key = String(r.data?.token || '');
  ok('An employee gets the day\'s route key in the app; the admin login gets none', r.status === 200 && key.split('.').length === 3 && (await call('POST', '/api/act/field.trailkey', {}, 'admin')).status === 400);
  const post = (k, points) => fetch(`${B}/api/trail`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.40.7', ...(k ? { 'x-trail-token': k } : {}) }, body: JSON.stringify({ points }) }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
  const pt = (lat, lng, extra = {}) => ({ lat, lng, acc: 8, at: new Date().toISOString(), ...extra });
  const [kc, ke, ks] = key.split('.'); const forged = [['', 'no key'], ['garbage', 'garbage'], [`${kc}.${Number(ke) + 864e5}.${ks}`, 'longer life'], [`${kc}.${ke}.${ks.slice(0, -2)}${ks.endsWith('AA') ? 'BB' : 'AA'}`, 're-signed'], [`${encodeURIComponent(advB.code)}.${ke}.${ks}`, 'another person']];
  const refused = []; for (const [k, why] of forged) { const x = await post(k, [pt(23.52, 87.31)]); if (x.status !== 401) refused.push(`${why} -> ${x.status}`); }
  ok('Route points with no key, or a key given a longer life, re-signed or moved to another person, are refused', !refused.length, refused.join('; '));
  let tr = await post(key, [pt(23.52, 87.31)]); ok('Before check-in the phone is told to stop recording', tr.status === 200 && tr.data.stored === 0 && tr.data.stop === true, JSON.stringify(tr.data));
  await call('POST', '/api/act/hr.checkin', { lat: 23.5204, lng: 87.3119, acc: 10 }, 'advA'); const pol = (await call('GET', '/api/e/policies?limit=100', undefined, 'admin')).data.rows?.find((x) => x.title === 'Location tracking policy'); if (pol) await call('POST', '/api/act/hr.policy.sign', { id: pol._id }, 'advA');
  tr = await post(key, [pt(23.5210, 87.3125), pt(23.5260, 87.3190, { mocked: true }), pt(23.5300, 87.3220, { mocked: true }), { lat: 'x', lng: 5 }, pt(95, 10)]);
  if (tr.data.why === 'Holiday') console.log('SKIP  today is a holiday in the firm calendar: route points are not stored, so the on-duty checks are skipped');
  else {
    ok('On duty, the phone\'s points are stored and impossible ones dropped', tr.status === 200 && tr.data.stored === 3 && !tr.data.stop, JSON.stringify(tr.data));
    const fakes = ((await call('GET', '/api/e/access_alerts?limit=100&sort=-at', undefined, 'admin')).data.rows || []).filter((a) => a.kind === 'Fake location' && a.userName === advA.name);
    ok('Points from a fake-location app raise one alert for the head that day, not one per point', fakes.length === 1, `${fakes.length} alerts`);
    await call('POST', '/api/act/hr.checkout', {}, 'advA'); tr = await post(key, [pt(23.5310, 87.3230)]); ok('After check-out the phone is told to stop', tr.data.stored === 0 && tr.data.stop === true, JSON.stringify(tr.data));
  }

  // ---- the Account Aggregator notice address takes only its own signature
  ok('The bank-link notice address refuses a wrong signature', (await call('POST', '/api/hooks/aa/not-the-signature', { consentId: 'x' })).status === 403);

  // ---- the built-in security check agrees
  r = await call('POST', '/api/act/sec.scan', {}, 'admin'); const scan = (await call('GET', '/api/e/sec_scans?limit=1&sort=-at', undefined, 'admin')).data.rows?.[0]; const perm = scan?.findings?.find((f) => /must never/.test(f.check));
  ok('The built-in security check finds no permission rule loosened', r.status === 200 && perm?.result === 'Pass', perm?.detail);
} catch (e) { console.log('FAIL  the attack test itself broke:', e.stack); fail++; }
console.log(`\n${pass} passed, ${fail} failed`);
stop(fail ? 1 : 0);

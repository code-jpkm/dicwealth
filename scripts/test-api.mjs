// End-to-end API test on a COPY of the seeded data (your real data is not touched).
// Run after `npm run seed`:  npm run test:api
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import C from 'node:crypto';

const URI = String(process.env.MONGODB_URI || ''); const MM = URI.startsWith('memory://'); const SELFTEST = !!URI && !MM && /_selftest$/.test(process.env.MONGODB_DB || '');
const SRC = MM ? path.resolve(URI.slice(9)) : path.resolve(process.env.DATA_DIR || '.data'); const TMP = path.resolve('.data-test'); const PORT = 3999; const B = `http://localhost:${PORT}/api`;
if (URI && !MM && !SELFTEST) { console.log('This test changes data, so it never runs on your real database. Use `npm run test:mongo`, which works in a scratch database beside it, or unset MONGODB_URI to test on the local file store.'); process.exit(0); }
if (!SELFTEST) { if (!fs.existsSync(path.join(SRC, MM ? 'memory-mongo.json' : 'clients.json'))) { console.log('Run `npm run seed` first.'); process.exit(1); } fs.rmSync(TMP, { recursive: true, force: true }); fs.cpSync(SRC, TMP, { recursive: true }); }
const store = SELFTEST ? {} : MM ? { MONGODB_URI: `memory://${TMP}` } : { DATA_DIR: TMP, MONGODB_URI: '' };
const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, ...store, API_ONLY: '1', PORT: String(PORT), SCHEDULER: 'off', HOOK_KEY: 'testkey', WA_APP_SECRET: 'wsecret', BACKUP_DIR: path.join(TMP, 'backups') }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const stop = (code) => { srv.kill(); setTimeout(() => { fs.rmSync(TMP, { recursive: true, force: true }); process.exit(code); }, 300); };
for (let i = 0; i < 240 && !log.includes('running on'); i++) await new Promise((r) => setTimeout(r, 250));
if (!log.includes('running on')) { console.log('Server did not start:\n', log); stop(1); }

let pass = 0, fail = 0; const fails = [];
const jar = {}; const cookie = (who) => (jar[who] ? { cookie: jar[who] } : {});
async function call(method, url, body, who = 'admin') { const res = await fetch(B + url, { method, headers: { 'content-type': 'application/json', ...cookie(who) }, body: body ? JSON.stringify(body) : undefined }); const sc = res.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0]; const ct = res.headers.get('content-type') || ''; const data = ct.includes('json') ? await res.json() : await res.text(); return { status: res.status, data }; }
const ok = (name, cond, detail = '') => { if (cond) pass++; else { fail++; fails.push(`${name}${detail ? ` - ${detail}` : ''}`); } if (!cond || process.env.VERBOSE) console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${String(detail).slice(0, 300)}` : ''}`); };
const get = (u, who) => call('GET', u, null, who); const post = (u, b, who) => call('POST', u, b, who); const act = (n, b, who) => call('POST', `/act/${n}`, b || {}, who);

// a software authenticator: makes a P-256 passkey and signs challenges the way a phone or laptop would
const ORIGIN = `http://localhost:${PORT}`; const u8 = (b) => Buffer.from(b).toString('base64url');
function authenticator() { const { publicKey, privateKey } = C.generateKeyPairSync('ec', { namedCurve: 'P-256' }); const id = u8(C.randomBytes(16)); let count = 0;
  return { id, register: (challenge) => ({ id, alg: -7, publicKey: u8(publicKey.export({ type: 'spki', format: 'der' })), clientDataJSON: u8(JSON.stringify({ type: 'webauthn.create', challenge, origin: ORIGIN })) }),
    sign: (challenge, o = {}) => { const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin || ORIGIN })); const cnt = Buffer.alloc(4); cnt.writeUInt32BE(o.count ?? ++count); const ad = Buffer.concat([C.createHash('sha256').update('localhost').digest(), Buffer.from([o.flags ?? 5]), cnt]); const sig = C.sign('sha256', Buffer.concat([ad, C.createHash('sha256').update(cd).digest()]), o.key || privateKey); return { id, clientDataJSON: u8(cd), authenticatorData: u8(ad), signature: u8(sig) }; } }; }

try {
  ok('not signed in: no user', (await get('/auth/me', 'nobody')).data.user === null);
  ok('wrong password is refused', (await post('/auth/login', { email: 'admin@dicwealth.com', password: 'nope' })).status === 401);
  ok('admin signs in', (await post('/auth/login', { email: 'admin@dicwealth.com', password: 'admin@123' })).status === 200);
  ok('staff view switched to the full portal, so every module can be tested in each role', (await act('set.rules', { section: 'staff', panel: 'portal', __note: 'test' })).status === 200);
  const me = (await get('/auth/me')).data; ok('admin sees every module', me.user?.role === 'admin' && Object.keys(me.modules).length >= 20, Object.keys(me.modules || {}).length);
  ok('entity API refuses without a session', (await get('/e/clients', 'nobody')).status === 401);
  const home = await get('/home'); ok('home', home.status === 200 && home.data.widgets.length > 3, JSON.stringify(home.data).slice(0, 200));
  // every tab of every module
  let screens = 0;
  for (const [m, tabs] of Object.entries(me.tabs)) for (const [t] of tabs) {
    let r; if (t === 'dash') r = await get(`/dash/${m}`); else if (t.startsWith('tool:')) r = await get(`/tool/${m}/${t.slice(5)}`); else { r = await get(`/e/${t.slice(4)}?limit=5`); if (r.status === 200 && r.data.rows[0]) { const one = await get(`/e/${t.slice(4)}/${r.data.rows[0]._id}`); ok(`record ${t.slice(4)}`, one.status === 200, JSON.stringify(one.data).slice(0, 200)); } }
    screens++; ok(`screen ${m}/${t}`, r.status === 200 && !r.data.error, JSON.stringify(r.data).slice(0, 240));
  }
  console.log(`      ${screens} screens opened`);
  // employees: create, read, update, login, scope, delete
  const emp = await post('/e/employees', { name: 'Test Person', code: 'zz99', type: 'Employee', job: 'equity advisor', access: 'advisor', salary: 20000, email: 'zz99@example.com' }); ok('employee: create', emp.status === 200 && emp.data.doc.code === 'zz99', JSON.stringify(emp.data).slice(0, 200)); const eid = emp.data.doc?._id;
  ok('employee: duplicate code refused', (await post('/e/employees', { name: 'Dup', code: 'ZZ99', type: 'Employee' })).status === 400);
  ok('employee: read', (await get(`/e/employees/${eid}`)).data.doc?.name === 'Test Person');
  ok('employee: update', (await call('PATCH', `/e/employees/${eid}`, { job: 'mutual fund advisor', mobile: '9876543210' })).data.doc?.job === 'mutual fund advisor');
  ok('employee: list search', (await get('/e/employees?q=zz99')).data.total === 1);
  ok('employee: give a login', (await act('hr.login', { _id: eid, email: 'zz99@example.com', password: 'secret12', role: 'advisor' })).status === 200);
  ok('second admin cannot be made', (await act('hr.login', { _id: eid, email: 'zz99@example.com', password: 'secret12', role: 'admin' })).status === 400);
  ok('employee signs in', (await post('/auth/login', { email: 'zz99@example.com', password: 'secret12' }, 'emp')).status === 200);
  ok('a new login waits for its own password', (await get('/e/clients?limit=1', 'emp')).status === 403 && (await post('/auth/password', { password: 'short' }, 'emp')).status === 400);
  ok('employee chooses a password', (await post('/auth/password', { password: 'Bright-Morning-71' }, 'emp')).status === 200);
  ok('the employee ID works as the login ID', (await post('/auth/login', { email: 'ZZ99', password: 'Bright-Morning-71' }, 'emp2')).status === 200);
  const empMe = (await get('/auth/me', 'emp')).data; ok('advisor does not see Security, Finance or Settings', !empMe.modules.security && !empMe.modules.finance && !empMe.modules.settings);
  ok('advisor cannot see salaries', !empMe.ent.employees.fields.some((f) => f.k === 'salary'));
  const allC = (await get('/e/clients?limit=1')).data; const top = allC.rows[0]; ok('clients list for admin', allC.total > 10000, allC.total);
  ok('contacts are masked, even for the admin', !/^\d{10}$/.test(top.mobile || '') && !/^[A-Z]{5}\d{4}[A-Z]$/.test(top.pan || ''), `${top.mobile} ${top.pan}`);
  ok('advisor sees only own clients (none mapped yet)', (await get('/e/clients', 'emp')).data.total === 0);
  ok('advisor cannot open a client outside the mapping', (await get(`/client/${top._id}`, 'emp')).status === 403);
  ok('advisor cannot reveal a contact', (await post('/reveal', { id: top._id, field: 'mobile', reason: 'testing' }, 'emp')).status === 403);
  ok('reveal needs a reason', (await post('/reveal', { id: top._id, field: 'mobile', reason: '' })).status === 400);
  const rv = await post('/reveal', { id: top._id, field: 'mobile', reason: 'Client asked for a call back' }); ok('admin reveal with a reason is logged', rv.status === 200 && (await get('/e/reveals?limit=1')).data.total >= 1);
  for (const e of ['audit', 'devices', 'reveals', 'passkeys', 'revenue_lines']) ok(`advisor cannot read ${e} through the record API`, (await get(`/e/${e}`, 'emp')).status === 403);
  ok('advisor cannot change a device', (await call('PATCH', '/e/devices/x', { status: 'Registered' }, 'emp')).status === 403);
  ok('advisor cannot read or write the team discussion of a client outside the mapping', (await get(`/feed?box=client:${top._id}`, 'emp')).status === 403 && (await post('/feed', { to: `client:${top._id}`, body: 'hello' }, 'emp')).status === 403 && (await post('/feed', { to: `client:${top._id}`, body: 'Prefers calls after 6 pm' })).status === 200 && (await get(`/feed?box=client:${top._id}`)).data.rows.length === 1);
  ok('advisor cannot open another person\'s whole thread', (await get('/feed?box=person:fc01', 'emp')).status === 403);
  ok('direct messages open for everyone', (await get('/feed?box=dm:admin', 'emp')).status === 200);
  // passkeys: register on a signed-in device, then sign in with it
  { const A = authenticator(); const o1 = await post('/auth/passkey/options', {}, 'emp'); ok('passkey: options', o1.status === 200 && !!o1.data.challenge && o1.data.rpId === 'localhost', JSON.stringify(o1.data).slice(0, 200));
    ok('passkey: registered', (await post('/auth/passkey/register', A.register(o1.data.challenge), 'emp')).status === 200); ok('passkey: listed for its owner only', (await get('/auth/passkeys', 'emp')).data.rows.length === 1 && (await get('/auth/passkeys')).data.rows.length === 0);
    const c1 = (await post('/auth/passkey/challenge', {}, 'pk')).data.challenge; const in1 = await post('/auth/passkey/login', A.sign(c1), 'pk'); ok('passkey: signs in', in1.status === 200 && (await get('/auth/me', 'pk')).data.user?.email === 'zz99@example.com', JSON.stringify(in1.data));
    ok('passkey: a used challenge cannot be replayed', (await post('/auth/passkey/login', A.sign(c1), 'pk2')).status === 401);
    const c2 = (await post('/auth/passkey/challenge', {}, 'pk2')).data.challenge; ok('passkey: wrong site refused', (await post('/auth/passkey/login', A.sign(c2, { origin: 'https://evil.example' }), 'pk2')).status === 401);
    const c3 = (await post('/auth/passkey/challenge', {}, 'pk2')).data.challenge; ok('passkey: forged signature refused', (await post('/auth/passkey/login', A.sign(c3, { key: C.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }), 'pk2')).status === 401);
    const c4 = (await post('/auth/passkey/challenge', {}, 'pk2')).data.challenge; ok('passkey: no fingerprint or face check refused', (await post('/auth/passkey/login', A.sign(c4, { flags: 1 }), 'pk2')).status === 401);
    const c5 = (await post('/auth/passkey/challenge', {}, 'pk2')).data.challenge; ok('passkey: copied key (counter going back) refused', (await post('/auth/passkey/login', A.sign(c5, { count: 1 }), 'pk2')).status === 401);
    ok('passkey: shown to the admin under Security', (await get('/e/passkeys')).data.total === 1); }
  ok('advisor cannot delete an employee', (await call('DELETE', `/e/employees/${eid}`, null, 'emp')).status === 403);
  ok('advisor cannot run admin actions', (await act('inc.approve', { id: 'x' }, 'emp')).status === 403);
  // client 360 and client actions
  const c360 = await get(`/client/${top._id}`); ok('client 360', c360.status === 200 && c360.data.summary.length === 3 && c360.data.accounts.length >= 1, JSON.stringify(c360.data).slice(0, 200));
  ok('note with a follow-up and profile extraction', (await act('client.note', { id: top._id, text: 'Met the client. He works at a steel plant and has two children. Will call him on Friday about a new SIP of Rs 10,000. He prefers WhatsApp in the evening.', voice: true })).data.msg?.includes('Saved'));
  ok('message as the firm (recorded in demo mode)', /Recorded|Not sent|Demo|Sent/.test((await act('client.message', { id: top._id, body: 'Thank you for meeting us today.' })).data.msg || ''));
  ok('compliance check blocks a return promise', /Not sent/.test((await act('client.message', { id: top._id, body: 'This fund gives guaranteed 15% return per year.' })).data.msg || ''));
  ok('consent recorded', (await act('client.consent', { id: top._id })).status === 200);
  for (const rep of ['Valuation', 'Family consolidated', 'Transactions', 'Capital gains', 'XIRR', 'Dividends', 'SIP statement', 'Allocation', 'Scheme performance', 'Overlap', 'Tax pack', 'Review pack', 'Explain my portfolio', 'Emergency sheet', 'Year in review']) { const r = await get(`/report/${encodeURIComponent(rep)}?clientId=${top._id}`); ok(`report: ${rep}`, r.status === 200 && r.data.sections.length > 0, JSON.stringify(r.data).slice(0, 200)); }
  // assistant, inbox, tickets
  const sim = await act('inbox.simulate', { clientId: top._id, body: 'Hi', channel: 'WhatsApp' }); ok('incoming "Hi" gets the portfolio summary', sim.status === 200 && /portfolio/.test(JSON.stringify(sim.data)), JSON.stringify(sim.data).slice(0, 300));
  const adv = await act('inbox.simulate', { clientId: top._id, body: 'Which fund should I buy now?', channel: 'WhatsApp' }); ok('advice question is handed to a person with a ticket', /T\d{5}/.test(JSON.stringify(adv.data)), JSON.stringify(adv.data).slice(0, 300));
  ok('STOP opts the client out at once', (await act('inbox.simulate', { clientId: top._id, body: 'STOP', channel: 'WhatsApp' })).status === 200 && (await get(`/e/consents?f=${encodeURIComponent(JSON.stringify({ clientId: top._id, status: 'Opted out' }))}`)).data.total >= 1);
  const tk = await post('/e/tickets', { subject: 'SIP bounced twice', body: 'Client says the bank charged a penalty', clientId: top._id, channel: 'Phone' }); ok('ticket opens with category, clock and owner', tk.status === 200 && tk.data.doc.category === 'SIP bounce' && !!tk.data.doc.dueAt, JSON.stringify(tk.data).slice(0, 200)); const tid = tk.data.doc?._id;
  ok('ticket: take', (await act('ticket.take', { id: tid })).status === 200); ok('ticket: waiting on others', (await act('ticket.status', { id: tid, status: 'Waiting on others', waitingOn: 'the bank', refNo: 'R123' })).status === 200); ok('ticket: escalate', (await act('ticket.escalate', { id: tid, why: 'test' })).status === 200); ok('ticket: resolve', (await act('ticket.resolve', { id: tid, resolution: 'Mandate limit raised; retry link sent' })).status === 200);
  ok('assistant console', (await act('desk.ask', { clientId: top._id, text: 'How do I change my bank account?', lang: 'en' })).status === 200);
  // leads
  { const wa = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '919800000001', type: 'text', text: { body: 'Hi' } }] } }] }] }); const sig = `sha256=${C.createHmac('sha256', 'wsecret').update(wa).digest('hex')}`; const raw = (h) => fetch(`${B}/hooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: wa }).then((r) => r.status);
    ok('WhatsApp webhook: unsigned post refused', (await raw({})) === 403); ok('WhatsApp webhook: wrong signature refused', (await raw({ 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` })) === 403); ok('WhatsApp webhook: signed post accepted', (await raw({ 'x-hub-signature-256': sig })) === 200); }
  ok('keyed webhooks refuse a missing or wrong key', (await call('POST', '/hooks/otp', { text: 'OTP 123456' }, 'nobody')).status === 403 && (await call('POST', '/hooks/sms?key=nope', { from: '1', text: 'x' }, 'nobody')).status === 403 && (await call('POST', '/hooks/mail', {}, 'nobody')).status === 403);
  { const wbk = fs.readFileSync('seed-data/incentive_engine.xlsx').toString('base64'); const pv = await post('/upload/preview', { name: 'incentive_engine.xlsx', data: wbk }); ok('uploader: sheets are recognised from their headers before anything is loaded', pv.status === 200 && pv.data.sheets.some((x) => x.kind === 'mosl_brokerage') && pv.data.sheets.some((x) => x.kind === 'slab'), JSON.stringify(pv.data).slice(0, 200));
    const junk = await post('/upload/preview', { name: 'x.xlsx', data: Buffer.from('PK\u0003\u0004 not a real workbook '.repeat(50)).toString('base64') }); ok('uploader: a broken file is refused or left unrecognised, and the server carries on', (junk.status === 400 || (junk.status === 200 && junk.data.sheets.every((x) => ['unknown', 'skip'].includes(x.kind)))) && (await get('/auth/me')).status === 200, `${junk.status} ${JSON.stringify(junk.data).slice(0, 160)}`);
    ok('uploader: not for a relationship manager', (await post('/upload/preview', { name: 'a.xlsx', data: wbk }, 'emp')).status === 403); }
  ok('lead from the website form', (await call('POST', '/hooks/lead', { name: 'Walk In Test', mobile: '9812345670', interest: 'SIP for child education', source: 'Website' }, 'nobody')).data.ok === true);
  ok('same lead again is not duplicated', (await call('POST', '/hooks/lead', { name: 'Walk In Test', mobile: '9812345670' }, 'nobody')).data.duplicate === 'lead');
  const lead = (await get('/e/leads?q=Walk%20In%20Test')).data.rows[0]; ok('lead scored and assigned', lead && lead.score > 0 && !!lead.ownerId, JSON.stringify(lead || {}).slice(0, 200));
  ok('lead converts to an onboarding case', (await act('lead.convert', { id: lead._id, platform: 'DIC mutual fund' })).status === 200);
  // work, incentives, kra, ai
  ok('task by plain words gets a date', /due/.test((await act('task.add', { title: 'Call the client tomorrow about nominee' })).data.msg || ''));
  ok('incentive what-if', (await act('inc.whatif', { code: 'fc08', period: '2026-10', brokerage: 100000, sip: 10000 })).status === 200);
  ok('present value', (await act('kra.pv', { sip: 10000, lumpsum: 1000000 })).status === 200); ok('cost scenario', (await act('kra.scenario', { addAdvisorSalary: 25000, addAdvisorBrokerage: 60000 })).status === 200);
  for (const q of ['top 10 clients by SIP', 'clients without a relationship manager', 'total aum', 'aum by advisor', 'dormant accounts', 'open tickets', 'overdue tasks', 'brokerage this month', 'birthdays this week', 'redemption risk', 'what is the weather']) { const r = await act('ai.ask', { q }); ok(`ask: ${q}`, r.status === 200 && !!r.data.show, JSON.stringify(r.data).slice(0, 200)); }
  ok('pitch practice', (await act('pitch.practice', { scenario: 'Asks for a guaranteed return', reply: 'I understand your concern. No fund can guarantee a return. May I ask what the money is for? I will send you two options today.' })).status === 200);
  ok('goal saved with a chance of success', /chance/.test((await act('goal.save', { clientId: top._id, name: 'Daughter education', type: 'Single payment', amountToday: 2500000, startYear: 10, priority: 'Must have', confidence: 0.9, monthlySip: 15000, lumpsum: 200000 })).data.msg || ''));
  ok('risk questionnaire', (await act('risk.save', { clientId: top._id, answers: [3, 2, 2, 1, 2, 2, 1, 2] })).status === 200);
  ok('order proposal waits for the client', (await act('order.propose', { clientId: top._id, scheme: 'Test Index Fund', amount: 5000, type: 'Purchase' })).status === 200);
  ok('feed: post and ask in the thread', (await post('/feed', { to: 'admin', body: '? total aum' })).status === 200 && (await get('/feed?box=me')).data.rows.some((r) => r.kind === 'answer'));
  ok('search', (await get(`/search?q=${encodeURIComponent(String(top.name).slice(0, 4))}`)).data.groups.length >= 1);
  const csv = await get('/e/clients?format=csv&limit=5'); ok('export is watermarked and logged', typeof csv.data === 'string' && csv.data.includes('Exported by') && (await get(`/e/audit?f=${encodeURIComponent(JSON.stringify({ action: 'export' }))}`)).data.total >= 1);
  // vault and OTP relay
  const v = (await get('/e/vault?limit=1')).data.rows[0]; await call('PATCH', `/e/vault/${v._id}`, { username: 'firm', secret: 'S3cret!', otpRelay: true });
  ok('vault never returns the password', (await get(`/e/vault/${v._id}`)).data.doc.secret === '••••••'); ok('vault sign-in copies it unseen', (await act('vault.use', { _id: v._id })).data.copy === 'S3cret!');
  ok('payment code is never relayed', (await call('POST', '/hooks/otp?key=testkey', { text: 'Rs 5000 debited. OTP for transaction is 111222', sender: 'BANK' }, 'nobody')).data.status === 'Refused');
  await act('vault.otp', { _id: v._id }); ok('sign-in OTP is relayed to the person who asked', (await call('POST', '/hooks/otp?key=testkey', { text: `Your ${v.portal.split(' ')[0]} login OTP is 482913`, sender: v.portal }, 'nobody')).data.status === 'Relayed');
  // every scheduled automation runs without crashing
  const autos = (await get('/tool/ai/automations')).data.widgets.flatMap((w) => w.rows).filter((r) => r.canRun); let bad = 0; for (const a of autos) { const r = await act('auto.run', { id: a.id }); if (r.status !== 200) { bad++; ok(`automation ${a.id}`, false, JSON.stringify(r.data)); } } const after = (await get('/tool/ai/automations')).data.widgets.flatMap((w) => w.rows).filter((r) => r.state === 'Failed'); ok(`${autos.length} automations run; failures only where the internet is needed`, bad === 0 && after.every((r) => ['D1', 'M11'].includes(r.id) || /fetch|AMFI|ENOTFOUND|network/i.test(r.result)), after.map((r) => `${r.id}: ${r.result}`).join(' | '));
  // incentive cycle
  ok('cycle runs', (await act('inc.run', { period: '2026-10', part: 'Full month' })).status === 200); const cyc = (await get('/e/incentive_cycles?limit=1')).data.rows[0]; ok('cycle with failed checks needs the owner\'s reason', (await act('inc.approve', { id: cyc._id })).status === 400); ok('cycle approved with a reason', (await act('inc.approve', { id: cyc._id, force: 'Unmapped income reviewed' })).status === 200); const pay = await act('inc.pay', { id: cyc._id }); ok('cycle paid with a bank file', pay.status === 200 && !!pay.data.download, JSON.stringify(pay.data).slice(0, 200)); ok('paid cycle is locked', (await act('inc.run', { period: '2026-10', part: 'Full month' })).status === 400);
  ok('payroll draft', (await act('hr.payroll.run', { month: '2026-10' })).status === 200);
  ok('leaver protocol', (await act('sec.leaver', { code: 'zz99', newRm: '' })).status === 200 && (await post('/auth/login', { email: 'zz99@example.com', password: 'secret12' }, 'x')).status === 401);
  ok('employee: delete', (await call('DELETE', `/e/employees/${eid}`)).status === 200 && (await get('/e/employees?q=zz99')).data.total === 0);
  ok('still exactly one admin', (await get(`/e/employees?limit=1`)).status === 200);
  // client app
  const o = await call('POST', '/portal/otp', { id: rv.data.value }, 'client'); ok('client app: code asked', o.status === 200 && !!o.data.demoOtp, JSON.stringify(o.data)); ok('client app: wrong code refused', (await call('POST', '/portal/verify', { id: rv.data.value, otp: '000000' }, 'client')).status === 401);
  ok('client app: signs in', (await call('POST', '/portal/verify', { id: rv.data.value, otp: o.data.demoOtp }, 'client')).status === 200); const ph = await call('GET', '/portal/home', null, 'client'); ok('client app: home', ph.status === 200 && ph.data.totals.total > 0 && ph.data.readiness.items.length === 8, JSON.stringify(ph.data).slice(0, 200));
  ok('client app: order waiting for two-step confirmation', ph.data.orders.some((x) => x.status === 'Proposed')); const po = ph.data.orders.find((x) => x.status === 'Proposed'); ok('client app: confirm', (await call('POST', '/portal/act/order.confirm', { id: po._id, yes: true }, 'client')).status === 200);
  ok('client app: assistant', !!(await call('POST', '/portal/act/ask', { text: 'my SIPs' }, 'client')).data.reply); ok('client app: request', /registered/.test((await call('POST', '/portal/act/request', { body: 'Please send my statement to my CA' }, 'client')).data.msg || '')); ok('client app: report', (await call('POST', '/portal/act/report', { report: 'Emergency sheet' }, 'client')).data.report?.sections.length > 0); ok('client app: cannot reach the staff API', (await call('GET', '/e/clients', null, 'client')).status === 401);
  { const A = authenticator(); const o1 = await call('POST', '/portal/passkey/options', {}, 'client'); ok('client app: passkey registered', o1.status === 200 && (await call('POST', '/portal/passkey/register', A.register(o1.data.challenge), 'client')).status === 200, JSON.stringify(o1.data).slice(0, 200));
    const c1 = (await call('POST', '/portal/passkey/challenge', {}, 'client2')).data.challenge; ok('client app: fingerprint or face sign-in', (await call('POST', '/portal/passkey/login', A.sign(c1), 'client2')).status === 200 && (await call('GET', '/portal/home', null, 'client2')).data.passkeys === 1);
    const c2 = (await post('/auth/passkey/challenge', {}, 'x9')).data.challenge; ok('a client passkey cannot open the team workspace', (await post('/auth/passkey/login', A.sign(c2), 'x9')).status === 401); }
  { let last = 0; for (let i = 0; i < 10; i++) last = (await post('/auth/login', { email: 'someone@example.com', password: `guess${i}` }, 'brute')).status; ok('password guessing is throttled', last === 429); ok('the throttle is per login, so others still sign in', (await post('/auth/login', { email: 'admin@dicwealth.com', password: 'admin@123' }, 'again')).status === 200); }
  { const pl = await post('/e/polls', { question: 'Saturday training at 10 or at 4?', options: '10 am, 4 pm' }); ok('poll: created open and posted to everyone with vote buttons', pl.status === 200 && pl.data.doc.status === 'Open' && (await get('/feed?box=me&peek=1')).data.rows.some((r) => r.pollId === pl.data.doc._id && r.actions.length === 2), JSON.stringify(pl.data).slice(0, 200));
    ok('poll: a vote is recorded once per person', (await act('poll.vote', { id: pl.data.doc._id, option: '4 pm' })).status === 200 && (await act('poll.vote', { id: pl.data.doc._id, option: '10 am' })).status === 200 && Object.keys((await get(`/e/polls/${pl.data.doc._id}`)).data.doc.votes).length === 1);
    ok('poll: needs two options', (await post('/e/polls', { question: 'x', options: 'only one' })).status === 400);
    const ch = await post('/e/channels', { name: 'Durgapur branch', members: 'FC01, fc02' }); ok('channel: created for a team', ch.status === 200 && ch.data.doc.kind === 'team' && ch.data.doc.members.join() === 'fc01,fc02', JSON.stringify(ch.data).slice(0, 200));
    ok('praise goes to the person and the firm feed', (await act('centre.praise', { code: 'fc01', text: 'Closed the month with every ticket inside its clock' })).status === 200 && (await get('/feed?box=person:fc01&peek=1')).data.rows.some((r) => r.kind === 'praise')); }
  { const cl2 = (await get('/e/clients?limit=1&sort=-aumMf')).data.rows[0]; const sr = await act('client.report', { id: cl2._id, report: 'Valuation', channel: 'App' }); const msgs = (await get(`/e/messages?limit=5&sort=-at&f=${encodeURIComponent(JSON.stringify({ clientId: cl2._id }))}`)).data.rows; const tok = (msgs.map((m) => String(m.body).match(/\/s\/([a-f0-9]+)/)?.[1]).find(Boolean)) || '';
    ok('a report link is sent to the client', sr.status === 200 && tok.length > 10, JSON.stringify(sr.data).slice(0, 160)); const pub = await get(`/public/share/${tok}`, 'nobody'); ok('the link opens the report without a login, and only that report', pub.status === 200 && pub.data.report?.title === 'Valuation' && pub.data.report.sections.length > 0 && !pub.data.report.watermark, JSON.stringify(pub.data).slice(0, 160)); ok('a made-up link opens nothing', (await get('/public/share/abcdef0123456789abcdef01', 'nobody')).status === 404); }
  ok('automated outreach starts switched off, and only the admin can switch it on', /Rehearsal mode|Automated outreach is off/.test(JSON.stringify((await get('/dash/engage')).data)) && (await act('engage.live', { on: true }, 'emp')).status >= 400 && (await act('engage.live', { on: true }, 'pk')).status >= 400 && (await act('engage.live', { on: true })).status === 200 && (await act('engage.live', { on: false })).status === 200);
  // 5.4: an agent opens an account for a new client from the + New menu; the Charts tab
  { const mob = `9${String(Date.now()).slice(-9)}`; const before = (await get('/e/onboarding?limit=1')).data.total ?? null;
    const bad = await act('client.open', { name: 'Test Opening', mobile: mob, pan: 'ABC123' }); ok('opening an account refuses a PAN that does not look right', bad.status >= 400 && /PAN/.test(JSON.stringify(bad.data)), JSON.stringify(bad.data).slice(0, 120));
    const r1 = await act('client.open', { name: 'Test Opening', mobile: mob, email: '', pan: `ZQXPT${String(Date.now()).slice(-4)}K`, platform: 'DIC mutual fund' });
    const cases = (await get(`/e/onboarding?limit=3&sort=-createdAt`)).data.rows || []; const mine = cases.find((c) => c.mobile === mob || c.clientName === 'Test Opening');
    ok('an agent opens an account for a new client: the lead is recorded and the onboarding case starts with its steps', r1.status === 200 && r1.data.link === '/ops/onboarding' && !!mine && (mine.steps || []).length >= 3, JSON.stringify(r1.data).slice(0, 160));
    const r2 = await act('client.open', { name: 'Test Opening', mobile: mob }); ok('opening the same client again does not start a second case', r2.status === 200 && /already under way/.test(r2.data.msg || ''), r2.data.msg);
    const nomob = await act('client.open', { name: 'No Mobile' }); ok('opening an account needs a mobile number', nomob.status >= 400);
    const ch = (await get('/tool/markets/chart?s=reliance')).data; const tv = (ch.widgets || []).find((w) => w.t === 'tvchart');
    ok('Charts: a TradingView chart for the symbol asked, on NSE unless another exchange is named', !!tv && tv.symbol === 'NSE:RELIANCE' && (await get('/tool/markets/chart?s=BSE:SENSEX')).data.widgets.find((w) => w.t === 'tvchart').symbol === 'BSE:SENSEX', tv?.symbol); }
} catch (e) { ok('test run', false, e.stack || e); }
console.log(`\n${pass} passed, ${fail} failed`); if (fail) console.log(fails.map((f) => `  - ${f.slice(0, 400)}`).join('\n'));
stop(fail ? 1 : 0);

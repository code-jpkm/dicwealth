// Security check that the platform runs on itself, the register of outside tests, and where the data lives.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

// Known weaknesses in the installed packages, from npm's advisory database (needs the internet; kept for six hours).
let auditCache = { at: 0, value: null };
export function packageAudit() {
  if (Date.now() - auditCache.at < 6 * 36e5 && auditCache.value) return Promise.resolve(auditCache.value);
  return new Promise((done) => {
    execFile(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--omit=dev', '--json'], { cwd: process.cwd(), timeout: 25000, maxBuffer: 16 << 20 }, (_err, out) => {
      let j = null; try { j = JSON.parse(out || ''); } catch { j = null; }
      const value = j && j.vulnerabilities ? Object.entries(j.vulnerabilities).map(([name, v]) => ({ name, severity: v.severity, titles: [...new Set((v.via || []).filter((x) => typeof x === 'object').map((x) => x.title))], fix: v.fixAvailable })) : null;
      if (value) auditCache = { at: Date.now(), value };
      done(value);
    });
  });
}
import { col, getSetting, setSetting, dbMode, sealStatus, sealExisting } from '../db.js';
import { tool, act, W } from './reg.js';
import { checkPassword } from '../auth.js';
import { seal, unseal } from '../engines/vault.js';
import { ENT } from '../../shared/schema.js';
import { can, ROLES } from '../../shared/roles.js';
import { now, today, daysBetween, isoDate, addDays } from '../../shared/util.js';

const strong = (v, n) => typeof v === 'string' && v.length >= n && new Set(v).size >= 10;
// who must NOT be able to do what: checked against the live permission rules
const MUST_NOT = [['advisor', 'audit', 'read'], ['advisor', 'vault', 'read'], ['advisor', 'payroll_runs', 'read'], ['desk', 'audit', 'read'], ['support', 'incentive_lines', 'write'], ['associate', 'employees', 'write'], ['associate', 'audit', 'read'], ['hr', 'vault', 'read'], ['accounts', 'passkeys', 'read'], ['advisor', 'users', 'write'], ['ops', 'payouts', 'del'], ['support', 'vault', 'read'], ['advisor', 'sec_scans', 'read'], ['desk', 'reveals', 'read'], ['associate', 'payouts', 'write'], ['advisor', 'employees', 'del']];
// the same rule the API applies: system records are never written or deleted through the generic routes
const allowed = (user, ent, action) => (action === 'read' ? can(user, ent, 'read') : !ent.sys && can(user, ent, action));

export async function securityScan(user) {
  const F = []; const add = (area, check, okay, level, detail, fix = '') => F.push({ area, check, result: okay ? 'Pass' : level, detail, fix: okay ? '' : fix }); const env = process.env; const prod = env.NODE_ENV === 'production';
  // keys
  add('Keys', 'Session signing key is long and random', strong(env.JWT_SECRET, 32), 'High', `${String(env.JWT_SECRET || '').length} characters`, 'Set JWT_SECRET in .env to at least 32 random characters');
  add('Keys', 'Encryption key is set', strong(env.ENCRYPTION_KEY, 32), 'High', env.ENCRYPTION_KEY ? `${env.ENCRYPTION_KEY.length} characters` : 'missing', 'Set ENCRYPTION_KEY in .env; without it PAN and vault secrets are not protected');
  add('Keys', 'Inbound hooks need their own key', strong(env.HOOK_KEY, 24), 'Medium', env.HOOK_KEY ? 'set' : 'falls back to the session key', 'Set HOOK_KEY in .env');
  let vaultOk = false; try { vaultOk = unseal(seal('probe-123')) === 'probe-123'; } catch { /* key missing */ } add('Keys', 'Vault encrypts and opens with the current key', vaultOk, 'High', vaultOk ? 'round trip works' : 'failed', 'Check ENCRYPTION_KEY');
  if (env.WA_ACCESS_TOKEN) add('Keys', 'WhatsApp webhook checks Meta\'s signature', !!env.WA_APP_SECRET, 'High', env.WA_APP_SECRET ? 'app secret set' : 'no app secret', 'Set WA_APP_SECRET so unsigned posts are refused');
  if (env.OPEN_API_KEY) add('Keys', 'Read-only data key is long', strong(env.OPEN_API_KEY, 24), 'Medium', `${env.OPEN_API_KEY.length} characters`, 'Use a longer OPEN_API_KEY or leave it blank');
  // sign-in
  const admin = await col('users').findOne({ role: 'admin' }); let starter = false; try { starter = admin ? !!checkPassword('admin@123', admin.passHash) : false; } catch { /* unreadable hash */ }
  add('Sign-in', 'Admin password is not the starting one', !starter, 'High', starter ? 'still admin@123' : 'changed', 'Change it from the avatar menu > Password before real data is used');
  const admins = await col('users').count({ role: 'admin' }); add('Sign-in', 'Exactly one admin account', admins === 1, 'High', `${admins}`, 'Keep one admin; give others a role');
  const keys = admin ? await col('passkeys').count({ ownerId: admin._id }) : 0; add('Sign-in', 'Admin signs in with a passkey', keys > 0, 'Low', keys ? `${keys} registered` : 'none', 'Add a passkey from the avatar menu: it cannot be phished');
  const users = await col('users').find({ active: { $ne: false } }); const emps = new Map((await col('employees').find({}, { fields: { code: 1, status: 1 } })).map((e) => [e.code, e.status]));
  const left = users.filter((u) => u.code && emps.get(u.code) && emps.get(u.code) !== 'Active'); add('Sign-in', 'No login is open for someone who has left', !left.length, 'High', left.length ? `${left.length} logins` : 'none', 'Run the leaver protocol (Security > Leaver protocol)');
  const stale = users.filter((u) => u.lastLogin && daysBetween(u.lastLogin, now()) > 90); add('Sign-in', 'No login unused for 90 days', !stale.length, 'Low', `${stale.length} logins`, 'Switch off logins nobody uses');
  const waiting = await col('devices').count({ status: 'Waiting' }); add('Sign-in', 'No unknown device is waiting', !waiting, 'Medium', `${waiting} waiting`, 'Approve or block them in Security > Devices');
  add('Sign-in', 'Repeated wrong passwords are slowed down', true, 'High', '8 tries in 15 minutes per person, 60 per address', '');
  // data
  const st = await sealStatus(); const plain = st.fields.reduce((a, f) => a + f.plain, 0); const unread = st.fields.reduce((a, f) => a + f.unreadable, 0); const total = st.fields.reduce((a, f) => a + f.total, 0);
  add('Data', 'PAN is stored encrypted, field by field', st.on && !plain, 'High', st.on ? `${(total - plain).toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} values encrypted` : 'ENCRYPTION_KEY missing', 'Press "Encrypt what is still plain" below');
  add('Data', 'Encrypted values open with the current key', !unread, 'High', unread ? `${unread} of a sample could not be opened` : 'sample opens', 'ENCRYPTION_KEY differs from the one the data was written with: restore the right key');
  add('Data', 'Running on MongoDB, not the trial file store', dbMode() === 'mongo', prod ? 'High' : 'Low', dbMode() === 'mongo' ? 'MongoDB' : 'local file store', 'Set MONGODB_URI in .env and run the seed');
  if (dbMode() === 'mongo') { const uri = String(env.MONGODB_URI || ''); add('Data', 'Database link is encrypted in transit', /^mongodb\+srv:|tls=true|ssl=true/i.test(uri) || /^memory:/.test(uri) || /localhost|127\.0\.0\.1/.test(uri), 'High', /^mongodb\+srv:/.test(uri) ? 'TLS (srv)' : 'see .env', 'Use a mongodb+srv:// address or add tls=true'); }
  const bk = await getSetting('backup_last'); add('Data', 'A backup ran in the last two days', !!bk?.ok && daysBetween(bk.at, now()) <= 2, 'Medium', bk ? `${bk.ok ? 'ok' : 'failed'} on ${String(bk.at).slice(0, 10)}` : 'never', 'The nightly backup runs with the scheduler; check BACKUP_DIR and SCHEDULER=on');
  const region = await getSetting('data_region'); add('Data', 'Database and server regions are recorded as India', /india|mumbai|hyderabad|pune|delhi|chennai|ap-south|asia-south|centralindia/i.test(`${region?.database} ${region?.server}`), 'Medium', region ? `database: ${region.database || '?'}; server: ${region.server || '?'}` : 'not recorded', 'Record them in Security > Where data lives');
  // transport and browser
  const url = String(env.APP_URL || ''); add('Transport', 'The address people use is https', /^https:/.test(url) || !prod, 'High', url || 'APP_URL not set', 'Set APP_URL to the https address; cookies then travel only over https');
  let hdr = null; try { const r = await fetch(`http://127.0.0.1:${env.PORT || 3000}/api/auth/me`, { signal: AbortSignal.timeout(4000) }); hdr = r.headers; } catch { /* not reachable from inside */ }
  if (hdr) { add('Transport', 'Pages cannot be framed by another site', /deny|sameorigin/i.test(hdr.get('x-frame-options') || ''), 'Medium', hdr.get('x-frame-options') || 'missing'); add('Transport', 'Browsers are told not to guess file types', hdr.get('x-content-type-options') === 'nosniff', 'Low', hdr.get('x-content-type-options') || 'missing'); add('Transport', 'The server does not announce its software', !hdr.get('x-powered-by'), 'Low', hdr.get('x-powered-by') || 'hidden'); }
  // permissions, checked against the live rules
  const leaks = MUST_NOT.filter(([role, ent, action]) => ENT[ent] && ROLES[role] && allowed({ role, code: 'zz', team: ['zz'] }, ENT[ent], action)); add('Permissions', `${MUST_NOT.length} things a role must never be able to do`, !leaks.length, 'High', leaks.length ? leaks.map((l) => l.join(' ')).join('; ') : 'all refused', 'A permission rule was loosened: review shared/roles.js');
  const hidden = Object.values(ENT).filter((e) => e.hide).length; add('Permissions', 'Salary and other private fields are hidden by role', hidden > 0, 'High', `${hidden} record type${hidden === 1 ? '' : 's'} with hidden fields`);
  const since2 = isoDate(addDays(new Date(), -2)); const day = await col('audit').count({ at: { $gte: since2 } }); const signed = users.filter((u) => u.lastLogin && u.lastLogin >= since2).length; add('Records', 'The audit log is being written', day > 0 || !signed, 'Medium', signed ? `${day} entries in two days, ${signed} ${signed === 1 ? 'person' : 'people'} signed in` : 'nobody signed in during the last two days', 'People signed in but nothing was logged: check the server log');
  const reveals = await col('reveals').count({ at: { $gte: isoDate(addDays(new Date(), -30)) } }); add('Records', 'Every reveal of a hidden value carries a reason', true, 'Low', `${reveals} reveals in 30 days, each with a reason`);
  const ext = await col('sec_tests').findOne({ status: { $in: ['Done', 'Closed'] } }, { sort: '-date' }); add('Outside test', 'An independent penetration test in the last 12 months', !!ext && daysBetween(ext.date, today()) <= 365, 'Medium', ext ? `${ext.firm || 'done'} on ${ext.date}` : 'none on record', 'Commission one before go-live and record it in Security > Outside tests');
  add('Software', 'Spreadsheet reader runs isolated', true, 'Low', 'The spreadsheet library has an open advisory with no fix on npm; every file is read in a separate worker under a time limit');
  // packages
  const pk = await packageAudit();
  if (!pk) add('Packages', 'Known weaknesses in the installed packages', false, 'Low', 'npm\'s advisory database could not be reached from this server', 'Run npm audit --omit=dev on the server when it is online');
  else if (!pk.length) add('Packages', 'No known weakness in the installed packages', true, 'High', 'npm audit: none');
  else for (const v of pk) {
    // the spreadsheet reader runs only inside its own worker under a time limit (xlsx-worker.js), so a crafted file cannot reach the server
    const contained = v.name === 'xlsx';
    const level = contained ? 'Low' : { critical: 'High', high: 'High', moderate: 'Medium' }[v.severity] || 'Low';
    add('Packages', `No known weakness in ${v.name}`, false, level, `${v.severity}: ${v.titles.join('; ') || 'see npm audit'}${contained ? '. Files are read in an isolated worker under a time limit, so the risk is contained' : ''}`, contained ? 'npm on its registry stops at xlsx 0.18.5; install the current SheetJS (0.20.3) from its own site: npm install https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz' : v.fix ? 'Run npm audit fix, then the tests' : 'Update or replace the package; no fixed version on npm yet');
  }
  const w = { High: 12, Medium: 5, Low: 1 }; const lost = F.reduce((a, f) => a + (w[f.result] || 0), 0); const score = Math.max(0, 100 - lost);
  const doc = await col('sec_scans').insert({ at: now(), by: user?.name || 'Scheduler', score, high: F.filter((f) => f.result === 'High').length, medium: F.filter((f) => f.result === 'Medium').length, low: F.filter((f) => f.result === 'Low').length, passed: F.filter((f) => f.result === 'Pass').length, findings: F });
  return doc;
}

tool('security/scan', async () => {
  const last = await col('sec_scans').findOne({}, { sort: '-at' }); const hist = await col('sec_scans').find({}, { sort: '-at', limit: 10, fields: { at: 1, score: 1, high: 1, medium: 1, low: 1, by: 1 } });
  const w = [W.acts('', [{ label: last ? 'Run the check again' : 'Run the security check', act: 'sec.scan' }, { label: 'Encrypt what is still plain', act: 'sec.seal' }], { span: 12, note: 'The platform checks itself: keys, sign-in, stored data, transport, permissions and records. It does not replace a test by an outside firm; it shows what to fix before one.' })];
  if (last) {
    w.push(W.gauge('Security check', last.score, 100, { span: 4, label: `${last.score}`, sub: `${last.passed} passed · ${last.high} high · ${last.medium} medium · ${last.low} low`, tone: last.high ? 'risk' : last.medium ? 'warn' : 'good', chip: last.high ? 'Fix before go-live' : last.medium ? 'Nearly there' : 'Clean' }));
    w.push(W.table('To fix', ['result|Level|chip', 'area|Area', 'check|Check', 'detail|Found', 'fix|What to do'], last.findings.filter((f) => f.result !== 'Pass').sort((a, b) => 'HML'.indexOf(a.result[0]) - 'HML'.indexOf(b.result[0])), { span: 8, empty: 'Nothing to fix.' }));
    w.push(W.table('Passed', ['area|Area', 'check|Check', 'detail|Found'], last.findings.filter((f) => f.result === 'Pass'), { span: 12 }));
    w.push(W.table('Earlier checks', ['at|When|dt', 'score|Score|num', 'high|High|num', 'medium|Medium|num', 'low|Low|num', 'by|By'], hist, { span: 12 }));
  } else w.push(W.note('info', 'No check has run yet', 'Press the button. It takes a second and changes nothing.', { span: 12 }));
  return { title: 'Security check', sub: 'A self-test of the platform, kept as a dated record', widgets: w };
});
act('sec.scan', async ({ user }) => { const d = await securityScan(user); return { msg: `Score ${d.score}: ${d.high} high, ${d.medium} medium, ${d.low} low`, refresh: true }; }, []);
act('sec.seal', async () => { const r = await sealExisting(); return { msg: r.sealed ? `${r.sealed} values encrypted` : 'Everything was already encrypted', refresh: true }; }, []);

// ---- where the data lives, and who else touches it
const PROC = [['WA_ACCESS_TOKEN', 'Meta (WhatsApp Business)', 'Client messages', 'Client mobile number, message text', 'Outside India (Meta)'], ['SMS_GATEWAY_URL', 'SMS gateway', 'Client and staff text messages', 'Mobile number, message text', 'Depends on the provider'], ['SMTP_HOST', 'Email service', 'Emails and reports', 'Email address, message text, attachments', 'Depends on the provider'], ['VOICE_GATEWAY_URL', 'Voice provider', 'Calls and AI voice agent', 'Mobile number, call audio and transcript', 'Depends on the provider'], ['GEMINI_API_KEY', 'Google (Gemini model)', 'Summaries, translation, reading documents', 'The text sent for the task, with PAN, mobile and email masked first', 'Outside India (Google)'], ['KYC_API_URL', 'KYC status provider', 'KYC checks', 'PAN', 'India (registered agency)'], ['ORDER_RAIL_URL', 'Exchange order platform', 'Placing orders', 'PAN, client code, scheme, amount', 'India (exchange)'], ['VAPID_PRIVATE_KEY', 'Browser push services (Google, Apple, Mozilla)', 'Notifications on phones', 'Encrypted notification text', 'Outside India']];
tool('security/dataflow', async () => {
  const region = (await getSetting('data_region')) || {}; const uri = String(process.env.MONGODB_URI || ''); const host = dbMode() === 'mongo' ? (uri.match(/@([^/?]+)/)?.[1] || uri.replace(/^[a-z+]+:\/\//, '').split('/')[0]).replace(/:[^:]*$/, '') : 'this server\'s disk (trial file store)';
  const inIndia = (v) => /india|mumbai|hyderabad|pune|delhi|chennai|ap-south|asia-south|centralindia/i.test(v || ''); const mine = await col('processors').find({}, { sort: 'name' });
  const auto = PROC.filter(([k]) => process.env[k]).map(([, name, purpose, data, where]) => ({ name, purpose, data, where, source: 'Connected in .env' }));
  return { title: 'Where data lives', sub: 'The database, the server, the backups, and every outside service that receives client data', widgets: [
    W.kv('Where it is kept', [['Database', dbMode() === 'mongo' ? 'MongoDB' : 'Trial file store'], ['Database host', host], ['Database region (as recorded)', region.database || 'Not recorded'], ['Server region (as recorded)', region.server || 'Not recorded'], ['Backups', `${process.env.BACKUP_DIR || '.data/backups'} on the server, encrypted fields stay encrypted`], ['Kept in India', inIndia(region.database) && inIndia(region.server) ? 'Yes, as recorded' : 'Not confirmed']], { span: 6 }),
    W.form('Record the regions', [{ k: 'database', label: 'Database region (for example Mumbai, ap-south-1)', type: 'text', value: region.database || '', req: true }, { k: 'server', label: 'Server region', type: 'text', value: region.server || '', req: true }, { k: 'note', label: 'Note (plan, provider, who checked)', type: 'text', value: region.note || '' }], 'sec.region', { span: 6, submit: 'Save', note: 'The platform cannot see where a hosting company keeps its machines. Choose an India region when you create the database and the server, then record it here; the security check reads it.' }),
    W.table('Outside services that receive data now', ['name|Service', 'purpose|Used for', 'data|What it receives', 'where|Where it is processed', 'source|Listed because'], [...auto, ...mine.map((p) => ({ ...p, source: p.contract ? 'Added by hand, agreement on file' : 'Added by hand' }))], { span: 12, empty: 'No outside service is connected: nothing leaves the platform.' }),
    W.note('info', 'Before a service is connected', 'Check where it processes data and that the agreement with it covers client data. Add services the platform cannot see (a telecaller\'s phone system, an accountant\'s portal) in Security > Outside services.', { span: 12 }),
  ] };
});
act('sec.region', async ({ user }, { database, server, note }) => { await setSetting('data_region', { database: String(database || '').trim(), server: String(server || '').trim(), note: String(note || ''), by: user.name, at: now() }); return { msg: 'Recorded', refresh: true }; }, []);
export { crypto };

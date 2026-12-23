// Logins: the team's (People > Logins, the admin) and the clients' (Clients > Client app logins, and the client's record).
// Every new or renewed password is shown once, in the answer, with a printable sheet to hand over; only its hash is kept.
import { col, getSetting } from '../db.js';
import { tool, act, W, codesOf, isAll, empName } from './reg.js';
import { ROLES } from '../../shared/roles.js';
import { normEmail, num, inr, now, today } from '../../shared/util.js';
import { giveStaffLogin, giveClientLogin, staffPdf, clientPdf, pdfDownload, viewShort, VIEWS, clientMessage, appUrl, publicUrl, maskedContact } from '../engines/logins.js';

const F = (k, label, type = 'text', o = {}) => ({ k, label, type, ...o });
const brandName = async () => (await getSetting('brand'))?.name || 'DIC Wealth';
const ROLE_OPTS = [['director', 'Director: the whole firm'], ['head', 'Team head: their team'], ['advisor', 'Relationship manager: own clients'], ['desk', 'Reactivation desk: the desk\'s clients'], ['associate', 'Associate (sub-broker): own clients'], ['ops', 'Operations: every client'], ['support', 'Support desk'], ['accounts', 'Accounts'], ['hr', 'HR']];
const pickRole = (v) => (v === 'director' ? { role: 'head', firmWide: true } : v ? { role: v, firmWide: false } : {});
const roleKey = (u) => (u?.role === 'head' && u.firmWide ? 'director' : u?.role || '');
const stamp = () => today();

// ---------------------------------------------------------------- the team
async function staffRows() {
  const emps = await col('employees').find({ status: { $ne: 'Left' } }, { sort: 'code' }); const users = await col('users').find({});
  const byEmp = new Map(users.filter((u) => u.employeeId).map((u) => [u.employeeId, u]));
  return emps.map((e) => { const u = byEmp.get(e._id); const state = !u ? 'No login' : u.active === false ? 'Switched off' : u.mustChange ? 'Waiting for first sign-in' : 'Signed in before';
    return { _id: e._id, code: e.code, name: e.name, type: e.type, email: e.email || '', loginId: u?.email || '', view: u ? viewShort(u.role, u.firmWide) : `(${viewShort(e.access || 'advisor', false)})`, state, lastLogin: u?.lastLogin || '', role: roleKey(u) || e.access || 'advisor', hasLogin: !!u && u.active !== false, noLogin: !u || u.active === false }; });
}
tool('people/logins', async ({ user }) => {
  const rows = await staffRows(); const n = (s) => rows.filter((r) => r.state === s).length;
  return { title: 'Logins', sub: 'One sign-in page for everyone. The login ID is the email, or the employee ID when there is no email; the view follows the role.', widgets: [
    !publicUrl() && W.note('warn', 'No public address set', 'APP_URL in .env is not a web address others can open (it is localhost or empty), so the sheets leave a line to write the address on. Set APP_URL to the address the team and clients open (for example https://dic-wealth.onrender.com) and restart, and new sheets and messages will carry it.', { span: 12 }),
    W.stats([{ label: 'People', value: rows.length, fmt: 'num' }, { label: 'No login yet', value: n('No login'), fmt: 'num', tone: n('No login') ? 'warn' : 'good' }, { label: 'Waiting for first sign-in', value: n('Waiting for first sign-in'), fmt: 'num' }, { label: 'Signed in before', value: n('Signed in before'), fmt: 'num', tone: 'good' }]),
    W.acts('Hand out logins', [n('No login') > 0 && { label: `Give logins to the ${n('No login')} people without one`, act: 'login.all', confirm: `Make a login for each of the ${n('No login')} people without one? You get a PDF with their login IDs and temporary passwords, shown once. Each person chooses their own password at the first sign-in.` }, { label: 'New passwords for everyone (new PDF)', act: 'login.all', args: { everyone: true }, tone: 'risk', confirm: 'Every person gets a new temporary password and is signed out everywhere; the old ones stop working. Use this when the last sheet was lost or shared too widely.' }], { span: 12, note: 'Passwords are kept only in scrambled form. The PDF made now is the only copy of the temporary passwords: print it or keep it private, and hand each person only their own slip.' }),
    W.table('Everyone on the roster', ['code|Employee ID', 'name|Name', 'loginId|Login ID', 'view|View', 'state|Status|chip', 'lastLogin|Last sign-in|dt'], rows, { span: 12, page: 60, actsMax: 1, acts: [{ label: 'See dashboard', open: '/panel/{code}' }, { label: 'New password', act: 'login.one', keys: ['_id'], when: 'hasLogin', confirm: 'Make a new temporary password for this person? Their old password stops working and they are signed out everywhere.' }, { label: 'Give a login', act: 'login.one', keys: ['_id'], when: 'noLogin', form: [F('role', 'View', 'sel', { options: ROLE_OPTS, req: true })] }, { label: 'Change the view', act: 'login.view', keys: ['_id'], when: 'hasLogin', form: [F('role', 'View', 'sel', { options: ROLE_OPTS, req: true })] }, { label: 'Switch login off', act: 'hr.login.off', keys: ['_id'], when: 'hasLogin', tone: 'risk', confirm: 'This person can no longer sign in. Their records stay.' }] }),
    W.kv('What each view sees', Object.entries(VIEWS).map(([k, v]) => [k === 'director' ? 'Director' : ROLES[k]?.label || k, v]), { span: 12 }),
  ].filter(Boolean) };
});
async function handOut(list, user, title) {
  const out = []; const errors = [];
  for (const [e, opt] of list) { try { out.push(await giveStaffLogin(e, { ...opt, by: user.name })); } catch (er) { errors.push(`${e.name}: ${er.message}`); } }
  if (!out.length) throw new Error(errors[0] || 'Nobody to give a login to');
  const pdf = await staffPdf(out, { brand: await brandName(), url: publicUrl(), by: user.name });
  return { msg: `${out.length} login${out.length > 1 ? 's' : ''} ready. The PDF is downloading; it is the only copy of the temporary passwords.${errors.length ? ` Not done: ${errors.join('; ')}` : ''}`, download: pdfDownload(`${title} ${stamp()}.pdf`, pdf), show: { title: `${title}: shown once`, widgets: [W.note('warn', 'Keep this private', 'These temporary passwords are not stored anywhere in readable form. Each person chooses their own at the first sign-in.'), W.table('', ['name|Name', 'code|Employee ID', 'loginId|Login ID', 'password|Temporary password', 'view|View'], out, { page: 100 })] }, refresh: true };
}
act('login.all', async ({ user }, { everyone }) => {
  const emps = (await col('employees').find({ status: { $ne: 'Left' } }, { sort: 'code' })); const users = await col('users').find({}); const has = new Set(users.filter((u) => u.employeeId && u.active !== false).map((u) => u.employeeId));
  const list = emps.filter((e) => everyone || !has.has(e._id)).map((e) => [e, {}]);
  return handOut(list, user, everyone ? 'Staff logins (all renewed)' : 'Staff logins');
}, []);
act('login.one', async ({ user }, { _id, role }) => { const e = await col('employees').get(_id); if (!e) throw new Error('Employee not found'); return handOut([[e, pickRole(role)]], user, `Login for ${e.name}`); }, []);
act('login.view', async ({ user }, { _id, role }) => {
  const e = await col('employees').get(_id); const u = e && (await col('users').findOne({ employeeId: e._id })); if (!u) throw new Error('This person has no login yet');
  const p = pickRole(role); if (!p.role || p.role === 'admin' || !ROLES[p.role]) throw new Error('Choose a view');
  await col('users').update(u._id, { role: p.role, firmWide: p.firmWide, tokenVersion: num(u.tokenVersion) + 1 }); await col('employees').update(e._id, { access: p.role });
  await col('audit').insert({ at: now(), userId: user._id, userName: user.name, action: 'view changed', entity: 'users', refId: u._id, detail: `${e.code}: ${viewShort(p.role, p.firmWide)}` });
  return { msg: `${e.name} now has the ${viewShort(p.role, p.firmWide)} view (from their next sign-in)`, refresh: true };
}, []);

// ---------------------------------------------------------------- clients
const inMyScope = (user, c) => isAll(user) || (codesOf(user) || []).some((k) => (c.owners || []).includes(k) || c.advisorId === k || c.acquirerId === k);
async function clientOut(rows, user, title) {
  const en = await empName(); const pdf = await clientPdf(rows, { brand: await brandName(), url: publicUrl(), rmName: (code) => (code ? en(code) : '') });
  const one = rows.length === 1 ? rows[0] : null; const text = one ? await clientMessage(one) : '';
  const csv = ['Client,Login ID,Temporary password,Mobile,Email,RM', ...rows.map((r) => [r.name, r.loginId, r.password, r.mobile, r.email, en(r.advisorId)].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
  return { msg: one ? `${one.renewed ? 'New password made' : 'Login made'} for ${one.name}. The welcome letter is downloading.` : `${rows.length} client logins ready. The welcome letters are downloading (one page each).`, download: pdfDownload(`${title} ${stamp()}.pdf`, pdf), show: { title: `${title}: shown once`, widgets: [W.note('warn', 'Send it only to the client', `Give or send each client only their own letter or message. The temporary password is not stored in readable form; the client chooses their own at the first sign-in. Sign-in address: ${appUrl()}/portal`), ...(one ? [W.kv('', [['Client', one.name], ['Login ID', one.loginId], ['Temporary password', one.password], ['Send to', maskedContact(one)]]), W.text('Message to send (WhatsApp or email)', text)] : [W.table('', ['name|Client', 'loginId|Login ID', 'password|Temporary password'], rows, { page: 200 })]), ...(rows.length > 1 ? [W.acts('', [{ label: 'Also as a spreadsheet (CSV)', copy: csv }])] : [])] }, refresh: true };
}
act('applogin.give', async ({ user }, { clientId }) => { const c = await col('clients').get(clientId); if (!c) throw new Error('Client not found'); if (!inMyScope(user, c)) throw new Error('This client is outside your mapping'); const r = await giveClientLogin(c, { by: user.name }); await col('audit').insert({ at: now(), userId: user._id, userName: user.name, action: r.renewed ? 'client app password renewed' : 'client app login made', entity: 'client_logins', refId: c._id, detail: r.loginId }); return clientOut([r], user, `App login for ${c.name}`); }, ['head', 'ops', 'advisor', 'desk', 'associate', 'support']);
act('applogin.off', async ({ user }, { clientId }) => { const c = await col('clients').get(clientId); if (!c || !inMyScope(user, c)) throw new Error('Client not found'); const l = await col('client_logins').findOne({ clientId }); if (!l) throw new Error('This client has no app login'); await col('client_logins').update(l._id, { active: false, tokenVersion: num(l.tokenVersion) + 1, offBy: user.name, offAt: now() }); await col('audit').insert({ at: now(), userId: user._id, userName: user.name, action: 'client app login switched off', entity: 'client_logins', refId: c._id, detail: l.loginId }); return { msg: `${c.name} can no longer sign in with ${l.loginId}`, refresh: true }; }, ['head', 'ops', 'advisor', 'desk', 'associate', 'support']);
act('applogin.on', async ({ user }, { clientId }) => { const c = await col('clients').get(clientId); if (!c || !inMyScope(user, c)) throw new Error('Client not found'); const l = await col('client_logins').findOne({ clientId }); if (!l) throw new Error('This client has no app login'); await col('client_logins').update(l._id, { active: true }); return { msg: `${c.name} can sign in again with ${l.loginId}`, refresh: true }; }, ['head', 'ops', 'advisor', 'desk', 'associate', 'support']);
act('applogin.bulk', async ({ user }, { advisorId, who, limit }) => {
  const max = Math.min(500, Math.max(1, num(limit) || 50)); const f = {}; if (advisorId) f.owners = advisorId; const scope = codesOf(user);
  const have = new Set((await col('client_logins').find({}, { fields: { clientId: 1 } })).map((l) => l.clientId));
  let list = (await col('clients').find(f, { sort: '-aumTotal' })).filter((c) => !have.has(c._id) && (!scope || (c.owners || []).some((k) => scope.includes(k))));
  if (who !== 'all') list = list.filter((c) => c.mobile || c.email); if (who === 'active') list = list.filter((c) => c.status === 'Active');
  list = list.slice(0, max); if (!list.length) throw new Error('No client without a login matches');
  const rows = []; for (const c of list) rows.push(await giveClientLogin(c, { by: user.name }));
  await col('audit').insert({ at: now(), userId: user._id, userName: user.name, action: 'client app logins made', entity: 'client_logins', refId: '', detail: `${rows.length} clients${advisorId ? ` of ${advisorId}` : ''}` });
  return clientOut(rows, user, `Client app logins (${rows.length})`);
}, ['head', 'ops']);
tool('crm/applogins', async ({ user }) => {
  const en = await empName(); const scope = codesOf(user); const logins = await col('client_logins').find({}, { sort: '-passwordGivenAt' });
  const clients = new Map((await col('clients').find({ _id: { $in: logins.map((l) => l.clientId) } })).map((c) => [c._id, c]));
  const rows = logins.map((l) => { const c = clients.get(l.clientId) || {}; return { _id: l._id, clientId: l.clientId, name: c.name || l.name, loginId: l.loginId, rm: c.advisorId || '', aum: num(c.aumTotal), state: l.active === false ? 'Switched off' : l.mustChange ? 'Waiting for first sign-in' : 'Using the app', given: l.passwordGivenAt || '', lastLogin: l.lastLogin || '', owners: c.owners || [], on: l.active !== false, off: l.active === false }; }).filter((r) => !scope || r.owners.some((k) => scope.includes(k)));
  const emps = (await col('employees').find({ status: { $ne: 'Left' } }, { sort: 'name' })).filter((e) => !scope || scope.includes(e.code));
  return { title: 'Client app logins', sub: `Clients sign in at ${publicUrl() ? `${publicUrl()}/portal` : 'the client app (/portal)'} with a login ID (DW and six digits) and a password from the firm, and choose their own password the first time`, widgets: [
    !publicUrl() && W.note('warn', 'No public address set', 'APP_URL in .env is not a web address others can open (it is localhost or empty), so the sheets leave a line to write the address on. Set APP_URL to the address the team and clients open (for example https://dic-wealth.onrender.com) and restart, and new sheets and messages will carry it.', { span: 12 }),
    W.stats([{ label: 'Clients with a login', value: rows.length, fmt: 'num' }, { label: 'Using the app', value: rows.filter((r) => r.state === 'Using the app').length, fmt: 'num', tone: 'good' }, { label: 'Waiting for first sign-in', value: rows.filter((r) => r.state === 'Waiting for first sign-in').length, fmt: 'num' }, { label: 'Switched off', value: rows.filter((r) => r.off).length, fmt: 'num' }]),
    W.form('Make logins for many clients', [F('advisorId', 'Clients of', 'sel', { options: [['', isAll(user) ? 'Everyone' : 'My whole scope'], ...emps.map((e) => [e.code, `${e.name} (${e.code})`])] }), F('who', 'Which clients', 'sel', { options: [['contact', 'Those with a mobile or email on record'], ['active', 'Active clients with a mobile or email'], ['all', 'All, even without contact details']], value: 'contact', req: true }), F('limit', 'At most (largest first)', 'num', { value: 50 })], 'applogin.bulk', { span: 12, submit: 'Make the logins and the letters', confirm: 'Each client gets a login ID and a temporary password. You get one PDF with a welcome letter per client (the only copy of the passwords), and a list to copy.' }),
    W.table('Logins', ['name|Client', 'loginId|Login ID', 'rm|RM|emp', 'aum|Assets|inr', 'state|Status|chip', 'given|Password given|dt', 'lastLogin|Last sign-in|dt'], rows, { span: 12, page: 50, actsMax: 1, rowLink: '/client/{clientId}', empty: 'No client has an app login yet. Make one from a client\'s record (Client app card), or many at once above.', acts: [{ label: 'New password', act: 'applogin.give', keys: ['clientId'], confirm: 'Make a new temporary password? The old one stops working and the client is signed out.' }, { label: 'Switch off', act: 'applogin.off', keys: ['clientId'], when: 'on', tone: 'risk', confirm: 'The client can no longer sign in to the app.' }, { label: 'Switch on', act: 'applogin.on', keys: ['clientId'], when: 'off' }] }),
  ].filter(Boolean) };
});

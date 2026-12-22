// Logins for the team and for clients: who signs in with what, the view each person gets, temporary passwords that
// must be changed at the first sign-in, and the printable sheets to hand them over.
//
// Team: one sign-in page for everyone. The login ID is the person's email, or the employee ID when there is no email
// (the employee ID works for everyone). The role decides the view: a director sees the whole firm, a relationship
// manager their own book, a sub-broker (associate) their own clients, the reactivation desk the desk's clients.
// Clients: a login ID (DW and six digits) and a password, made by the firm and sent to the client; the client app
// asks for a new password the first time. Passwords are stored only as scrypt hashes; the plain one exists once,
// in the answer that makes it and in the sheet printed from that answer.
import crypto from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { col, getSetting } from '../db.js';
import { hashPassword } from '../auth.js';
import { ROLES } from '../../shared/roles.js';
import { normEmail, now, today, maskMobile } from '../../shared/util.js';

// ---------- passwords
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // no 0/O, 1/l/I: easy to read off paper
export function makePassword(len = 10) {
  for (;;) { let s = ''; for (let i = 0; i < len; i++) s += ALPHA[crypto.randomInt(ALPHA.length)]; if (/[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s)) return s; }
}
// what a chosen password must be: 8 or more characters, letters and numbers, not the login ID or the name
export function passwordProblem(pw, avoid = []) {
  const p = String(pw || '');
  if (p.length < 8) return 'Use at least 8 characters';
  if (p.length > 128) return 'That password is too long';
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return 'Use letters and at least one number';
  const low = p.toLowerCase().replace(/\s+/g, ''); for (const a of avoid.filter(Boolean)) { const x = String(a).toLowerCase().split('@')[0].replace(/\s+/g, ''); if (x.length >= 4 && low.includes(x)) return 'Do not use your login ID or name in the password'; }
  if (/^(password|dicwealth|welcome)\d*$/i.test(p.replace(/[^a-z0-9]/gi, ''))) return 'That password is too easy to guess';
  return '';
}

// ---------- the team
export const VIEWS = {
  director: 'Director: the whole firm (every client, person and report)',
  head: 'Team head: the clients and work of their team',
  advisor: 'Relationship manager: their own clients, tasks, sales and incentives',
  desk: 'Reactivation desk: the clients mapped to the desk',
  associate: 'Associate (sub-broker): their own clients, leads and earnings',
  ops: 'Operations: every client, for service and orders',
  support: 'Support desk: every client, for service requests',
  accounts: 'Accounts: finance, incentives and payouts',
  hr: 'HR: people, attendance, leave and payroll',
};
export const viewOf = (role, firmWide) => (role === 'head' && firmWide ? VIEWS.director : VIEWS[role] || ROLES[role]?.label || role);
// the same, said to the person on their own slip
const YOU = { director: 'Director: the whole firm (every client, person and report)', head: 'Team head: your team\'s clients and work', advisor: 'Relationship manager: your own clients, tasks, sales and incentives', desk: 'Reactivation desk: the clients mapped to the desk', associate: 'Associate (sub-broker): your own clients, leads and earnings', ops: 'Operations: every client, for service and orders', support: 'Support desk: every client, for service requests', accounts: 'Accounts: finance, incentives and payouts', hr: 'HR: people, attendance, leave and payroll' };
export const viewYou = (role, firmWide) => (role === 'head' && firmWide ? YOU.director : YOU[role] || viewOf(role, firmWide));
export const viewShort = (role, firmWide) => (role === 'head' && firmWide ? 'Director (whole firm)' : ROLES[role]?.label || role);
// The login ID a roster person gets: the email when there is one and nobody else signs in with it, else the employee ID.
export async function loginIdFor(e, user) {
  const mail = normEmail(e.email);
  if (mail) { const clash = await col('users').findOne({ email: mail }); if (!clash || (user && clash._id === user._id) || clash.employeeId === e._id) return mail; }
  return String(e.code).toLowerCase();
}
// Make or renew one person's login. A new temporary password every time; the person must choose their own at the first sign-in.
export async function giveStaffLogin(e, { role, firmWide, loginId, password, passHash, by } = {}) {
  if (!e?.code) throw new Error('Employee not found');
  if (e.status === 'Left') throw new Error(`${e.name} has left: switch the record back to Active first`);
  const users = col('users'); const ex = await users.findOne({ employeeId: e._id });
  const r = role || ex?.role || e.access || 'advisor'; if (r === 'admin') throw new Error('There is one admin only'); if (!ROLES[r]) throw new Error(`Unknown role ${r}`);
  const wide = r === 'head' && !!(firmWide ?? ex?.firmWide ?? e.firmWide);
  let id = String(loginId || '').trim().toLowerCase() || (ex && ex.active !== false && ex.email ? ex.email : await loginIdFor(e, ex));
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(id) && id !== String(e.code).toLowerCase()) throw new Error('The login ID is the email or the employee ID');
  const clash = await users.findOne({ email: id }); if (clash && clash._id !== ex?._id) throw new Error(`${id} already signs in for someone else`);
  const codeUser = await col('employees').findOne({ code: id }); if (codeUser && codeUser._id !== e._id) throw new Error(`${id} is another person's employee ID`);
  const pw = passHash ? null : password || makePassword();
  const doc = { email: id, name: e.name, role: r, firmWide: wide, employeeId: e._id, passHash: passHash || hashPassword(pw), active: true, mustChange: true, passwordGivenAt: now(), passwordGivenBy: by || 'Admin' };
  if (ex) await users.update(ex._id, { ...doc, tokenVersion: (Number(ex.tokenVersion) || 0) + 1 }); // signs out every old session
  else await users.insert(doc);
  await col('employees').update(e._id, { loginEnabled: true, access: r });
  return { name: e.name, code: e.code, loginId: id, password: pw, role: r, firmWide: wide, view: viewShort(r, wide), viewLong: viewOf(r, wide), viewYou: viewYou(r, wide), email: normEmail(e.email), alsoCode: id !== String(e.code).toLowerCase() };
}

// ---------- clients
export async function newClientLoginId() {
  for (let i = 0; i < 50; i++) { const id = `DW${crypto.randomInt(100000, 1000000)}`; if (!(await col('client_logins').findOne({ loginId: id }))) return id; }
  throw new Error('Could not find a free login ID; try again');
}
export const clientLoginOf = (clientId) => col('client_logins').findOne({ clientId });
export async function giveClientLogin(c, { by } = {}) {
  if (!c?._id) throw new Error('Client not found');
  const ex = await clientLoginOf(c._id); const pw = makePassword(10); const loginId = ex?.loginId || (await newClientLoginId());
  const doc = { clientId: c._id, loginId, name: c.name, passHash: hashPassword(pw), active: true, mustChange: true, passwordGivenAt: now(), passwordGivenBy: by || '', tokenVersion: (Number(ex?.tokenVersion) || 0) + (ex ? 1 : 0) };
  if (ex) await col('client_logins').update(ex._id, doc); else await col('client_logins').insert({ ...doc, createdBy: by || '' });
  return { clientId: c._id, name: c.name, loginId, password: pw, mobile: c.mobile || '', email: c.email || '', advisorId: c.advisorId || '', renewed: !!ex };
}
// "Dear Rahul" for a person, the full name for a firm, a trust or a family (HUF)
const FIRM = /\b(PVT|PRIVATE|LIMITED|LTD|LLP|HUF|TRUST|CO\.?|COMPANY|ENTERPRISES?|TRADERS|INDUSTRIES|ASSOCIATES|SONS|&)\b/i;
const tc = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Huf|Llp|Pvt|Ltd)\b/g, (w) => w.toUpperCase());
export const greetName = (name) => (FIRM.test(String(name || '')) ? tc(name) : tc(String(name || '').trim().split(/\s+/)[0]) || 'Sir/Madam');
export async function clientMessage(r) {
  const brand = (await getSetting('brand')) || {}; const url = publicUrl();
  return `Dear ${greetName(r.name)},\nYour ${brand.name || 'DIC Wealth'} client app is ready. ${url ? `Open ${url}/portal` : 'Open the client app at the address in your welcome letter'}\nLogin ID: ${r.loginId}\nPassword: ${r.password}\nYou will be asked to choose your own password the first time. Please do not share it with anyone; we will never ask for it on a call.`;
}
// The address people open. A server set up only on this computer (APP_URL left at localhost) has no address others can
// open, so sheets and letters then leave a line to write the address on, and the screens say so.
export const publicUrl = () => { const u = String(process.env.APP_URL || '').trim().replace(/\/+$/, ''); return /^https?:\/\/[^/]+/i.test(u) && !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u) ? u : ''; };
export const appUrl = () => publicUrl() || 'the address your office gives you';

// ---------- printable sheets (A4, standard fonts)
const W_OK = /[\x20-\x7e\u00a0-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]/;
const safe = (s) => [...String(s ?? '')].map((ch) => (W_OK.test(ch) ? ch : '?')).join('');
async function sheet() { const pdf = await PDFDocument.create(); return { pdf, font: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold), mono: await pdf.embedFont(StandardFonts.CourierBold) }; }
const INK = rgb(0.1, 0.12, 0.2); const MUTE = rgb(0.38, 0.4, 0.48); const LINE = rgb(0.82, 0.84, 0.88); const ACCENT = rgb(0.13, 0.33, 0.75);
function fit(font, s, size, w) { let t = safe(s); while (t.length > 1 && font.widthOfTextAtSize(t, size) > w) t = t.slice(0, -1); return t === safe(s) ? t : `${t.slice(0, -1)}…`; }

export async function staffPdf(rows, { brand = 'DIC Wealth', url = publicUrl(), by = '' } = {}) {
  const { pdf, font, bold, mono } = await sheet(); const day = today();
  // 1. the list, for the person who hands the slips out
  const cols = [['#', 20], ['Name', 120], ['Employee ID', 54], ['Login ID', 160], ['Password', 78], ['View', 113]];
  let page; let y;
  const head = () => {
    page = pdf.addPage([595, 842]); y = 800;
    page.drawText(safe(brand), { x: 25, y, size: 10, font, color: MUTE }); y -= 22;
    page.drawText('Staff sign-in details', { x: 25, y, size: 18, font: bold, color: INK }); y -= 18;
    page.drawText(fit(font, `${url ? `Sign in at ${url}` : 'One sign-in page for everyone'}   ·   made ${day}${by ? ` by ${by}` : ''}   ·   private: hand each person only their own slip`, 9, 545), { x: 25, y, size: 9, font, color: MUTE }); y -= 20;
    let x = 25; for (const [h, w] of cols) { page.drawText(h, { x: x + 3, y, size: 8.5, font: bold, color: MUTE }); x += w; } y -= 6;
    page.drawLine({ start: { x: 25, y }, end: { x: 570, y }, thickness: 0.8, color: LINE }); y -= 13;
  };
  head();
  rows.forEach((r, i) => {
    if (y < 50) head();
    const vals = [String(i + 1), r.name, r.code, r.loginId, r.password, String(r.view || '').replace(' (RA)', '')]; let x = 25;
    cols.forEach(([, w], k) => { const f = k === 4 ? mono : k === 3 ? bold : font; let size = k === 4 ? 9.5 : 8.8; if (k === 3) while (size > 6.6 && f.widthOfTextAtSize(safe(vals[k]), size) > w - 6) size -= 0.2; page.drawText(fit(f, vals[k], size, w - 6), { x: x + 3, y, size, font: f, color: INK }); x += w; }); // a long login ID is made smaller, never cut
    y -= 5; page.drawLine({ start: { x: 25, y }, end: { x: 570, y }, thickness: 0.4, color: LINE }); y -= 12;
  });
  // 2. one slip per person, three to a page, to cut along the dashed lines
  rows.forEach((r, i) => {
    if (i % 3 === 0) { page = pdf.addPage([595, 842]); }
    const top = 842 - (i % 3) * 270 - 22; let yy = top;
    const line = (label, value, o = {}) => { page.drawText(label, { x: 48, y: yy, size: 9, font, color: MUTE }); page.drawText(fit(o.mono ? mono : bold, value, o.size || 11, 390), { x: 140, y: yy, size: o.size || 11, font: o.mono ? mono : bold, color: o.color || INK }); yy -= o.gap || 19; };
    page.drawText(safe(brand), { x: 48, y: yy, size: 9.5, font, color: MUTE }); yy -= 20;
    page.drawText(fit(bold, `Your sign-in, ${r.name}`, 15, 500), { x: 48, y: yy, size: 15, font: bold, color: INK }); yy -= 24;
    line('Login ID', r.loginId);
    if (r.alsoCode) { page.drawText(`(your employee ID ${r.code} works as the login ID too)`, { x: 140, y: yy + 5, size: 8.5, font, color: MUTE }); yy -= 12; }
    line('Password', r.password, { mono: true, size: 13, color: ACCENT, gap: 21 });
    line('Your view', r.viewYou || r.viewLong || r.view, { size: 9.5 });
    if (url) line('Sign in at', url, { size: 10 }); else { page.drawText('Sign in at', { x: 48, y: yy, size: 9, font, color: MUTE }); page.drawLine({ start: { x: 140, y: yy - 2 }, end: { x: 470, y: yy - 2 }, thickness: 0.6, color: MUTE }); yy -= 19; }
    yy -= 2;
    for (const s of ['1. Open the address above in a browser or the installed app.', '2. Type the login ID and the password exactly as printed (capital and small letters matter).', '3. You will be asked to choose your own password: 8 or more characters, with letters and a number.', 'Keep your password to yourself. If you forget it, the admin gives you a new one.']) { page.drawText(safe(s), { x: 48, y: yy, size: 8.8, font, color: s.startsWith('Keep') ? MUTE : INK }); yy -= 13; }
    if (i % 3 !== 2 && i !== rows.length - 1) page.drawLine({ start: { x: 25, y: top - 252 }, end: { x: 570, y: top - 252 }, thickness: 0.7, color: LINE, dashArray: [4, 4] });
  });
  return Buffer.from(await pdf.save());
}

const longDate = () => new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
function wrap(font, text, size, width) { const out = []; let line = ''; for (const w of safe(text).split(/\s+/)) { const next = line ? `${line} ${w}` : w; if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = w; } else line = next; } if (line) out.push(line); return out; }
export async function clientPdf(rows, { brand = 'DIC Wealth', url = publicUrl(), rmName = () => '' } = {}) {
  const { pdf, font, bold, mono } = await sheet(); const day = longDate();
  for (const r of rows) {
    const page = pdf.addPage([595, 842]); let y = 790;
    const para = (s, o = {}) => { const f = o.bold ? bold : font; const size = o.size || 10.5; for (const l of wrap(f, s, size, 495)) { page.drawText(l, { x: 50, y, size, font: f, color: o.color || INK }); y -= size + 5; } y -= o.after ?? 6; };
    para(brand, { size: 11, color: MUTE, after: 14 }); para('Your client app login', { size: 21, bold: true, after: 16 });
    para(`Dear ${greetName(r.name)},`, { size: 11, after: 8 });
    para(`Your investments with ${brand} are now in one place: your family's wealth, SIPs, goals, reports and requests. Sign in with the details below; the first time, you will be asked to choose your own password.`, { after: 18 });
    const top = y; page.drawRectangle({ x: 50, y: top - 108, width: 495, height: 108, color: rgb(0.95, 0.96, 0.99), borderColor: LINE, borderWidth: 1 });
    const row = (label, value, f, size, color, yy) => { page.drawText(label, { x: 70, y: yy, size: 9.5, font, color: MUTE }); page.drawText(fit(f, value, size, 350), { x: 170, y: yy - (size > 12 ? 1 : 0), size, font: f, color: color || INK }); };
    if (url) row('Open', `${url}/portal`, bold, 11.5, INK, top - 28); else { page.drawText('Open', { x: 70, y: top - 28, size: 9.5, font, color: MUTE }); page.drawLine({ start: { x: 170, y: top - 30 }, end: { x: 520, y: top - 30 }, thickness: 0.6, color: MUTE }); } row('Login ID', r.loginId, bold, 14, INK, top - 58); row('Password', r.password, mono, 15, ACCENT, top - 88);
    y = top - 140;
    for (const s of ['1. Open the address above on your phone or computer.', '2. Choose "Login ID and password", then type them exactly as printed (capital and small letters matter).', '3. Choose your own password: 8 or more characters, with letters and a number.', '4. On a phone, use "Add to Home Screen" to keep the app one tap away.']) para(s, { after: 2 });
    y -= 12; para('Keep it safe', { bold: true, size: 12, after: 2 });
    para('Do not share your password with anyone. We will never ask for it, or for an OTP, on a call. Lost the password? Call your relationship manager and we will give you a new one.', { size: 10, after: 18 });
    const rm = rmName(r.advisorId); para(`${rm ? `Your relationship manager: ${rm}   ·   ` : ''}${day}`, { size: 9.5, color: MUTE });
    page.drawText(safe('Mutual fund investments are subject to market risks; read all scheme related documents carefully.'), { x: 50, y: 40, size: 8, font, color: MUTE });
  }
  return Buffer.from(await pdf.save());
}
export const pdfDownload = (name, bytes) => ({ name, b64: Buffer.from(bytes).toString('base64'), mime: 'application/pdf' });
export const maskedContact = (r) => (r.mobile ? maskMobile(r.mobile) : r.email ? r.email.replace(/^(.{2}).*@/, '$1•••@') : 'no contact on record');

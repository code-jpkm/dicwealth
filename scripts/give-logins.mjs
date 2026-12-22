// Give every person on the roster a login, with the view that matches their access in the CRM sheet, and write one PDF
// with the login IDs and temporary passwords (the only copy of them).
//
//   npm run logins                                   shows who gets which login ID and view; writes nothing
//   npm run logins -- --apply --out "<file.pdf>"     makes the logins for everyone who has none, writes the PDF
//   npm run logins -- --apply --everyone --out ...   new temporary passwords for everyone (old ones stop working)
//
// Login ID: the email on the roster, or the employee ID when there is no email (the employee ID works for all).
// View: Admin = yes in the sheet -> Director (the whole firm); equity and mutual fund advisors, and anyone else on the
// staff roster -> Relationship manager (own clients); the reactivation desks -> Reactivation desk; sub-brokers ->
// Associate (own clients). The admin changes a view later in People > Logins without a new password.
// Everyone chooses their own password at the first sign-in.
import '../server/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, closeDb, col, getSetting } from '../server/db.js';
import { giveStaffLogin, loginIdFor, staffPdf, viewShort, publicUrl } from '../server/engines/logins.js';

const args = process.argv.slice(2); const apply = args.includes('--apply'); const everyone = args.includes('--everyone');
const outAt = args.indexOf('--out'); const out = outAt >= 0 ? args[outAt + 1] : `DIC Wealth staff logins ${new Date().toISOString().slice(0, 10)}.pdf`;
const urlAt = args.indexOf('--url'); if (urlAt >= 0) process.env.APP_URL = args[urlAt + 1];
const fromAt = args.indexOf('--from'); const prepared = fromAt >= 0 ? JSON.parse(fs.readFileSync(args[fromAt + 1], 'utf8')) : null;
await initDb();
if (prepared) { // the logins printed in a PDF made earlier: the same login IDs and views, and the hashes of the passwords on it
  let n = 0; const skipped = [];
  for (const p of prepared.rows) {
    const e = await col('employees').findOne({ code: p.code }); if (!e) { skipped.push(`${p.code}: not on the roster`); continue; }
    const u = await col('users').findOne({ employeeId: e._id }); if (u && u.active !== false && u.passwordSetAt && !everyone) { skipped.push(`${p.code}: already chose a password`); continue; }
    if (!apply) { console.log(`  ${p.code.padEnd(6)} ${e.name.padEnd(28)} ${p.loginId.padEnd(36)} ${viewShort(p.role, p.firmWide)}`); n++; continue; }
    try { const r = await giveStaffLogin(e, { role: p.role, firmWide: p.firmWide, loginId: p.loginId, passHash: p.passHash, by: 'Admin (setup)' }); console.log(`  ${r.code.padEnd(6)} ${r.name.padEnd(28)} ${r.loginId.padEnd(36)} ${r.view}`); n++; } catch (er) { skipped.push(`${p.code}: ${er.message}`); }
  }
  console.log(`\n${n} logins ${apply ? 'made' : 'to make (nothing written; add --apply)'} from ${path.basename(args[fromAt + 1])}, made ${String(prepared.made || '').slice(0, 10)}.${skipped.length ? ` Left alone: ${skipped.join('; ')}` : ''}`);
  if (apply && n) console.log('The PDF made with this file has the temporary passwords; everyone chooses their own at the first sign-in.');
  await closeDb(); process.exit(0);
}
// the view each roster person starts with (only for people who have no login yet; an existing login keeps its view)
const viewFor = (e) => {
  if (e.firmWide || e.access === 'head') return { role: 'head', firmWide: true };
  if (e.type === 'Associate' || e.access === 'associate') return { role: 'associate' };
  if (e.access === 'desk' || /reactivation/i.test(e.job || '')) return { role: 'desk' };
  if (['support', 'accounts', 'hr'].includes(e.access)) return { role: e.access };
  return { role: 'advisor' }; // relationship managers, and staff whose role the sheet leaves empty: their own book
};
const emps = await col('employees').find({ status: { $ne: 'Left' } }, { sort: 'code' }); const users = await col('users').find({});
const byEmp = new Map(users.filter((u) => u.employeeId).map((u) => [u.employeeId, u]));
const todo = emps.filter((e) => everyone || !byEmp.get(e._id) || byEmp.get(e._id).active === false);
console.log(`${emps.length} people on the roster; ${todo.length} will get ${everyone ? 'a new temporary password' : 'a login'}.${apply ? '' : ' (Nothing is written; add --apply.)'}\n`);
const rows = [];
for (const e of todo) {
  const u = byEmp.get(e._id); const v = u && u.active !== false ? { role: u.role, firmWide: u.firmWide } : viewFor(e);
  if (!apply) { console.log(`  ${e.code.padEnd(6)} ${e.name.padEnd(28)} ${(u?.email || (await loginIdFor(e, u))).padEnd(36)} ${viewShort(v.role, v.firmWide)}`); continue; }
  rows.push(await giveStaffLogin(e, { ...v, by: 'Admin (setup)' }));
  const r = rows[rows.length - 1]; console.log(`  ${r.code.padEnd(6)} ${r.name.padEnd(28)} ${r.loginId.padEnd(36)} ${r.view}`);
}
if (apply && rows.length) {
  const pdf = await staffPdf(rows, { brand: (await getSetting('brand'))?.name || 'DIC Wealth', url: publicUrl(), by: 'Admin' });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, pdf);
  console.log(`\n${rows.length} logins made. The PDF with the login IDs and temporary passwords: ${path.resolve(out)}`);
  console.log('Keep it private and hand each person only their own slip. Everyone chooses their own password at the first sign-in.');
}
await closeDb();

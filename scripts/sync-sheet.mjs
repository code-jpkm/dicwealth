// Bring a newer download of the CRM Google Sheet into the platform, without making duplicates.
//
//   npm run sync:sheet -- "path/to/appscript CRM.xlsx"           shows what would change; writes nothing
//   npm run sync:sheet -- "path/to/appscript CRM.xlsx" --apply   makes the changes
//
// Every row is found again by its key (client code, sale id, lead id, note entry id, campaign and client, person and
// day). New rows are added; rows already here take what changed in the sheet since the last load; a field someone
// changed in the app since then keeps the app's value and is listed as a conflict. Before --apply writes anything, the
// collections it can touch are saved to .data/backups/before-sheet-sync-<time>.json.gz, and the load itself is
// recorded in Data > Loads, where it can be undone.
import '../server/env.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { initDb, closeDb, col, rawCol, dbMode } from '../server/db.js';
import { importWorkbook } from '../server/engines/importers.js';

const args = process.argv.slice(2); const apply = args.includes('--apply');
const file = args.find((a) => !a.startsWith('--')) || 'seed-data/appscript_CRM.xlsx';
if (!fs.existsSync(file)) { console.log(`No file at ${file}`); process.exit(1); }
const t0 = Date.now(); await initDb();
const where = dbMode() === 'mongo' ? `MongoDB (${String(process.env.MONGODB_URI).replace(/\/\/[^@]*@/, '//').split('/')[2] || 'database'})` : `the file store in ${process.env.DATA_DIR || '.data'}`;
console.log(`${apply ? 'Loading' : 'Checking'} ${path.basename(file)} against ${where}${apply ? '' : ' (nothing is written; add --apply to load it)'}\n`);

const KINDS = ['employees', 'accounts', 'clients', 'households', 'campaigns', 'campaign_members', 'attendance', 'leads', 'onboarding', 'sales', 'notes', 'tasks'];
const counts = async () => Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await col(k).count({})])));
const before = await counts();
if (apply) {
  const dir = path.resolve(process.env.BACKUP_DIR || '.data/backups'); fs.mkdirSync(dir, { recursive: true });
  const snap = {}; for (const k of [...KINDS, 'settings', 'archive_rows', 'match_queue']) snap[k] = await rawCol(k).find({});
  const out = path.join(dir, `before-sheet-sync-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json.gz`); fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(snap)));
  console.log(`Saved a copy of the data it can touch: ${path.relative(process.cwd(), out)}\n`);
}
const r = await importWorkbook(fs.readFileSync(file), path.basename(file), { name: 'Sheet sync' }, { dry: !apply });
const LABEL = { roster: 'People on the roster', mo: 'Motilal Oswal clients', bahubali: 'Bahubali clients', mf: 'Mutual fund clients', campaigns: 'Campaigns', campaign_members: 'Campaign calls', attendance: 'Attendance', leads: 'Leads', newclients: 'New clients (onboarding)', sales: 'Sales', notes: 'Notes and tasks', products: 'Product rules', kra: 'KRA settings', targets: 'Targets' };
const n = (v) => Number(v || 0).toLocaleString('en-IN');
for (const x of r.report.filter((y) => y.status !== 'Skipped' && y.status !== 'Not recognised')) {
  if (x.status === 'Rejected') { console.log(`  ${String(x.sheet).padEnd(18)} NOT LOADED: ${x.note}`); continue; }
  if (['kra', 'targets', 'slab', 'rates'].includes(x.kind)) continue;
  const added = Number(x.inserted || 0) + Number(x.tasks || 0); const changed = Number(x.updated || 0) + Number(x.tasksUpdated || 0);
  const bits = [added ? `${n(added)} new${x.kind === 'notes' ? ` (${n(x.inserted)} notes, ${n(x.tasks)} tasks)` : ''}` : '', changed ? `${n(changed)} updated` : '', x.conflicts ? `${n(x.conflicts)} kept as changed in the app` : ''].filter(Boolean);
  console.log(`  ${String(LABEL[x.kind] || x.sheet).padEnd(28)} ${bits.length ? bits.join(', ') : 'no change'}`);
  for (const c of (x.clashes || []).slice(0, 5)) console.log(`      conflict: ${c}`);
  if (x.note && !/kept aside earlier/.test(x.note)) console.log(`      ${x.note}`);
}
const skipped = r.report.filter((y) => y.status === 'Skipped').map((y) => y.sheet);
if (skipped.length) console.log(`\n  Not loaded on purpose (older copies kept in the sheet): ${skipped.join(', ')}`);
if (apply) {
  const after = await counts(); const d = KINDS.filter((k) => after[k] !== before[k]).map((k) => `${k} ${before[k]} -> ${after[k]}`);
  console.log(`\nIn the database now: ${d.length ? d.join(' | ') : 'the same number of records (only updates)'}`);
  console.log(r.identity?.links != null ? `Linked ${n(r.identity.links)} new rows to their clients.` : r.identity?.clients ? `Clients matched again: ${n(r.identity.clients)} people, ${n(r.identity.created)} new.` : '');
  console.log('This load is in Data > Loads, where it can be undone.');
}
console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
await closeDb();

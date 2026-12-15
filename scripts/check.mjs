// Health check for the database you have configured (MongoDB when MONGODB_URI is set, else the local file store).
//   npm run check
// It proves the data layer works on YOUR database with a scratch collection that it removes again, then
// tells you what is loaded, whether there is exactly one admin, and which settings in .env still need a value.
import '../server/env.js';
import { initDb, closeDb, col, dbMode, getSetting } from '../server/db.js';

let pass = 0, fail = 0; const ok = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`); };
const uri = process.env.MONGODB_URI || ''; const where = uri ? uri.replace(/\/\/[^@/]*@/, '//***@').replace(/\?.*$/, '') : 'local file store (.data)';
console.log(`Database: ${where}\n`);
try { await initDb(); } catch (e) { console.log(`FAIL  Could not connect: ${e.message}\n\nCheck MONGODB_URI in .env. For MongoDB Atlas also allow this computer's IP address under Network Access.`); process.exit(1); }

const T = col('zz_selfcheck'); await T.removeMany({});
try {
  const t0 = Date.now(); const a = await T.insert({ name: 'Asha', n: 3, tags: ['x', 'y'], when: '2026-10-05' }); const one = Date.now() - t0;
  ok('insert gives a string id and time stamps', typeof a._id === 'string' && !!a.createdAt);
  ok('read back by id', (await T.get(a._id))?.name === 'Asha');
  const u = await T.update(a._id, { n: 4, skip: undefined, nested: { a: 1 } }); ok('update returns the changed record', u?.n === 4 && u.nested.a === 1 && u.name === 'Asha');
  ok('a missing id updates nothing', (await T.update('nope', { n: 1 })) === null);
  await T.insertMany([{ name: 'bimal', n: 1, tags: ['y'], when: '2026-10-09' }, { name: 'Chitra', n: 9, tags: [], when: '2026-11-01' }, { name: 'Dev', n: 9, tags: ['z'], when: '' }]);
  ok('count and filter', (await T.count({})) === 4 && (await T.count({ n: { $gte: 4 } })) === 3);
  ok('array field matches one of its values', (await T.find({ tags: 'y' })).length === 2 && (await T.find({ tags: { $in: ['z', 'x'] } })).length === 2);
  ok('text search ignores case', (await T.find({ name: { $regex: 'BIM', $options: 'i' } })).length === 1);
  ok('date strings compare in order', (await T.find({ when: { $gte: '2026-10-06', $lte: '2026-10-31' } })).length === 1 && (await T.count({ when: { $ne: '' } })) === 3);
  const s = await T.find({}, { sort: '-n,name', limit: 2, skip: 1 }); ok('sort, skip and limit', s.length === 2 && s[0].n === 9 && s[1].n === 4, s.map((r) => `${r.name}:${r.n}`).join(' '));
  const f = await T.find({ n: 9 }, { fields: { name: 1 } }); ok('field list returns only what was asked', f.length === 2 && f.every((r) => r.name && r.n === undefined && r._id));
  ok('distinct values', (await T.distinct('tags')).sort().join() === 'x,y,z' && (await T.distinct('n', { n: { $gt: 3 } })).sort().join() === '4,9');
  const up1 = await T.upsert({ key: 'k1' }, { value: 1 }); const up2 = await T.upsert({ key: 'k1' }, { value: 2 }); ok('upsert adds once, then updates', up1._id === up2._id && (await T.count({ key: 'k1' })) === 1 && (await T.findOne({ key: 'k1' })).value === 2);
  ok('update many', (await T.updateMany({ n: 9 }, { flag: true })) === 2 && (await T.count({ flag: true })) === 2);
  const ids = (await T.find({ n: 9 })).map((r) => r._id); await T.bulkSet(ids.map((id, i) => [id, { rank: i + 1 }])); ok('bulk update', (await T.find({ rank: { $gt: 0 } })).length === 2);
  const filt = await T.insert({ name: 'saved filter', rule: { aumTotal: { $gte: 1000000 }, $or: [{ tier: 'Gold' }, { 'profile.city': 'Durgapur' }] } }); const back = await T.get(filt._id); ok('a saved filter with $ and dotted keys survives', back.rule.aumTotal.$gte === 1000000 && back.rule.$or[1]['profile.city'] === 'Durgapur');
  const big = 'x'.repeat(700000); const b = await T.insert({ name: 'chunk', data: big }); ok('a 700 KB file chunk is stored whole', (await T.get(b._id)).data.length === 700000);
  const t1 = Date.now(); await T.insertMany(Array.from({ length: 2000 }, (_, i) => ({ name: `row ${i}`, n: i }))); const bulk = Date.now() - t1; ok('2,000 rows in one go', (await T.count({ name: { $regex: '^row ' } })) === 2000, `${bulk} ms`);
  ok('remove one, then all', (await T.remove(a._id)) === 1 && (await T.removeMany({})) > 2000 && (await T.count({})) === 0);
  let dup = false; if (dbMode() === 'mongo') { const U = col('users'); const x = await U.insert({ email: 'zz-selfcheck@example.invalid', role: 'none', active: false }); try { await U.insert({ email: 'zz-selfcheck@example.invalid', role: 'none', active: false }); } catch { dup = true; } await U.removeMany({ email: 'zz-selfcheck@example.invalid' }); ok('two logins cannot share one email', dup && !!x._id); }
  console.log(`\nOne write takes about ${one} ms${one > 150 ? ': the database is far from this computer. Put the server and the database in the same region for speed.' : '.'}`);
} catch (e) { ok('data layer', false, e.stack || e.message); await T.removeMany({}).catch(() => {}); }

console.log('\nWhat is loaded');
const n = async (c, f = {}) => (await col(c).count(f)).toLocaleString('en-IN'); const seeded = await getSetting('seeded');
console.log(`  clients ${await n('clients')} | accounts ${await n('accounts')} | families ${await n('households')} | team ${await n('employees')} | brokerage lines ${await n('brokerage_lines')}`);
console.log(seeded ? `  Seeded on ${String(seeded.at || seeded).slice(0, 16)}.` : '  Nothing seeded yet: run `npm run seed`.');
const admins = await col('users').find({ role: 'admin' }); const want = (process.env.ADMIN_EMAIL || 'admin@dicwealth.com').toLowerCase();
if (admins.length) ok(`exactly one admin (${want})`, admins.length === 1 && admins[0].email === want, admins.map((a) => a.email).join(', ')); else console.log('  The admin login is created the first time the server or the seed runs.');

console.log('\nSettings in .env');
const set = (k) => !!process.env[k]; const line = (name, keys, off) => console.log(`  ${keys.every(set) ? 'ON  ' : 'off '} ${name}${keys.every(set) ? '' : ` - ${off} (${keys.filter((k) => !set(k)).join(', ')})`}`);
ok('JWT_SECRET is set to your own long value', set('JWT_SECRET') && process.env.JWT_SECRET.length >= 32 && !/change-me/.test(process.env.JWT_SECRET));
ok('ENCRYPTION_KEY is set (it seals the credential vault; never change it later)', set('ENCRYPTION_KEY') && process.env.ENCRYPTION_KEY.length >= 32);
line('MongoDB', ['MONGODB_URI'], 'using the local file store'); line('WhatsApp', ['WA_PHONE_NUMBER_ID', 'WA_ACCESS_TOKEN', 'WA_APP_SECRET', 'WA_VERIFY_TOKEN'], 'messages stay in demo mode'); line('Email', ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'], 'emails stay in demo mode'); line('SMS', ['SMS_GATEWAY_URL'], 'no SMS fallback'); line('Voice', ['VOICE_GATEWAY_URL'], 'calls are logged, not placed'); line('Language model', ['GEMINI_API_KEY'], 'the rule brain answers'); line('KYC check', ['KYC_API_URL'], 'KYC status is entered by hand'); line('Order rail', ['ORDER_RAIL_URL'], 'confirmed orders are placed by hand');
const { readiness, nextSteps } = await import('../server/engines/readiness.js'); const GL = await readiness();
console.log(`\nGo-live: ${GL.working} of ${GL.total} features work on this installation (${GL.pct}%).`);
for (const s of nextSteps(GL).slice(0, 6)) console.log(`  next  ${s.label}: switches on ${s.unlocks} by itself, needed by ${s.neededBy}`);
if (GL.working < GL.total) console.log('  Every step, with how to do it: Library > Go-live progress.');
console.log(`\n${pass} passed, ${fail} failed`);
await closeDb(); process.exit(fail ? 1 : 0);

// The whole test suite on YOUR MongoDB, without touching your data.
//   npm run test:mongo
// It works in a scratch database named "<your database>_selftest" on the same server: seeds it from seed-data/,
// runs the engine tests and the API tests there, and drops it at the end. Allow about ten minutes on a cloud database.
import '../server/env.js';
import { spawnSync } from 'node:child_process';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI || '';
if (!uri || uri.startsWith('memory://')) { console.log('Set MONGODB_URI in .env first. (Without it, `npm test` runs the same tests on the local file store.)'); process.exit(1); }
let base = process.env.MONGODB_DB || ''; if (!base) { try { base = decodeURIComponent(new URL(uri.replace(/^mongodb(\+srv)?:/, 'http:')).pathname.slice(1)); } catch { base = ''; } }
const scratch = `${(base || 'wealth').replace(/_selftest$/, '')}_selftest`; const env = { ...process.env, MONGODB_DB: scratch };
console.log(`Scratch database: ${scratch} (your own data in "${base || 'the default database'}" is not touched)\n`);
const run = (label, args) => { console.log(`--- ${label}`); const r = spawnSync(process.execPath, args, { env, stdio: 'inherit' }); return r.status === 0; };
let good = false;
try { good = run('Seeding the scratch database', ['scripts/seed.mjs', '--fresh']) && run('Engine tests', ['scripts/test-engine.mjs']) && run('API tests', ['scripts/test-api.mjs']); }
finally { const c = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 }); try { await c.connect(); await c.db(scratch).dropDatabase(); console.log(`\nScratch database ${scratch} removed.`); } catch (e) { console.log(`\nCould not remove ${scratch}: ${e.message}. You can drop it by hand.`); } await c.close().catch(() => {}); }
console.log(good ? '\nAll tests passed on your MongoDB.' : '\nA test failed on your MongoDB. The lines marked FAIL above say which.');
process.exit(good ? 0 : 1);

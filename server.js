// One process: the API (Express), the scheduler, and the web app (Next.js).
import './server/env.js';
import express from 'express';
import { initDb, dbMode, closeDb } from './server/db.js';
import { ensureAdmin, PROXIES } from './server/auth.js';
import { ensureDefaults } from './server/setup.js';
import { api } from './server/api.js';
import { panelPages } from './server/panel.js';
import { startScheduler } from './server/engines/automation.js';

const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT || 3000);
// A database across the internet can drop a connection now and then: start-up tries again instead of stopping, and says
// plainly what to check when it cannot reach the database at all.
const netError = (e) => /Network|PoolCleared|ServerSelection|timed out|timeout|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|querySrv|ETIMEDOUT|interrupted/i.test(`${e?.name || ''} ${e?.message || ''}`);
for (let i = 1; ; i++) {
  try { await initDb({ preload: true }); await ensureDefaults(); await ensureAdmin(); break; }
  catch (e) {
    const net = netError(e); await closeDb().catch(() => {});
    if (!net || i >= 6) { console.error(`\nThe server could not start: ${e.message}`); if (net) console.error('MongoDB did not answer. Check the internet connection, and in MongoDB Atlas > Network Access that this computer\'s IP address is allowed. Then run npm start again.'); process.exit(1); }
    console.warn(`MongoDB did not answer (${e.message}). Trying again in ${i * 5} seconds (attempt ${i + 1} of 6)…`); await new Promise((r) => setTimeout(r, i * 5000));
  }
}
// A failure in background work (a scheduled job, a dropped connection) is written to the log; the server keeps running.
process.on('unhandledRejection', (e) => { console.error(`Background error (the server keeps running): ${e?.message || e}`); });
const server = express(); server.disable('x-powered-by'); server.set('trust proxy', PROXIES);
server.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'same-origin'); if (String(process.env.APP_URL || '').startsWith('https')) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains'); res.setHeader('Permissions-Policy', 'geolocation=(self), microphone=(self), camera=(self)'); next(); });
server.use('/api', api);
server.use(panelPages); // staff get their dashboard; the admin and the public pages pass through
if (process.env.API_ONLY !== '1') {
  const next = (await import('next')).default; const app = next({ dev }); const handle = app.getRequestHandler(); await app.prepare();
  server.use((req, res) => handle(req, res));
}
server.listen(port, () => { console.log(`DIC Wealth is running on http://localhost:${port}  (${dbMode() === 'mongo' ? 'MongoDB' : 'local file store: set MONGODB_URI in .env'})`); });
startScheduler();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { try { await closeDb(); } finally { process.exit(0); } }); // write anything pending before stopping

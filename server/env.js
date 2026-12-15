// Loads .env (if present) into process.env without any dependency. Existing variables win.
import fs from 'node:fs';
import path from 'node:path';
export function loadEnv(file = '.env') {
  const p = path.resolve(file);
  if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i); if (!m || line.trim().startsWith('#')) continue;
    let v = m[2]; if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  if (!process.env.TZ) process.env.TZ = 'Asia/Kolkata';
}
loadEnv();

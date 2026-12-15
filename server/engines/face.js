// Face matching at check-in. The face is read on this server (no outside service): a 128-number description of the
// face in the photo on the employee record is kept encrypted, and each check-in selfie is compared with it.
// Distance below 0.5: the same person; 0.5 to 0.6: unsure; above 0.6: a different person (the library's usual scale).
import { Worker } from 'node:worker_threads';
import { seal, unseal } from './vault.js';

let worker = null; let ready = null; let seq = 0; const waiting = new Map();
function start() {
  if (ready) return ready;
  worker = new Worker(new URL('./face-worker.js', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 768 } });
  ready = new Promise((ok, no) => { const t = setTimeout(() => no(new Error('The face model did not start')), 60000); worker.once('message', (m) => { clearTimeout(t); if (m.ready) ok(true); }); worker.once('error', (e) => { clearTimeout(t); no(e); }); });
  worker.on('message', (m) => { if (m.id == null) return; const w = waiting.get(m.id); if (w) { waiting.delete(m.id); clearTimeout(w.t); m.error ? w.no(new Error(m.error)) : w.ok(m); } });
  worker.on('error', (e) => { for (const w of waiting.values()) w.no(e); waiting.clear(); ready = null; worker = null; });
  worker.on('exit', () => { ready = null; worker = null; });
  worker.unref(); return ready;
}
export async function readFace(buf) {
  const sharp = (await import('sharp')).default; const { data, info } = await sharp(buf, { failOn: 'none' }).rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  await start(); const id = ++seq;
  return new Promise((ok, no) => { const t = setTimeout(() => { waiting.delete(id); no(new Error('Reading the face took too long')); }, 30000); waiting.set(id, { ok, no, t }); worker.postMessage({ id, raw: data, width: info.width, height: info.height }); });
}
export const distance = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));
export function decide(ref, got) {
  if (!got) return { result: 'No face', distance: null };
  if (!ref) return { result: 'No reference photo', distance: null };
  const d = Math.round(distance(ref, got) * 1000) / 1000; return { result: d <= 0.5 ? 'Match' : d <= 0.6 ? 'Unsure' : 'No match', distance: d };
}
export const sealFace = (descriptor) => seal(JSON.stringify(descriptor));
export const openFace = (sealed) => { try { const v = JSON.parse(unseal(sealed) || 'null'); return Array.isArray(v) && v.length === 128 ? v : null; } catch { return null; } };
export function stopFace() { try { worker?.terminate(); } catch { /* already gone */ } worker = null; ready = null; }

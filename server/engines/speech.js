// Speech files made on this server: the lesson podcast saved as audio. With the model key, Gemini's speech model
// reads it in a natural voice; otherwise the eSpeak NG program (free, offline, English, Hindi and Bengali) does, if it
// is installed on the server (the Dockerfile installs it; on a Mac: brew install espeak-ng ffmpeg).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = (cmd, args, input) => new Promise((ok, no) => { const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }); let err = ''; p.stderr.on('data', (d) => { err += d; }); p.on('error', no); p.on('close', (code) => (code === 0 ? ok() : no(new Error(err.slice(0, 200) || `${cmd} stopped`)))); if (input != null) p.stdin.end(input); else p.stdin.end(); });
const has = async (cmd) => { try { await run(cmd, ['--version']); return true; } catch { try { await run(cmd, ['-version']); return true; } catch { return false; } } };
const VOICE = { en: 'en-gb', hi: 'hi', bn: 'bn' };
const wav = (pcm, rate = 24000) => { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40); return Buffer.concat([h, pcm]); };
async function toMp3(wavBuf) { const ff = process.env.FFMPEG_BIN || 'ffmpeg'; if (!(await has(ff))) return { data: wavBuf, mime: 'audio/wav', ext: 'wav' }; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-')); try { fs.writeFileSync(path.join(dir, 'in.wav'), wavBuf); await run(ff, ['-loglevel', 'error', '-y', '-i', path.join(dir, 'in.wav'), '-ac', '1', '-b:a', '64k', path.join(dir, 'out.mp3')]); return { data: fs.readFileSync(path.join(dir, 'out.mp3')), mime: 'audio/mpeg', ext: 'mp3' }; } finally { fs.rmSync(dir, { recursive: true, force: true }); } }
async function viaGemini(text, lang) {
  const key = process.env.GEMINI_API_KEY; if (!key) return null; const base = process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com';
  const list = await (await fetch(`${base}/v1beta/models?pageSize=200&key=${key}`, { signal: AbortSignal.timeout(15000) })).json().catch(() => ({})); const model = process.env.GEMINI_TTS_MODEL || (list.models || []).map((m) => String(m.name).replace(/^models\//, '')).filter((n) => /tts/.test(n)).sort().reverse()[0]; if (!model) return null;
  const res = await fetch(`${base}/v1beta/models/${model}:generateContent?key=${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000), body: JSON.stringify({ contents: [{ parts: [{ text: `Read this ${lang === 'hi' ? 'in Hindi' : lang === 'bn' ? 'in Bengali' : 'in Indian English'}, warmly and clearly:\n\n${text}` }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.GEMINI_TTS_VOICE || 'Kore' } } } } }) });
  const j = await res.json().catch(() => ({})); const part = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data || p.inline_data?.data); const d = part?.inlineData || part?.inline_data; if (!res.ok || !d?.data) return null;
  const raw = Buffer.from(d.data, 'base64'); const rate = Number(String(d.mimeType || d.mime_type || '').match(/rate=(\d+)/)?.[1]) || 24000; return { ...(await toMp3(/^RIFF/.test(raw.subarray(0, 4).toString()) ? raw : wav(raw, rate))), via: `Gemini speech (${model})` };
}
async function viaEspeak(text, lang) {
  const bin = process.env.ESPEAK_BIN || 'espeak-ng'; if (!(await has(bin))) return null; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-'));
  try { const out = path.join(dir, 'out.wav'); await run(bin, ['-v', VOICE[lang] || 'en-gb', '-s', lang === 'en' ? '155' : '140', '-p', '45', '-w', out, '--stdin'], String(text).slice(0, 20000)); return { ...(await toMp3(fs.readFileSync(out))), via: 'eSpeak NG on this server' }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export async function speak(text, lang = 'en') {
  const t = String(text || '').trim(); if (!t) throw new Error('There is no script to read');
  const g = await viaGemini(t, lang).catch(() => null); if (g) return g;
  const e = await viaEspeak(t, lang); if (e) return e;
  throw new Error('No speech engine on this server. Install eSpeak NG (the Dockerfile does; on a Mac: brew install espeak-ng ffmpeg) or set the model key. The app still reads the script aloud in the browser.');
}
export { wav };

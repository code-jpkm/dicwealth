// How outside files get in without anyone uploading them, and how documents are read without a language model:
// the firm's mailbox (IMAP), files published at an address (scheduled pull), text from PDFs and text from photos.
import path from 'node:path';
import { createRequire } from 'node:module';
import { col, getSetting, setSetting } from '../db.js';
import { importFile } from './importers.js';
import { notify } from './comms.js';
import { seal, unseal } from './vault.js';
import { now } from '../../shared/util.js';

export const DATA_FILE = /\.(xlsx|xls|csv|txt|tsv|dbf|zip)$/i;
const require = createRequire(import.meta.url);

// ---- one file, from wherever it came: loaded, and anything odd reaches the admin
export async function takeFile(name, data, by) {
  const r = await importFile(Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64'), name, { name: by }); const rep = r.files.flatMap((f) => f.report || []);
  const bad = rep.filter((x) => x.status === 'Rejected'); const odd = rep.filter((x) => x.status === 'Not recognised');
  if (bad.length || odd.length) await notify('admin', { kind: 'escalation', title: `A file that arrived by itself needs a look: ${name}`, body: [...bad.map((x) => `${x.sheet}: ${x.note}`), ...odd.map((x) => `${x.sheet}: columns not recognised`)].join('; ').slice(0, 600), link: '/data/upload' });
  if (r.files.some((f) => f.identity)) { const { recomputeAll } = await import('./insight.js'); await recomputeAll(); }
  const src = await col('data_sources').findOne({ name: by }); if (src) await col('data_sources').update(src._id, { lastRun: now(), lastResult: `${name}: ${rep.filter((x) => x.status === 'Loaded').length} loaded`, status: bad.length ? 'Failing' : 'Connected' });
  return { file: name, sheets: rep.length, loaded: rep.filter((x) => x.status === 'Loaded').length, rejected: bad.length, unknown: odd.length };
}

// ---- the firm's mailbox: registrar and broker mails are opened and their attachments loaded
export async function mailboxConfig() {
  const s = (await getSetting('mailbox')) || {}; const e = process.env;
  const c = { host: e.IMAP_HOST || s.host, port: Number(e.IMAP_PORT || s.port || 993), secure: String(e.IMAP_SECURE ?? s.secure ?? 'true') !== 'false', user: e.IMAP_USER || s.user, pass: e.IMAP_PASS || (s.pass ? unseal(s.pass) : ''), folder: e.IMAP_FOLDER || s.folder || 'INBOX', from: String(e.IMAP_FROM || s.from || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean), tlsCheck: String(e.IMAP_TLS_CHECK ?? 'true') !== 'false' };
  return c.host && c.user && c.pass ? c : null;
}
export async function saveMailbox({ host, port, secure, user, pass, folder, from }, by) { const old = (await getSetting('mailbox')) || {}; await setSetting('mailbox', { host: String(host || '').trim(), port: Number(port) || 993, secure: secure !== false && secure !== 'false', user: String(user || '').trim(), pass: pass ? seal(String(pass)) : old.pass || '', folder: String(folder || 'INBOX').trim(), from: String(from || '').trim(), by, at: now() }); }
export async function pollMailbox({ max = 40 } = {}) {
  const cfg = await mailboxConfig(); if (!cfg) return 'Mailbox not set up';
  const { ImapFlow } = await import('imapflow'); const { simpleParser } = await import('mailparser');
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 60000, ...(cfg.secure ? {} : { doSTARTTLS: undefined }), tls: { rejectUnauthorized: cfg.tlsCheck } });
  const out = { mails: 0, files: 0, loaded: 0, skipped: 0 }; const state = (await getSetting('mailbox_state')) || {};
  await client.connect(); const lock = await client.getMailboxLock(cfg.folder);
  try {
    const box = client.mailbox; if (state.validity && String(state.validity) !== String(box.uidValidity)) state.lastUid = 0; state.validity = String(box.uidValidity);
    const all = (await client.search({ all: true }, { uid: true })) || []; const fresh = all.filter((u) => u > (state.lastUid || 0)).sort((a, b) => a - b).slice(0, max);
    for (const uid of fresh) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true }); const mail = await simpleParser(msg.source); out.mails++; state.lastUid = uid;
      const sender = String(mail.from?.value?.[0]?.address || '').toLowerCase(); if (cfg.from.length && !cfg.from.some((f) => sender.endsWith(f))) { out.skipped++; continue; }
      for (const a of mail.attachments || []) { if (!DATA_FILE.test(a.filename || '')) continue; out.files++; try { const r = await takeFile(a.filename, a.content, 'Mailbox reader'); out.loaded += r.loaded; } catch (e) { await notify('admin', { kind: 'escalation', title: `A mailbox file could not be opened: ${a.filename}`, body: String(e.message || e), link: '/data/upload' }); } }
    }
  } finally { lock.release(); await client.logout().catch(() => {}); await setSetting('mailbox_state', { ...state, at: now() }); }
  const src = await col('data_sources').findOne({ name: 'Mailbox reader' }); if (src) await col('data_sources').update(src._id, { lastRun: now(), lastResult: `${out.mails} mails, ${out.files} files`, status: 'Connected' });
  return `${out.mails} new mails, ${out.files} files, ${out.loaded} sheets loaded${out.skipped ? `, ${out.skipped} from other senders left alone` : ''}`;
}

// ---- files published at an address (a broker's or registrar's scheduled export): fetched on their schedule
const EVERY = { 'Several times a day': 4 * 3600e3, Daily: 20 * 3600e3, Weekly: 6.5 * 864e5, Monthly: 27 * 864e5 };
export async function pullSources({ force = '' } = {}) {
  const list = (await col('data_sources').find({})).filter((s) => s.config?.url && s.status !== 'Paused' && (force ? s._id === force : true)); const done = [];
  for (const s of list) {
    if (!force && s.lastRun && Date.now() - Date.parse(s.lastRun) < (EVERY[s.schedule] || EVERY.Daily)) continue;
    try {
      const head = s.config.header ? unseal(s.config.header) : ''; const [hk, ...hv] = head.split(':'); const res = await fetch(s.config.url, { headers: head ? { [hk.trim()]: hv.join(':').trim() } : {}, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`The address answered ${res.status}`); const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > 60 * 1024 * 1024) throw new Error('The file is larger than 60 MB');
      const cd = res.headers.get('content-disposition') || ''; let name = (cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || decodeURIComponent(new URL(s.config.url).pathname.split('/').pop() || 'download.csv'); if (!DATA_FILE.test(name)) name += /zip/.test(res.headers.get('content-type') || '') ? '.zip' : '.csv';
      const r = await takeFile(name, buf, s.name); done.push(`${s.name}: ${r.loaded} loaded`);
    } catch (e) { await col('data_sources').update(s._id, { lastRun: now(), lastResult: String(e.message || e).slice(0, 200), status: 'Failed' }); await notify('admin', { kind: 'escalation', title: `Scheduled download failed: ${s.name}`, body: String(e.message || e), link: '/data/data_sources' }); done.push(`${s.name}: failed`); }
  }
  return done.length ? done.join('; ') : 'Nothing due';
}

// ---- text from a PDF, line by line as printed (statements and forms are read from this)
export async function pdfLines(buf, password = '') {
  const { getDocumentProxy } = await import('unpdf'); let pdf;
  try { pdf = await getDocumentProxy(new Uint8Array(buf), password ? { password } : {}); }
  catch (e) { if (/password/i.test(String(e?.name || '') + String(e?.message || ''))) throw new Error(password ? 'The password did not open this PDF' : 'This PDF is locked: give its password'); throw new Error('This file could not be read as a PDF'); }
  const pages = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 120); i++) {
    const page = await pdf.getPage(i); const tc = await page.getTextContent(); const rows = [];
    for (const it of tc.items) { if (!it.str || !it.str.trim()) continue; const x = it.transform[4]; const y = it.transform[5]; let row = rows.find((r) => Math.abs(r.y - y) <= 2.2); if (!row) rows.push((row = { y, items: [] })); row.items.push({ x, w: it.width || it.str.length * 4, s: it.str }); }
    rows.sort((a, b) => b.y - a.y); pages.push(rows.map((r) => { r.items.sort((a, b) => a.x - b.x); let line = ''; let end = null; for (const it of r.items) { if (end != null) { const gap = it.x - end; line += gap > 14 ? '   ' : gap > 1.5 ? ' ' : ''; } line += it.s; end = it.x + it.w; } return line.replace(/\s+$/, ''); }));
  }
  await pdf.destroy?.(); return pages;
}
export const pdfText = async (buf, password) => (await pdfLines(buf, password)).map((p) => p.join('\n')).join('\n\f\n');

// ---- text from a photo or a scanned page, on this server (English; Hindi and Bengali need the model key)
let ocrBusy = Promise.resolve();
export async function ocrImage(buf, { timeout = 90000 } = {}) {
  const job = ocrBusy.then(async () => {
    const sharp = (await import('sharp')).default; const img = await sharp(buf, { failOn: 'none' }).rotate().resize({ width: 2000, height: 2600, fit: 'inside', withoutEnlargement: true }).grayscale().normalize().png().toBuffer();
    const { createWorker } = await import('tesseract.js'); const data = require('@tesseract.js-data/eng'); const worker = await createWorker('eng', 1, { langPath: path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0'), gzip: data.gzip !== false, cacheMethod: 'none' });
    let timer; try { const r = await Promise.race([worker.recognize(img), new Promise((_, no) => { timer = setTimeout(() => no(new Error('Reading the picture took too long')), timeout); })]); return { text: r.data.text || '', confidence: Math.round(r.data.confidence || 0) }; }
    finally { clearTimeout(timer); await worker.terminate().catch(() => {}); }
  });
  ocrBusy = job.catch(() => {}); return job; // one picture at a time: reading is heavy
}
// Any document to text: a PDF's own text, or the picture read on the server when the PDF is a scan.
export async function docText(buf, mime = '', password = '') {
  const isPdf = buf.subarray(0, 5).toString() === '%PDF-' || /pdf/i.test(mime);
  if (isPdf) { const t = await pdfText(buf, password); if (t.replace(/\s/g, '').length > 40) return { text: t, via: 'PDF text' }; return { text: '', via: 'scanned PDF', note: 'This PDF is a scanned picture with no text in it. Upload a photo of the page instead, or set the model key to read scans.' }; }
  if (/^image\//i.test(mime) || [0x89, 0xff, 0x52, 0x47].includes(buf[0])) { const r = await ocrImage(buf); return { text: r.text, via: 'picture', confidence: r.confidence }; }
  return { text: buf.toString('utf8'), via: 'text' };
}

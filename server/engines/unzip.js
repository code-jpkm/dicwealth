// Opens a zip archive in memory (the registrars mail their files zipped and locked with a password).
// Limits guard against an archive built to exhaust the server: few entries, and a hard cap on what comes out.
import { ZipReader, Uint8ArrayReader, configure } from '@zip.js/zip.js';

configure({ useWebWorkers: false });
const MAX_ENTRIES = 60; const MAX_BYTES = 400 * 1024 * 1024;

export async function unzip(buf, password) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(buf)), { password: password || undefined });
  try {
    const entries = (await reader.getEntries()).filter((e) => !e.directory);
    if (entries.length > MAX_ENTRIES) throw new Error(`This archive holds ${entries.length} files; the limit is ${MAX_ENTRIES}`);
    const out = []; let total = 0;
    for (const e of entries) {
      if (e.encrypted && !password) throw new Error('This archive is locked. Save the mailback password (Data > Uploader) and load it again.');
      const chunks = []; let size = 0;
      const sink = new WritableStream({ write(chunk) { size += chunk.length; total += chunk.length; if (total > MAX_BYTES) throw new Error('This archive unpacks to more than the uploader accepts'); chunks.push(Buffer.from(chunk)); } });
      try { await e.getData(sink); }
      catch (err) { throw new Error(/password|encrypt|signature/i.test(String(err.message)) ? 'The mailback password did not open this archive' : String(err.message || err)); }
      out.push({ name: String(e.filename).split('/').pop(), data: Buffer.concat(chunks, size) });
    }
    return out;
  } finally { await reader.close().catch(() => {}); }
}

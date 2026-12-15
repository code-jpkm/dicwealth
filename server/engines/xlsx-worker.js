// Reads one workbook inside a worker thread and hands back plain rows.
// A workbook is outside data. The spreadsheet library on npm has known weaknesses when it reads a file made to
// attack it, so the reading happens here, in its own JavaScript world, under a time limit: nothing a bad file
// does to this world can reach the server's, and a file that makes the reader spin is stopped.
import { parentPort, workerData } from 'node:worker_threads';
import xlsx from 'xlsx';

const buf = Buffer.from(workerData.buf);
// A zip (xlsx), an old Excel file and a dBase file announce themselves in their first bytes. Anything else is text
// (CSV or tab-separated), and text is kept exactly as written: a date like 12/11/2026 must not be guessed at here.
const binary = (buf[0] === 0x50 && buf[1] === 0x4b) || (buf[0] === 0xd0 && buf[1] === 0xcf) || [0x03, 0x83, 0x8b, 0x30, 0xf5].includes(buf[0]);
const wb = xlsx.read(buf, { type: 'buffer', cellDates: false, raw: !binary });
parentPort.postMessage(wb.SheetNames.map((name) => [String(name), xlsx.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' })]));

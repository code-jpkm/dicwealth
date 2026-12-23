// Helpers shared by server and browser. Plain JS only.
export const uid = (p = '') => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const now = () => new Date().toISOString();
export const today = () => isoDate(new Date());
export function isoDate(d) {
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
export const monthKey = (d) => String(d || today()).slice(0, 7);
export const num = (v) => {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/[₹,\s]/g, ''));
  return isFinite(n) ? n : 0;
};
export const round2 = (n) => Math.round((num(n) + Number.EPSILON) * 100) / 100;
export const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + num(f(x)), 0);
export const groupBy = (arr, f) => arr.reduce((m, x) => { const k = f(x); (m[k] = m[k] || []).push(x); return m; }, {});
export const uniq = (arr) => [...new Set(arr)];
export const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
export const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// Indian number formats
export function inr(n, opt = {}) {
  n = num(n);
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (opt.compact !== false) {
    if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(a >= 1e9 ? 1 : 2)} Cr`;
    if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
  }
  return `${sign}₹${a.toLocaleString('en-IN', { maximumFractionDigits: opt.dec ?? 0 })}`;
}
export const nfmt = (n, dec = 0) => num(n).toLocaleString('en-IN', { maximumFractionDigits: dec, minimumFractionDigits: dec });
export const pct = (n, dec = 1) => `${(num(n) * 100).toFixed(dec)}%`;
export function fmtDate(d, withTime) {
  if (!d) return '';
  const x = new Date(d);
  if (isNaN(x)) return String(d);
  const s = x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  return withTime ? `${s}, ${x.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : s;
}
export function ago(d) {
  if (!d) return '';
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(d);
}
export const initials = (name = '') => String(name).trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
export const titleCase = (s = '') => String(s).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
export const normName = (s = '') => String(s).toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
export const normPan = (s = '') => { const p = String(s || '').toUpperCase().replace(/\s/g, ''); return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p) ? p : ''; };
export const normMobile = (s = '') => { const d = String(s ?? '').replace(/\.0+$/, '').replace(/\D/g, ''); const m = d.length > 10 ? d.slice(-10) : d; return /^[6-9]\d{9}$/.test(m) ? m : ''; };
export const normEmail = (s = '') => { const e = String(s || '').trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : ''; };
export const maskMobile = (m) => (m ? `${String(m).slice(0, 2)}••••••${String(m).slice(-2)}` : '');
export const maskEmail = (e) => { if (!e) return ''; const [u, d] = String(e).split('@'); return `${u.slice(0, 2)}•••@${d || ''}`; };
export const maskPan = (p) => (p ? `${String(p).slice(0, 3)}••••${String(p).slice(-2)}` : '');
export const safeJson = (s, d = null) => { try { return JSON.parse(s); } catch { return d; } };
export const csvCell = (v) => { const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows, cols) => [cols.map((c) => csvCell(c.label || c.k)).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c.k])).join(','))].join('\n');
// Excel serial date -> ISO strings (no timezone shift: serials are wall-clock values)
export function serialToIso(n, withTime) {
  if (typeof n !== 'number' || !isFinite(n) || n < 1) return '';
  const ms = Math.round((n - 25569) * 864e5);
  const s = new Date(ms).toISOString();
  return withTime ? s.slice(0, 19) : s.slice(0, 10);
}
export function anyToIsoDate(v, withTime) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return serialToIso(v, withTime);
  if (v instanceof Date) return withTime ? v.toISOString().slice(0, 19) : isoDate(v);
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return withTime ? s.slice(0, 19).replace(' ', 'T') : s.slice(0, 10);
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return withTime && m[4] ? `${d}T${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}` : d;
  }
  const x = new Date(s);
  return isNaN(x) ? '' : (withTime ? x.toISOString().slice(0, 19) : isoDate(x));
}

// A link that opens a list already filtered: every count on a dashboard opens exactly the rows it counted.
export const listLink = (path, f) => `${path}?f=${encodeURIComponent(JSON.stringify(f))}`;
export const NONE = { $in: ['', null] }; // nobody assigned
export const monthsBack = (n, end = today().slice(0, 7)) => { const [y, m] = end.split('-').map(Number); return Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(y, m - n + i, 1)); return d.toISOString().slice(0, 7); }); };

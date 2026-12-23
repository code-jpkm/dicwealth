// Server-described screens. A tool returns { title, sub, widgets }; an action does one thing and says what happened.
import { col } from '../db.js';
import { ROLES } from '../../shared/roles.js';
export const TOOLS = {}; export const ACTIONS = {}; export const DASH = {};
export const tool = (key, fn) => { TOOLS[key] = fn; };
export const dash = (m, fn) => { DASH[m] = fn; };
export const act = (name, fn, roles) => { ACTIONS[name] = roles ? async (ctx, a) => { if (ctx.user.role !== 'admin' && !roles.includes(ctx.user.role)) throw Object.assign(new Error('Your role cannot do this'), { status: 403 }); return fn(ctx, a); } : fn; };
// row scope for the signed-in person
export const codesOf = (u) => ((u.scope || ROLES[u.role]?.scope) === 'all' ? null : (u.team || [u.code]));
export const own = (u, field = 'owners') => { const c = codesOf(u); return c ? { [field]: { $in: c } } : {}; };
export const isAll = (u) => !codesOf(u);
export const W = {
  stats: (items, o = {}) => ({ t: 'stats', items: items.filter(Boolean), ...o }),
  gauge: (title, value, max, o = {}) => ({ t: 'gauge', title, value, max, ...o }),
  bars: (title, data, o = {}) => ({ t: 'bars', title, data, ...o }),
  line: (title, series, o = {}) => ({ t: 'line', title, series, ...o }),
  donut: (title, data, o = {}) => ({ t: 'donut', title, data: data.filter((d) => d.value > 0), ...o }),
  table: (title, cols, rows, o = {}) => ({ t: 'table', title, cols, rows, ...o }),
  list: (title, items, o = {}) => ({ t: 'list', title, items, ...o }),
  kv: (title, rows, o = {}) => ({ t: 'kv', title, rows: rows.filter(Boolean), ...o }),
  note: (tone, title, text, o = {}) => ({ t: 'note', tone, title, text, ...o }),
  form: (title, fields, actName, o = {}) => ({ t: 'form', title, fields, act: actName, ...o }),
  steps: (title, items, o = {}) => ({ t: 'steps', title, items, ...o }),
  text: (title, text, o = {}) => ({ t: 'text', title, text, ...o }),
  acts: (title, items, o = {}) => ({ t: 'acts', title, items: items.filter(Boolean), ...o }),
  map: (title, points, o = {}) => ({ t: 'map', title, points, ...o }),
  cal: (title, events, o = {}) => ({ t: 'cal', title, events, ...o }),
  cards: (title, items, o = {}) => ({ t: 'cards', title, items, ...o }),
  sheet: (title, cols, rows, o = {}) => ({ t: 'sheet', title, cols, rows, ...o }), // an editable grid; edits go to o.act as { rows: [{ key, ...changed }] }
  months: (selected, o = {}) => ({ t: 'months', selected, ...o }),
  tree: (title, nodes, o = {}) => ({ t: 'tree', title, nodes, ...o }),
};
export const empName = async () => { const m = Object.fromEntries((await col('employees').find({})).map((e) => [e.code, e.name])); m.admin = 'Admin'; return (c) => m[c] || c || '-'; };
export const top = (arr, n, f) => [...arr].sort((a, b) => f(b) - f(a)).slice(0, n);
export const groupSum = (arr, keyFn, fields) => Object.values(arr.reduce((m, x) => { const k = keyFn(x) ?? ''; const r = (m[k] = m[k] || { key: k, count: 0, ...Object.fromEntries(Object.keys(fields).map((f) => [f, 0])) }); r.count++; for (const [f, fn] of Object.entries(fields)) r[f] += Number(fn(x)) || 0; return m; }, {}));

// What the live scenery shows: the weather and air where the person is (or at the office), the market's day, a
// festival if today is one, and for staff the book's own live numbers (people on duty light the office windows,
// SIPs going out today, the book's size). Sign-in pages get the office weather and the market only.
import { col, getSetting } from '../db.js';
import { getRules } from './incentive.js';
import { lookup, snapPoint } from './weather.js';
import { istParts } from '../../shared/market.js';
import { codesOf } from '../tools/reg.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const FLAG_DAYS = { '01-26': 'Republic Day', '08-15': 'Independence Day', '10-02': 'Gandhi Jayanti' };

let indexCache = { at: 0, value: null };
async function indexNow(name) {
  const url = process.env.INDEX_FEED_URL; if (!url) return null;
  if (Date.now() - indexCache.at < 5 * 60 * 1000) return indexCache.value;
  let value = null;
  try { const j = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json(); const pct = Number(j.changePct ?? j.change); const level = Number(j.level ?? j.last ?? j.value ?? j.close); value = Number.isFinite(pct) ? { name: String(j.name || name || 'Index').slice(0, 30), changePct: Math.round(pct * 100) / 100, level: Number.isFinite(level) ? level : null } : null; } catch { value = indexCache.value; }
  indexCache = { at: Date.now(), value }; return value;
}

async function festivalToday() {
  const t = istParts(); const md = t.key.slice(5);
  const fest = ((await getSetting('festivals')) || []).find((f) => f.md === md);
  if (fest) return { name: fest.name, kind: /diwali|deepavali|new year/i.test(fest.name) ? 'lights-fireworks' : 'lights' };
  if (FLAG_DAYS[md]) return { name: FLAG_DAYS[md], kind: 'flag' };
  return null;
}

async function base(point) {
  const R = await getRules(); const o = R.hr?.office || {}; const office = snapPoint(o.lat, o.lng) || { lat: 22.55, lon: 88.35 };
  const here = point ? snapPoint(point.lat, point.lon) : null; const at = here || office;
  const weather = await lookup(at).catch(() => null);
  const brand = (await getSetting('brand')) || {};
  return { at: new Date().toISOString(), brand: { name: brand.name || 'Wealth' }, office: { name: o.name || 'Head office', ...office }, point: at, place: here ? 'Near you' : (o.name || 'Head office'), weather, market: { cfg: { preOpen: R.market?.preOpen, open: R.market?.open, close: R.market?.close, holidays: R.market?.holidays || [] }, index: await indexNow(R.market?.index) }, festival: await festivalToday() };
}

const bookCache = new Map();
async function bookFor(user) {
  const codes = codesOf(user); const key = codes ? codes.join(',') : '*'; const hit = bookCache.get(key); if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;
  const t = istParts(); const scope = codes ? { owners: { $in: codes } } : {};
  const clients = await col('clients').find({ ...scope, aumTotal: { $gt: 0 } }, { fields: { aumTotal: 1, sipMonthly: 1 } });
  const sips = await col('sips').find({ status: 'Active', day: t.day, ...(codes ? { advisorId: { $in: codes } } : {}) }, { fields: { amount: 1, kind: 1 } });
  const att = await col('attendance').find({ date: t.key }, { fields: { in: 1, out: 1 } }); const staff = await col('employees').count({ status: 'Active', type: 'Employee' });
  const value = { all: !codes, aum: clients.reduce((a, c) => a + num(c.aumTotal), 0), clients: clients.length, sipBook: clients.reduce((a, c) => a + num(c.sipMonthly), 0), sipsToday: { count: sips.filter((s) => !s.kind || s.kind === 'SIP').length, amount: sips.reduce((a, s) => a + num(s.amount), 0) }, onDuty: att.filter((a) => a.in && !a.out).length, staff };
  bookCache.set(key, { at: Date.now(), value }); if (bookCache.size > 200) bookCache.delete(bookCache.keys().next().value);
  return value;
}

export async function sceneFor(user, point) { const s = await base(point); const tasks = user.code ? await col('tasks').count({ ownerId: user.code, status: { $in: ['Open', 'In progress'] }, due: { $lte: istParts().key } }) : 0; return { ...s, book: { ...(await bookFor(user)), tasksDue: tasks } }; }
export async function publicScene() { return base(null); }
export async function clientScene(point) { return base(point); }
export function clearSceneCache() { bookCache.clear(); indexCache = { at: 0, value: null }; }

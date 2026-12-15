// Live weather and air quality for the scenery (Open-Meteo: no key, no sign-up). The same reading as the firm's HRMS:
//  - Weather: current conditions plus the next hours, so the card can say "rain likely around 4 PM".
//  - Air: Copernicus CAMS via Open-Meteo, turned into India's National AQI (CPCB, 0-500): 24-hour means of PM2.5,
//    PM10, NO2 and SO2, 8-hour means of O3 and CO; the highest sub-index is the AQI.
// Answers are cached per ~5 km square (10 min weather, 30 min air); if Open-Meteo is slow or down, the last answer
// (up to 3 hours old) is used, and the answer says why there is none (nowError) so the browser can ask itself.
// The free API is for non-commercial use: for the firm's live site set OPEN_METEO_API_KEY (a paid plan), and the
// customer servers are used instead.
const KEY = () => process.env.OPEN_METEO_API_KEY || '';
const FORECAST_URL = () => process.env.OPEN_METEO_FORECAST_URL || (KEY() ? 'https://customer-api.open-meteo.com/v1/forecast' : 'https://api.open-meteo.com/v1/forecast');
const AIR_URL = () => process.env.OPEN_METEO_AIR_URL || (KEY() ? 'https://customer-air-quality-api.open-meteo.com/v1/air-quality' : 'https://air-quality-api.open-meteo.com/v1/air-quality');
const WEATHER_TTL = 10 * 60 * 1000; const AIR_TTL = 30 * 60 * 1000; const KEEP_STALE = 3 * 60 * 60 * 1000;
const RETRY_AFTER_FAIL = 60 * 1000; const RETRY_AFTER_LIMIT = 15 * 60 * 1000; const MAX_ENTRIES = 400; const GRID = 0.05;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v) => (num(v) === null ? null : Math.round(Number(v)));
const round1 = (v) => (num(v) === null ? null : Math.round(Number(v) * 10) / 10);

/** A point rounded to ~5 km, so no exact address is ever sent out or kept. */
export function snapPoint(lat, lon) {
  const la = num(lat); const lo = num(lon);
  if (la === null || lo === null || la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  const s = (v) => Number((Math.round(v / GRID) * GRID).toFixed(2));
  return { lat: s(la), lon: s(lo) };
}

import { readWeather, readAir } from '../../shared/weather.js';
export { readWeather, readAir, indiaAqi, CODES, AQI_CATEGORIES } from '../../shared/weather.js';

async function fetchJson(base, params) {
  const url = new URL(base); for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v)); if (KEY()) url.searchParams.set('apikey', KEY());
  let res; try { res = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { 'user-agent': 'DIC Wealth scenery' } }); } catch (e) { throw new Error(e?.name === 'TimeoutError' ? 'Open-Meteo did not answer in 7 s' : `Could not reach Open-Meteo (${e?.cause?.code || e?.message || 'network'})`); }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.error) { const err = new Error(`Open-Meteo ${res.status}${body?.reason ? `: ${body.reason}` : ''}`.slice(0, 160)); err.limited = res.status === 429 || /limit/i.test(body?.reason || ''); throw err; }
  return body;
}
const weatherCache = new Map(); const airCache = new Map();
function remember(map, key, entry) { map.delete(key); map.set(key, entry); for (const k of map.keys()) { if (map.size <= MAX_ENTRIES) break; map.delete(k); } }
function cached(map, key, ttl, load) {
  const now = Date.now(); const hit = map.get(key);
  const staleOrError = (e) => (e?.value && now - e.at < KEEP_STALE ? { value: e.value, at: e.at, stale: true, error: e.error } : { value: null, error: e?.error || 'no answer yet' });
  if (hit?.value && now - hit.at < ttl) return Promise.resolve({ value: hit.value, at: hit.at });
  if (hit?.pending) return hit.pending;
  if (hit?.failedAt && now - hit.failedAt < (hit.wait || RETRY_AFTER_FAIL)) return Promise.resolve(staleOrError(hit));
  const pending = load().then((value) => { if (!value) throw new Error('Open-Meteo sent an answer without the values'); remember(map, key, { value, at: Date.now() }); return { value, at: Date.now() }; })
    .catch((error) => { const old = map.get(key) || {}; const entry = { value: old.value, at: old.at, failedAt: Date.now(), wait: error.limited ? RETRY_AFTER_LIMIT : RETRY_AFTER_FAIL, error: error.message }; remember(map, key, entry); if (process.env.NODE_ENV !== 'test') console.warn(`[weather] ${key}: ${error.message}`); return staleOrError(entry); });
  remember(map, key, { ...(hit || {}), pending }); return pending;
}

/** Weather + air for a point: { at, point, now, air, nowError?, airError? }, or null when neither is there. */
export async function lookup(point) {
  const p = snapPoint(point?.lat, point?.lon); if (!p) return null; const key = `${p.lat},${p.lon}`;
  const [w, a] = await Promise.all([
    cached(weatherCache, key, WEATHER_TTL, async () => readWeather(await fetchJson(FORECAST_URL(), { latitude: p.lat, longitude: p.lon, current: 'temperature_2m,apparent_temperature,relative_humidity_2m,is_day,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m', hourly: 'precipitation_probability,precipitation', daily: 'temperature_2m_max,temperature_2m_min', forecast_days: 2, timezone: 'auto' }))),
    cached(airCache, key, AIR_TTL, async () => readAir(await fetchJson(AIR_URL(), { latitude: p.lat, longitude: p.lon, current: 'pm2_5,pm10', hourly: 'pm2_5,pm10,nitrogen_dioxide,sulphur_dioxide,ozone,carbon_monoxide', past_days: 1, forecast_days: 1 }))),
  ]);
  if (!w?.value && !a?.value) return { at: new Date().toISOString(), point: p, now: null, air: null, nowError: w?.error || 'unavailable', airError: a?.error || 'unavailable' };
  return { at: new Date(w?.value ? w.at : a.at).toISOString(), stale: Boolean(w?.stale), point: p, now: w?.value || null, air: a?.value || null, ...(w?.value ? {} : { nowError: w?.error || 'unavailable' }), ...(a?.value ? {} : { airError: a?.error || 'unavailable' }) };
}
export function clearWeatherCache() { weatherCache.clear(); airCache.clear(); }

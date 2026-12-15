// The live side of the scenery: weather and air, the market's day, a festival, and (for staff) the book's own live
// numbers. One shared answer per kind of page, kept in this browser so the next page opens with the right sky at
// once, refreshed every 10 minutes while the page is visible. Location: only when the person has already allowed it
// (staff usually have, for check-in), rounded to ~5 km; otherwise the office. "Use my location" asks.
// If the server could not get the forecast (cloud hosts share an address that Open-Meteo sometimes limits), this
// browser asks Open-Meteo itself for the same rounded spot.
// Previews in the address bar: ?sceneAt=18:40  ?sceneWeather=rain (clear, partly, cloudy, fog, drizzle, rain, heavy,
// storm, snow)  ?sceneAqi=320  ?sceneFest=lights|fireworks|flag
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../kit.jsx';
import { readWeather } from '../../shared/weather.js';

const FRESH_MS = 10 * 60 * 1000; const KEEP_MS = 3 * 60 * 60 * 1000; const GRID = 0.05;
const hasWindow = typeof window !== 'undefined';
const URLS = { staff: '/scene', client: '/portal/scene', public: '/public/scene' };
const saveKey = (mode) => `dw_scene_${mode}_v1`;
const read = (k) => { try { return window.localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };
const snap = (v) => Number((Math.round(v / GRID) * GRID).toFixed(2));

const stores = {};
function store(mode) {
  if (!stores[mode]) {
    let saved = null; if (hasWindow) { try { const s = JSON.parse(read(saveKey(mode)) || 'null'); if (s?.data && Date.now() - s.savedAt < KEEP_MS) saved = s; } catch { /* ignore */ } }
    stores[mode] = { state: { data: saved?.data || null, savedAt: saved?.savedAt || 0, loading: false, askable: false }, subs: new Set(), pending: null, useDevice: read(`dw_scene_here_${mode}`) === '1' };
  }
  return stores[mode];
}
const emit = (mode, patch) => { const s = store(mode); s.state = { ...s.state, ...patch }; s.subs.forEach((f) => f()); };

async function permission() { try { if (navigator.permissions?.query) return (await navigator.permissions.query({ name: 'geolocation' })).state; } catch { /* Safari before 16 */ } return 'unknown'; }
function devicePoint() {
  return new Promise((resolve) => { if (!navigator.geolocation) { resolve(null); return; } navigator.geolocation.getCurrentPosition((p) => resolve({ lat: snap(p.coords.latitude), lon: snap(p.coords.longitude) }), () => resolve(null), { enableHighAccuracy: false, maximumAge: 30 * 60 * 1000, timeout: 10000 }); });
}

async function forecastInBrowser(point) {
  if (!point || typeof fetch !== 'function') return null;
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  const q = { latitude: point.lat, longitude: point.lon, current: 'temperature_2m,apparent_temperature,relative_humidity_2m,is_day,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m', hourly: 'precipitation_probability,precipitation', daily: 'temperature_2m_max,temperature_2m_min', forecast_days: 2, timezone: 'auto' };
  for (const [k, v] of Object.entries(q)) url.searchParams.set(k, String(v));
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 8000);
  try { const res = await fetch(url.toString(), { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' }); const body = await res.json().catch(() => null); return res.ok && body && !body.error ? readWeather(body) : null; } catch { return null; } finally { clearTimeout(timer); }
}

/** Fetches when the saved answer is older than 10 minutes (or force). askLocation: "Use my location" was pressed. */
export function refreshScene(mode, { force = false, askLocation = false } = {}) {
  if (!hasWindow) return Promise.resolve(null); const s = store(mode); if (s.pending) return s.pending;
  const fresh = s.state.data && Date.now() - s.state.savedAt < (s.state.data.weather?.now ? FRESH_MS : 2 * 60 * 1000);
  if (!force && fresh) return Promise.resolve(s.state.data);
  s.pending = (async () => {
    emit(mode, { loading: true }); let point = null;
    if (mode !== 'public') {
      const perm = await permission();
      if (askLocation || (s.useDevice && perm === 'granted') || (mode === 'staff' && perm === 'granted')) point = await devicePoint();
      if (askLocation && point) { s.useDevice = true; write(`dw_scene_here_${mode}`, '1'); }
      emit(mode, { askable: !point && perm !== 'denied' && Boolean(navigator.geolocation) });
    }
    let data = null;
    try { data = await api(`${URLS[mode]}${point ? `?lat=${point.lat}&lon=${point.lon}` : ''}`, { quiet: true }); } catch { data = null; }
    if (data && !data.weather?.now) { const p = data.weather?.point || data.point || point; const now = await forecastInBrowser(p); if (now) data = { ...data, weather: { ...(data.weather || {}), point: p, now, at: new Date().toISOString(), nowFrom: 'browser' } }; }
    if (data) { write(saveKey(mode), JSON.stringify({ data, savedAt: Date.now() })); emit(mode, { data, savedAt: Date.now(), loading: false }); } else emit(mode, { loading: false });
    s.pending = null; return data;
  })();
  return s.pending;
}

// ---------------------------------------------------------------- previews (?sceneWeather=…, ?sceneAqi=…, ?sceneFest=…)
const PREVIEWS = {
  clear: { code: 0, kind: 'clear', level: 0, label: 'Clear sky', cloud: 5, temp: 27, feels: 29, humidity: 55, wind: 8 },
  partly: { code: 2, kind: 'partly', level: 0.5, label: 'Partly cloudy', cloud: 45, temp: 28, feels: 31, humidity: 62, wind: 10 },
  cloudy: { code: 3, kind: 'cloudy', level: 0.9, label: 'Overcast', cloud: 100, temp: 25, feels: 27, humidity: 78, wind: 12 },
  fog: { code: 45, kind: 'fog', level: 0.7, label: 'Fog', cloud: 90, temp: 18, feels: 18, humidity: 97, wind: 3 },
  drizzle: { code: 53, kind: 'drizzle', level: 0.45, label: 'Drizzle', cloud: 100, temp: 24, feels: 26, humidity: 92, wind: 9, precip: 0.3 },
  rain: { code: 63, kind: 'rain', level: 0.65, label: 'Rain', cloud: 100, temp: 24, feels: 26, humidity: 94, wind: 16, precip: 2.4 },
  heavy: { code: 65, kind: 'rain', level: 1, label: 'Heavy rain', cloud: 100, temp: 23, feels: 25, humidity: 97, wind: 24, precip: 8 },
  storm: { code: 95, kind: 'storm', level: 0.85, label: 'Thunderstorm', cloud: 100, temp: 23, feels: 25, humidity: 96, wind: 32, precip: 9 },
  snow: { code: 73, kind: 'snow', level: 0.6, label: 'Snow', cloud: 100, temp: -2, feels: -6, humidity: 90, wind: 10 },
};
export const AQI_CATS = [
  { max: 50, key: 'good', label: 'Good', note: 'The air is clean. Enjoy being outside.' },
  { max: 100, key: 'satisfactory', label: 'Satisfactory', note: 'Fine for most people. Very sensitive people may feel it a little.' },
  { max: 200, key: 'moderate', label: 'Moderate', note: 'People with asthma or heart or lung problems may feel uncomfortable.' },
  { max: 300, key: 'poor', label: 'Poor', note: 'Most people feel uncomfortable after a long time outside.' },
  { max: 400, key: 'very-poor', label: 'Very poor', note: 'Long time outside can cause breathing problems. Wear a mask.' },
  { max: Infinity, key: 'severe', label: 'Severe', note: 'Harmful even for healthy people. Stay indoors if you can.' },
];
export const aqiCategory = (aqi) => AQI_CATS.find((c) => aqi <= c.max) || AQI_CATS[AQI_CATS.length - 1];
export const AQI_COLORS = { good: '#2E9E4F', satisfactory: '#86BC42', moderate: '#E3B505', poor: '#EE8A1B', 'very-poor': '#DC3A2F', severe: '#9C1D33' };

function withPreview(data) {
  if (!hasWindow) return data; let q; try { q = new URLSearchParams(window.location.search); } catch { return data; }
  const kind = q.get('sceneWeather'); const aqi = q.get('sceneAqi'); const fest = q.get('sceneFest'); if (!kind && !aqi && !fest && !q.get('sceneAt')) return data; if (!data && !kind && !aqi && !fest) return data;
  const base = data || { office: { name: 'Head office', lat: 23.5, lon: 87.3 }, place: 'Preview', market: { cfg: {} }, weather: null };
  const w = { ...(base.weather || { at: new Date().toISOString() }) };
  const at = String(q.get('sceneAt') || '').match(/^(\d{1,2}):?(\d{2})$/); const pm = at ? (Number(at[1]) % 24) * 60 + Number(at[2]) : null;
  if (w.now && pm !== null) w.now = { ...w.now, isDay: pm >= 360 && pm < 1050, rainAt: null, dryAt: null };
  if (PREVIEWS[kind]) w.now = { ...(w.now || {}), ...PREVIEWS[kind], isDay: pm !== null ? pm >= 360 && pm < 1050 : w.now?.isDay ?? true, rainChance: ['rain', 'heavy', 'storm', 'drizzle'].includes(kind) ? 90 : 10, rainAt: null, dryAt: null };
  if (aqi !== null && Number.isFinite(Number(aqi))) { const v = Math.max(0, Math.min(500, Math.round(Number(aqi)))); const c = aqiCategory(v); w.air = { aqi: v, key: c.key, label: c.label, note: c.note, main: 'PM2.5', scale: 'India (CPCB)', pm25: Math.round(v * 0.6), pm10: Math.round(v * 1.1) }; }
  const festival = fest ? { name: fest === 'flag' ? 'Independence Day' : fest === 'fireworks' ? 'Diwali' : 'Festival', kind: fest === 'fireworks' ? 'lights-fireworks' : fest } : base.festival;
  return { ...base, weather: w, festival };
}

/** { data, loading, askable } shared by every scene of one kind on the page. mode: staff, client or public. */
export function useScene(mode = 'staff') {
  const s = store(mode);
  const snapState = useSyncExternalStore((f) => { s.subs.add(f); return () => s.subs.delete(f); }, () => s.state, () => s.state);
  useEffect(() => {
    if (mode === 'off') return undefined; refreshScene(mode);
    const tick = () => { if (!document.hidden) refreshScene(mode); }; const id = setInterval(tick, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', tick); return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [mode]);
  return { ...snapState, data: withPreview(snapState.data) };
}

// ---------------------------------------------------------------- words and icons
export function weatherIcon(now, night) {
  switch (now?.kind) {
    case 'partly': return night ? 'cmoon' : 'csun'; case 'cloudy': return 'cloud'; case 'fog': return 'fog'; case 'drizzle': case 'rain': return 'rain'; case 'storm': return 'storm'; case 'snow': return 'snow';
    default: return night ? 'moon' : 'sun';
  }
}
const istHour = (iso) => { try { return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).replace(':00', '').toUpperCase(); } catch { return ''; } };
/** One short, useful line for right now, for people who travel to clients. */
const ahead = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) && t > Date.now(); };
export function weatherTip(w) {
  const n0 = w?.now; const n = n0 ? { ...n0, rainAt: ahead(n0.rainAt) ? n0.rainAt : null, dryAt: ahead(n0.dryAt) ? n0.dryAt : null } : n0; const air = w?.air; const aqi = Number(air?.aqi);
  if (n?.kind === 'storm') return { icon: 'storm', text: 'Thunderstorm around. Move client visits to a call if you can.' };
  if (n?.kind === 'rain' && n.level >= 0.9) return { icon: 'umbrella', text: n.dryAt ? `Heavy rain. It should ease around ${istHour(n.dryAt)}.` : 'Heavy rain. Leave a little early for visits.' };
  if (aqi > 300) return { icon: 'haze', text: `Air is ${air.label.toLowerCase()}. Wear a mask outdoors.` };
  if (n?.kind === 'rain' || n?.kind === 'drizzle') return { icon: 'umbrella', text: n.dryAt ? `Rain outside. Should stop around ${istHour(n.dryAt)}.` : 'Rain outside. Keep an umbrella handy.' };
  if (n?.kind === 'fog') return { icon: 'fog', text: 'Foggy outside. Drive slowly with low beams on.' };
  if (n?.rainAt) return { icon: 'umbrella', text: `Rain likely around ${istHour(n.rainAt)}. Carry an umbrella to visits.` };
  if (aqi > 200) return { icon: 'haze', text: 'Air is poor. A mask helps if you are outside for long.' };
  if (Number(n?.feels) >= 38) return { icon: 'thermo', text: `Feels like ${n.feels}°C. Drink water between visits.` };
  if (Number(n?.feels) <= 12 && n?.feels != null) return { icon: 'thermo', text: 'Chilly out there. Wear something warm.' };
  if (Number(n?.wind) >= 35) return { icon: 'wind', text: `Windy: ${n.wind} km/h.` };
  if (n && (n.kind === 'clear' || n.kind === 'partly')) return { icon: n.isDay === false ? 'moon' : 'sun', text: n.isDay === false ? (n.kind === 'clear' ? 'A clear night outside.' : 'A calm night outside.') : 'Lovely weather for client visits.' };
  return null;
}
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const windFrom = (deg) => (Number.isFinite(Number(deg)) && deg !== null ? COMPASS[Math.round((((Number(deg) % 360) + 360) % 360) / 45) % 8] : '');
export function updatedAgo(iso) { const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)); if (!Number.isFinite(mins)) return ''; return mins < 2 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`; }

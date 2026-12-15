// The sky's maths for the live scenery: real sunrise and sunset for the office, colours that blend minute by minute
// between key moments of the day, and the weather laid over them. Idea and much of the maths from the firm's HRMS
// scenery; the colours here are the DIC Wealth blues with warm mornings and evenings.
import { istParts } from '../../shared/market.js';

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const hex2rgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgb2hex = (c) => `#${c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
export const mix = (a, b, t) => { const x = hex2rgb(a); const y = hex2rgb(b); return rgb2hex(x.map((v, i) => v + (y[i] - v) * t)); };
export const luminance = (h) => { const [r, g, b] = hex2rgb(h).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const f1 = (n) => Math.round(n * 10) / 10;
export function seeded(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }

// ---------------------------------------------------------------- clock
function forcedMinutes() {
  if (typeof window === 'undefined') return null;
  try { const m = String(new URLSearchParams(window.location.search).get('sceneAt') || '').match(/^(\d{1,2}):?(\d{2})$/); if (m) return (Number(m[1]) % 24) * 60 + Math.min(59, Number(m[2])); } catch { /* ignore */ }
  return null;
}
/** Minutes after midnight, India time (or the ?sceneAt= preview time). */
export function sceneMinutes(date = new Date()) { const f = forcedMinutes(); return f !== null ? f : istParts(date).min; }
export const previewing = () => forcedMinutes() !== null;

/** Sunrise, solar noon and sunset for the day at a place, in minutes after midnight India time. */
export function sunTimes(date = new Date(), site = { lat: 23.52, lng: 87.31 }) {
  const p = istParts(date); const dayOfYear = Math.round((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 1)) / 86400000) + 1;
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const lat = (site.lat * Math.PI) / 180;
  const cosH = (Math.cos((90.833 * Math.PI) / 180) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  const half = ((Math.acos(clamp(cosH, -1, 1)) * 180) / Math.PI) * 4; const noon = 720 - 4 * site.lng - eqTime + 330;
  return { rise: noon - half, noon, set: noon + half };
}
export function periodFor(m, t) {
  if (m >= t.rise - 75 && m < t.rise + 40) return 'dawn';
  if (m >= t.rise + 40 && m < 660) return 'morning';
  if (m >= 660 && m < 900) return 'midday';
  if (m >= 900 && m < t.set - 30) return 'afternoon';
  if (m >= t.set - 30 && m < t.set + 100) return 'evening';
  return 'night';
}
export const greetingAt = (m) => (m < 240 ? 'Good night' : m < 720 ? 'Good morning' : m < 1020 ? 'Good afternoon' : 'Good evening');
export const clockText = (m) => { const h = Math.floor(m / 60); const mm = String(m % 60).padStart(2, '0'); return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'AM' : 'PM'}`; };

// ---------------------------------------------------------------- colours
// sky: top -> horizon. far: the city across the river. mid: the bridge. near: the near bank. tower: the firm's office.
// water: river top -> bottom. 0-1 values fade things in (stars, city lights, fireflies, birds).
const PALETTES = {
  night: { sky: ['#060B1A', '#0B1430', '#13204A', '#1C2C5E'], glow: ['#C9D4F5', 0.22], far: '#16213F', mid: '#111A35', near: '#080E20', tower: '#0F1834', water: ['#0F1A3A', '#060B1B'], haze: ['#2A3B6E', 0.18], cloud: ['#22305A', 0.35], stars: 1, lights: 1, flies: 1, birds: 0 },
  dawn: { sky: ['#1D2A55', '#4E5C92', '#E8B49A', '#F6A77C'], glow: ['#FFD2B3', 0.9], far: '#5B6596', mid: '#3E4A7C', near: '#1E284F', tower: '#28346A', water: ['#C99A8C', '#33406C'], haze: ['#FBDCCB', 0.4], cloud: ['#FAD7C3', 0.8], stars: 0.25, lights: 0.8, flies: 0, birds: 1 },
  early: { sky: ['#7C8FC6', '#AEBBE3', '#F1DCCF', '#FCE3D2'], glow: ['#FFF4EA', 0.95], far: '#A8B3D6', mid: '#7F8BB8', near: '#414E81', tower: '#4E5C97', water: ['#DCD6E2', '#66739F'], haze: ['#FFF1E6', 0.5], cloud: ['#FFFFFF', 0.92], stars: 0, lights: 0.15, flies: 0, birds: 1 },
  morning: { sky: ['#5E7FD6', '#93AEEB', '#CFDDF7', '#EEF3FC'], glow: ['#FFFFFF', 0.9], far: '#B4C1E4', mid: '#8796C6', near: '#44528A', tower: '#5262A2', water: ['#C2D2F2', '#5A6DAC'], haze: ['#FFFFFF', 0.45], cloud: ['#FFFFFF', 1], stars: 0, lights: 0, flies: 0, birds: 1 },
  midday: { sky: ['#4C73D8', '#86A6EE', '#C6D7F7', '#EAF1FD'], glow: ['#FFFFFF', 1], far: '#B9C6E8', mid: '#8A9ACB', near: '#46558F', tower: '#5464A6', water: ['#B8CBF2', '#506CB4'], haze: ['#FFFFFF', 0.5], cloud: ['#FFFFFF', 1], stars: 0, lights: 0, flies: 0, birds: 0.5 },
  afternoon: { sky: ['#6683D2', '#9FB4E6', '#E0E3F0', '#FAEDE2'], glow: ['#FFF3E8', 0.9], far: '#ADB8DC', mid: '#8290BE', near: '#424F86', tower: '#4F5D9A', water: ['#CCCDE2', '#5868A4'], haze: ['#FFF2E8', 0.45], cloud: ['#FFFFFF', 0.95], stars: 0, lights: 0, flies: 0, birds: 1 },
  late: { sky: ['#4A5A9C', '#8C93C4', '#F3C9A8', '#F8B98C'], glow: ['#FFD0A8', 0.95], far: '#8790BE', mid: '#5E6899', near: '#2C3868', tower: '#36437C', water: ['#E6B69B', '#435088'], haze: ['#FDE3CF', 0.45], cloud: ['#FEEBDD', 0.85], stars: 0, lights: 0.3, flies: 0, birds: 1 },
  sunset: { sky: ['#1E2753', '#4F4F86', '#E58F5E', '#F47C3C'], glow: ['#FFB27F', 0.95], far: '#4D5285', mid: '#363C6B', near: '#191F44', tower: '#222A55', water: ['#D47B54', '#262B58'], haze: ['#F8B488', 0.32], cloud: ['#F9CBB0', 0.72], stars: 0.15, lights: 0.9, flies: 0.4, birds: 1 },
  dusk: { sky: ['#0B1230', '#17204A', '#2E3666', '#7A4A5C'], glow: ['#C9D4F5', 0.25], far: '#1E2650', mid: '#161E42', near: '#0B112C', tower: '#131A3C', water: ['#3C3660', '#0C1130'], haze: ['#4A4E80', 0.2], cloud: ['#2E3768', 0.14], stars: 0.75, lights: 1, flies: 1, birds: 0 },
};
function keysFor(t) { return [[0, 'night'], [t.rise - 80, 'night'], [t.rise - 12, 'dawn'], [t.rise + 50, 'early'], [t.rise + 170, 'morning'], [t.noon, 'midday'], [t.set - 150, 'afternoon'], [t.set - 60, 'late'], [t.set + 2, 'sunset'], [t.set + 45, 'dusk'], [t.set + 100, 'night'], [1440, 'night']]; }
function blend(a, b, t) { const out = {}; for (const key of Object.keys(a)) { const va = a[key]; const vb = b[key]; if (typeof va === 'number') out[key] = lerp(va, vb, t); else if (typeof va === 'string') out[key] = mix(va, vb, t); else out[key] = va.map((v, i) => (typeof v === 'number' ? lerp(v, vb[i], t) : mix(v, vb[i], t))); } return out; }
export function paletteAt(m, t) { const keys = keysFor(t); for (let i = 0; i < keys.length - 1; i += 1) { const [t0, a] = keys[i]; const [t1, b] = keys[i + 1]; if (m >= t0 && m <= t1) return blend(PALETTES[a], PALETTES[b], smooth(0, 1, (m - t0) / (t1 - t0 || 1))); } return PALETTES.night; }
/** 'dark' when white text reads better on the upper sky, otherwise 'light'. */
export function toneFor(pal) { const l = luminance(mix(pal.sky[0], pal.sky[1], 0.65)); return 1.05 / (l + 0.05) > (l + 0.05) / (luminance('#13204A') + 0.05) ? 'dark' : 'light'; }
export const nightness = (pal) => clamp(1 - luminance(pal.sky[1]) * 4.5, 0, 1);

// ---------------------------------------------------------------- weather over the colours
const STORM_DAY = ['#454E60', '#58627A', '#6D778E', '#838CA0']; const STORM_NIGHT = ['#090E18', '#0E1420', '#141B2A', '#1A2233'];
const greyOf = (h) => { const [r, g, b] = hex2rgb(h); const y = 0.299 * r + 0.587 * g + 0.114 * b; return rgb2hex([y * 0.97, y * 0.99, y * 1.05]); };
/** Greys and darkens the time-of-day colours for clouds, rain, fog and smog. */
export function weatherPalette(pal, L) {
  if (!L) return pal; const night = nightness(pal); const smogDay = L.smog * (1 - night * 0.75);
  const sky = pal.sky.map((c, i) => { let out = mix(c, greyOf(c), clamp(L.cover * 0.8 + L.fog * 0.3, 0, 0.92)); out = mix(out, mix(STORM_DAY[i], STORM_NIGHT[i], night), L.gloom * 0.72); if (smogDay > 0) out = mix(out, i >= 2 ? '#CBB896' : '#A8A291', smogDay * (i >= 2 ? 0.55 : 0.32)); return out; });
  const land = (c) => { let out = mix(c, greyOf(c), L.cover * 0.35 + L.fog * 0.2); out = mix(out, night > 0.5 ? '#0B111D' : '#283246', L.gloom * 0.3); if (L.fog) out = mix(out, mix('#C9D1DC', '#2E3A4D', night), L.fog * 0.28); return out; };
  const cloudTone = mix(mix('#A7B1C4', '#5C6880', clamp((L.gloom - 0.2) / 0.55, 0, 1)), '#232D40', night); const cloudy = L.cover > 0.25;
  return { ...pal, sky, glow: [mix(pal.glow[0], '#E6E9EF', L.cover * 0.6), pal.glow[1] * (1 - L.cover * 0.82) * (1 - L.smog * 0.35)], far: land(pal.far), mid: land(pal.mid), near: land(pal.near), tower: land(pal.tower), water: pal.water.map(land),
    haze: [mix(mix(pal.haze[0], mix('#D5DBE4', '#3A4660', night), Math.max(L.fog, L.cover * 0.5)), '#C9B48F', L.smog * 0.8), clamp(pal.haze[1] + L.fog * 0.4 + L.rain * 0.12 + L.smog * 0.35, 0, 0.95)],
    cloud: [cloudy ? mix(pal.cloud[0], cloudTone, clamp(L.cover * 0.9, 0, 0.92)) : pal.cloud[0], cloudy ? Math.max(pal.cloud[1], 0.62 + 0.38 * L.cover) : pal.cloud[1]],
    stars: pal.stars * (1 - L.cover) ** 2 * (1 - L.smog * 0.6), birds: pal.birds * clamp(1 - Math.max(L.rain * 1.8, L.snow * 1.8, L.fog, L.cover > 0.85 ? 0.55 : 0), 0, 1), flies: pal.flies * clamp(1 - Math.max(L.rain, L.snow, L.fog) * 2.2, 0, 1),
    lights: clamp(Math.max(pal.lights, L.gloom * 0.8), 0, 1) }; // dark and rainy: the city switches its lights on
}

/** Numbers for the scenery, all 0-1: cover, gloom, rain, snow, fog, smog (from the AQI), storm, and wind in km/h. */
export function weatherLook(w) {
  const now = w?.now; const aqi = Number(w?.air?.aqi); if (!now && !Number.isFinite(aqi)) return null;
  const level = clamp(Number(now?.level ?? 0.5), 0, 1); const cloudPct = Number.isFinite(Number(now?.cloud)) && now?.cloud !== null ? clamp(Number(now.cloud) / 100, 0, 1) : null;
  const L = { kind: now?.kind || 'clear', cover: 0, gloom: 0, rain: 0, snow: 0, fog: 0, smog: 0, storm: false, wind: clamp(Number(now?.wind) || 8, 0, 80), windDir: Number.isFinite(Number(now?.windDir)) && now?.windDir !== null ? Number(now.windDir) : NaN };
  switch (L.kind) {
    case 'partly': L.cover = 0.3 + 0.3 * (cloudPct ?? level); L.gloom = 0.06; break;
    case 'cloudy': L.cover = 0.8 + 0.2 * (cloudPct ?? 1); L.gloom = 0.3; break;
    case 'fog': L.cover = 0.7; L.gloom = 0.18; L.fog = 0.85; break;
    case 'drizzle': L.cover = 0.88; L.gloom = 0.36; L.rain = 0.22 + 0.2 * level; L.fog = 0.15; break;
    case 'rain': L.cover = 0.95; L.gloom = 0.42 + 0.24 * level; L.rain = 0.45 + 0.55 * level; L.fog = 0.1 + 0.2 * level; break;
    case 'storm': L.cover = 1; L.gloom = 0.74; L.rain = 0.85 + 0.15 * level; L.fog = 0.2; L.storm = true; break;
    case 'snow': L.cover = 0.9; L.gloom = 0.18; L.snow = 0.4 + 0.6 * level; L.fog = 0.15; break;
    default: L.cover = Math.min(0.22, (cloudPct ?? 0.05) * 0.4);
  }
  if (Number.isFinite(aqi)) { if (aqi > 400) L.smog = 0.7 + 0.15 * Math.min(1, (aqi - 400) / 100); else if (aqi > 300) L.smog = 0.52 + 0.18 * ((aqi - 300) / 100); else if (aqi > 200) L.smog = 0.32 + 0.2 * ((aqi - 200) / 100); else if (aqi > 100) L.smog = 0.1 + 0.2 * ((aqi - 100) / 100); }
  return L;
}

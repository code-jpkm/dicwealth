// Reading Open-Meteo's answers, shared by the server and the browser (the browser asks Open-Meteo itself when the
// server could not, which happens when a cloud host's shared address is rate-limited).
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v) => (num(v) === null ? null : Math.round(Number(v)));
const round1 = (v) => (num(v) === null ? null : Math.round(Number(v) * 10) / 10);

// WMO weather codes: kind drives the scene; level is how much (cloud amount or rain strength, 0-1).
export const CODES = {
  0: ['clear', 0, 'Clear sky'], 1: ['clear', 0.2, 'Mostly clear'], 2: ['partly', 0.5, 'Partly cloudy'], 3: ['cloudy', 0.9, 'Overcast'],
  45: ['fog', 0.7, 'Fog'], 48: ['fog', 0.8, 'Freezing fog'],
  51: ['drizzle', 0.25, 'Light drizzle'], 53: ['drizzle', 0.45, 'Drizzle'], 55: ['drizzle', 0.65, 'Heavy drizzle'], 56: ['drizzle', 0.3, 'Freezing drizzle'], 57: ['drizzle', 0.6, 'Freezing drizzle'],
  61: ['rain', 0.35, 'Light rain'], 63: ['rain', 0.65, 'Rain'], 65: ['rain', 1, 'Heavy rain'], 66: ['rain', 0.4, 'Freezing rain'], 67: ['rain', 0.85, 'Freezing rain'],
  71: ['snow', 0.35, 'Light snow'], 73: ['snow', 0.6, 'Snow'], 75: ['snow', 0.9, 'Heavy snow'], 77: ['snow', 0.4, 'Snow grains'],
  80: ['rain', 0.4, 'Light showers'], 81: ['rain', 0.7, 'Rain showers'], 82: ['rain', 1, 'Heavy showers'], 85: ['snow', 0.45, 'Snow showers'], 86: ['snow', 0.85, 'Heavy snow showers'],
  95: ['storm', 0.85, 'Thunderstorm'], 96: ['storm', 0.95, 'Thunderstorm with hail'], 99: ['storm', 1, 'Thunderstorm with hail'],
};
const WET = ['drizzle', 'rain', 'storm'];

/** Open-Meteo forecast answer -> what the scene and the card need. */
export function readWeather(body, nowMs = Date.now()) {
  const c = body?.current; if (!c || num(c.temperature_2m) === null) return null;
  const code = round(c.weather_code); let [kind, level, label] = CODES[code] || ['cloudy', 0.6, 'Cloudy'];
  const precip = num(c.precipitation) || 0;
  if (!WET.includes(kind) && kind !== 'snow' && precip >= 0.2) [kind, level, label] = ['rain', precip >= 2 ? 0.7 : 0.35, precip >= 2 ? 'Rain' : 'Light rain']; // the model sometimes reports rain with a cloud code
  const offset = (num(body.utc_offset_seconds) || 0) * 1000; const times = (body.hourly?.time || []).map((t) => Date.parse(`${t}Z`) - offset);
  const prob = body.hourly?.precipitation_probability || []; const mm = body.hourly?.precipitation || []; const wet = WET.includes(kind); const hour = 3600 * 1000;
  let rainChance = 0; let rainAt = null; let dryAt = null;
  times.forEach((t, i) => {
    if (!Number.isFinite(t) || t < nowMs - hour || t > nowMs + 6 * hour) return;
    const p = num(prob[i]) || 0; const r = num(mm[i]) || 0;
    if (t <= nowMs + 3 * hour) rainChance = Math.max(rainChance, p);
    if (t <= nowMs) return;
    if (!wet && rainAt === null && (p >= 60 || r >= 0.5)) rainAt = t;
    if (wet && dryAt === null && p < 30 && r < 0.1) dryAt = t;
  });
  return { code, kind, level, label, isDay: c.is_day === 1 || c.is_day === true, temp: round(c.temperature_2m), feels: round(c.apparent_temperature), humidity: round(c.relative_humidity_2m), cloud: round(c.cloud_cover), precip: round1(precip), wind: round(c.wind_speed_10m), windDir: round(c.wind_direction_10m), high: round(body.daily?.temperature_2m_max?.[0]), low: round(body.daily?.temperature_2m_min?.[0]), rainChance: round(rainChance), rainAt: rainAt ? new Date(rainAt).toISOString() : null, dryAt: dryAt ? new Date(dryAt).toISOString() : null };
}

// India AQI (CPCB): upper concentration of each band; bands map to 0-50, 51-100, 101-200, 201-300, 301-400, 401-500.
const AQI_BANDS = [[0, 50], [50, 100], [100, 200], [200, 300], [300, 400], [400, 500]];
const BREAKS = { pm25: [30, 60, 90, 120, 250, 380], pm10: [50, 100, 250, 350, 430, 510], no2: [40, 80, 180, 280, 400, 500], so2: [40, 80, 380, 800, 1600, 2100], o3: [50, 100, 168, 208, 748, 1000], co: [1, 2, 10, 17, 34, 50] };
const POLLUTANT = { pm25: 'PM2.5', pm10: 'PM10', no2: 'NO2', so2: 'SO2', o3: 'O3', co: 'CO' };
export const AQI_CATEGORIES = [
  { max: 50, key: 'good', label: 'Good', note: 'The air is clean. Enjoy being outside.' },
  { max: 100, key: 'satisfactory', label: 'Satisfactory', note: 'Fine for most people. Very sensitive people may feel it a little.' },
  { max: 200, key: 'moderate', label: 'Moderate', note: 'People with asthma or heart or lung problems may feel uncomfortable.' },
  { max: 300, key: 'poor', label: 'Poor', note: 'Most people feel uncomfortable after a long time outside.' },
  { max: 400, key: 'very-poor', label: 'Very poor', note: 'Long time outside can cause breathing problems. Wear a mask.' },
  { max: Infinity, key: 'severe', label: 'Severe', note: 'Harmful even for healthy people. Stay indoors if you can.' },
];
function subIndex(value, breaks) { let lo = 0; for (let i = 0; i < breaks.length; i += 1) { const hi = breaks[i]; if (value <= hi || i === breaks.length - 1) { const [ilo, ihi] = AQI_BANDS[i]; return Math.min(500, ilo + ((ihi - ilo) * (Math.min(value, hi) - lo)) / (hi - lo)); } lo = hi; } return 500; }
/** { pm25, pm10, no2, so2, o3, co } averages -> { aqi, key, label, note, main } or null (CPCB needs PM2.5 or PM10). */
export function indiaAqi(conc) {
  if (num(conc.pm25) === null && num(conc.pm10) === null) return null; let best = null;
  for (const p of Object.keys(BREAKS)) { const v = num(conc[p]); if (v === null || v < 0) continue; const index = subIndex(v, BREAKS[p]); if (!best || index > best.index) best = { index, p }; }
  if (!best) return null; const aqi = Math.round(best.index); const cat = AQI_CATEGORIES.find((c) => aqi <= c.max);
  return { aqi, key: cat.key, label: cat.label, note: cat.note, main: POLLUTANT[best.p] };
}
/** Open-Meteo air-quality answer (times in GMT) -> India AQI now. */
export function readAir(body, nowMs = Date.now()) {
  const h = body?.hourly; if (!h?.time?.length) return null; let end = -1;
  h.time.forEach((t, i) => { if (Date.parse(`${t}Z`) <= nowMs) end = i; }); if (end < 0) return null;
  const mean = (arr, hours) => { const vals = []; for (let i = Math.max(0, end - hours + 1); i <= end; i += 1) { const v = num(arr?.[i]); if (v !== null) vals.push(v); } return vals.length >= Math.ceil(hours * 0.66) ? vals.reduce((a, b) => a + b, 0) / vals.length : null; }; // CPCB: at least two thirds of the hours
  const co = mean(h.carbon_monoxide, 8);
  const r = indiaAqi({ pm25: mean(h.pm2_5, 24), pm10: mean(h.pm10, 24), no2: mean(h.nitrogen_dioxide, 24), so2: mean(h.sulphur_dioxide, 24), o3: mean(h.ozone, 8), co: co === null ? null : co / 1000 });
  return r ? { ...r, scale: 'India (CPCB)', pm25: round(num(body.current?.pm2_5) ?? num(h.pm2_5?.[end])), pm10: round(num(body.current?.pm10) ?? num(h.pm10?.[end])) } : null;
}


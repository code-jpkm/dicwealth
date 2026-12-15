// The live weather on the scenery: a card on the home greeting, a chip on sign-in pages and the client app, and a
// details panel (humidity, wind, rain in the next hours, India AQI with its colour bar, a tip, "Use my location").
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../kit.jsx';
import { AQI_COLORS, refreshScene, updatedAgo, useScene, weatherIcon, weatherTip, windFrom } from './live.js';

const BAR = [['good', 50], ['satisfactory', 100], ['moderate', 200], ['poor', 300], ['very-poor', 400], ['severe', 500]];
const barGradient = `linear-gradient(90deg, ${BAR.map(([key, top], i) => `${AQI_COLORS[key]} ${i === 0 ? 0 : (BAR[i - 1][1] / 500) * 100}% ${(top / 500) * 100}%`).join(', ')})`;

function AqiPill({ air, compact }) {
  if (!air) return null;
  return <span className="wx-aqi" style={{ '--aqi': AQI_COLORS[air.key] || '#8C9DAB' }}><i aria-hidden="true" /><span className="wx-aqi-label">AQI</span><b>{air.aqi}</b>{!compact && <small>{air.label}</small>}</span>;
}

function Details({ mode, data, anchor, onClose, id, askable }) {
  const ref = useRef(null); const [pos, setPos] = useState(null); const [asking, setAsking] = useState(false);
  const w = data.weather || {}; const n = w.now; const air = w.air; const tip = weatherTip(w);
  useLayoutEffect(() => {
    const place = () => { const r = anchor.current?.getBoundingClientRect(); if (!r) return; const width = Math.min(340, window.innerWidth - 16); const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)); const height = ref.current?.offsetHeight || 380; const below = r.bottom + 8; const top = below + height > window.innerHeight - 8 && r.top - height - 8 > 8 ? r.top - height - 8 : below; setPos({ left, top, width }); };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true); return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { onClose(); anchor.current?.focus(); } }; const onDown = (e) => { if (!ref.current?.contains(e.target) && !anchor.current?.contains(e.target)) onClose(); };
    document.addEventListener('keydown', onKey); document.addEventListener('mousedown', onDown); document.addEventListener('touchstart', onDown, { passive: true });
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); document.removeEventListener('touchstart', onDown); };
  }, [anchor, onClose]);
  const useMine = async () => { setAsking(true); await refreshScene(mode, { force: true, askLocation: true }); setAsking(false); };
  return createPortal(
    <section ref={ref} id={id} className="wx-details" role="dialog" aria-label="Weather and air quality" style={pos ? { left: pos.left, top: pos.top, width: pos.width } : { visibility: 'hidden' }}>
      {n && <header className="wx-d-head"><span className={`wx-d-icon wx-anim-${n.kind}`}><Icon n={weatherIcon(n, n.isDay === false)} s={26} /></span><div><b>{n.temp}°C <small>{n.label}</small></b><span>Feels like {n.feels}°C{Number.isFinite(n.high) && Number.isFinite(n.low) ? ` · today ${n.low}° to ${n.high}°` : ''}</span></div></header>}
      {n && <ul className="wx-d-facts"><li><Icon n="drop" s={14} /> Humidity <b>{n.humidity}%</b></li><li><Icon n="wind" s={14} /> Wind <b>{n.wind} km/h</b>{windFrom(n.windDir) ? ` from the ${windFrom(n.windDir)}` : ''}</li><li><Icon n="umbrella" s={14} /> Rain in the next 3 hours <b>{n.rainChance ?? 0}%</b></li></ul>}
      {air && <div className="wx-d-air"><div className="wx-d-air-top"><span>Air quality <small>{air.scale || 'India AQI'}</small></span><b style={{ color: AQI_COLORS[air.key] }}>{air.aqi} <em>{air.label}</em></b></div><div className="wx-d-bar" style={{ background: barGradient }} role="img" aria-label={`AQI ${air.aqi} of 500`}><i style={{ left: `${Math.min(100, (air.aqi / 500) * 100)}%` }} /></div><p>{air.note}</p><small className="wx-d-pm">Mostly {air.main}{Number.isFinite(air.pm25) ? ` · PM2.5 ${air.pm25}` : ''}{Number.isFinite(air.pm10) ? ` · PM10 ${air.pm10}` : ''} µg/m³ now</small></div>}
      {tip && <p className="wx-d-tip"><Icon n={tip.icon} s={14} /> {tip.text}</p>}
      <footer className="wx-d-foot">
        <span><Icon n="pin" s={12} /> {data.place || 'Head office'} · updated {updatedAgo(w.at || data.at)}</span>
        {mode !== 'public' && askable && data.place !== 'Near you' && <button type="button" onClick={useMine} disabled={asking}><Icon n="locate" s={13} /> {asking ? 'Finding you…' : 'Use my location'}</button>}
        <small>Weather by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> · air from Copernicus CAMS</small>
      </footer>
    </section>,
    document.body,
  );
}

/** variant="card": temperature, sky, AQI and a tip. variant="chip": one small line. */
export default function WeatherBadge({ variant = 'chip', mode = 'staff', night = false, className = '' }) {
  const { data, askable } = useScene(mode); const [open, setOpen] = useState(false); const anchor = useRef(null); const id = `wx${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const w = data?.weather; if (!w || (!w.now && !w.air)) return null;
  const n = w.now; const tip = variant === 'card' ? weatherTip(w) : null;
  const label = [n ? `${n.temp}°C, ${n.label}` : '', w.air ? `AQI ${w.air.aqi}, ${w.air.label}` : ''].filter(Boolean).join('. ');
  return (
    <div className={`wx wx-${variant} ${className}`.trim()}>
      <button ref={anchor} type="button" className="wx-main" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}. Show weather details`} title={`${label}. Click for details.`}>
        {n && <span className={`wx-icon wx-anim-${n.kind}`}><Icon n={weatherIcon(n, n.isDay === false || night)} s={variant === 'card' ? 21 : 15} /></span>}
        {n && <b className="wx-temp">{n.temp}°<small>C</small></b>}
        {n && variant === 'card' && <span className="wx-sky"><b>{n.label}</b><small>Feels {n.feels}° · {data.place || 'Head office'}</small></span>}
        <AqiPill air={w.air} compact={variant !== 'card'} />
      </button>
      {tip && <p className="wx-tip"><Icon n={tip.icon} s={13} /> {tip.text}</p>}
      {open && <Details mode={mode} data={data} anchor={anchor} onClose={() => setOpen(false)} id={id} askable={askable} />}
    </div>
  );
}

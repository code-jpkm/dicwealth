// The live scenery: a riverside city that follows the India clock and the weather outside, with the firm's own office
// on the near bank. Same idea as the firm's HRMS scenery (foundry and office), drawn for a wealth business:
//  - Dawn to night: the sun rises and sets at the real times for the office, the sky blends minute by minute, the moon
//    and stars come out, city windows and riverside lamps light up, fireflies glow by the trees.
//  - Weather (Open-Meteo, no key): clouds gather and the sun dims, rain falls and rings the river, lightning in a storm,
//    fog on the water, brown haze when the AQI is poor; clouds, smoke-free skies and rain follow the real wind.
//  - Live business: one lit office window for each colleague on duty, the market's day (open, pre-open, closed,
//    holiday), and a ticker with the book's own numbers; festival lights and fireworks on the firm's festival days.
// Previews: ?sceneAt=18:40  ?sceneWeather=rain  ?sceneAqi=320  ?sceneFest=fireworks
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clamp, lerp, smooth, mix, luminance, f1, seeded, sceneMinutes, previewing, sunTimes, periodFor, paletteAt, weatherPalette, weatherLook, toneFor, nightness } from './sky.js';
import { useScene } from './live.js';
import { marketState, istParts } from '../../shared/market.js';

/** Re-renders on the minute (and when the tab comes back), so an open page keeps the right scene. */
export function useSceneClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const tick = () => setNow(new Date()); const id = setInterval(tick, 60000); const vis = () => { if (!document.hidden) tick(); }; document.addEventListener('visibilitychange', vis); return () => { clearInterval(id); document.removeEventListener('visibilitychange', vis); }; }, []);
  return now;
}

// ---------------------------------------------------------------- geometry (depends only on the box size)
const CONF = {
  hero: { horizon: 0.6, bank: 0.15, skyFrom: 0.34, towerX: 0.83, towerW: 84, towerRise: 92, bridge: [0.44, 0.75], bridgeH: 34, arc: [0.36, 0.97, 0.14], calm: [0.12, 0.55, 0.42] },
  narrow: { horizon: 0.8, bank: 0.1, skyFrom: 0.04, towerX: 0.86, towerW: 56, towerRise: 58, bridge: [0.3, 0.68], bridgeH: 24, arc: [0.12, 0.92, 0.42], calm: [0.0, 0.6, 0.6] },
  card: { horizon: 0.75, bank: 0.1, skyFrom: 0.04, towerX: 0.87, towerW: 50, towerRise: 50, bridge: [0.3, 0.68], bridgeH: 20, arc: [0.4, 0.95, 0.5], calm: [0.0, 0.6, 0.6] },
  full: { horizon: 0.7, bank: 0.11, skyFrom: 0.02, towerX: 0.84, towerW: 120, towerRise: 210, bridge: [0.04, 0.5], bridgeH: 64, arc: [0.08, 0.95, 0.16], calm: [0.0, 0.3, 0.7] },
  fullNarrow: { horizon: 0.86, bank: 0.06, skyFrom: 0.0, towerX: 0.84, towerW: 74, towerRise: 120, bridge: [0.04, 0.62], bridgeH: 40, arc: [0.1, 0.9, 0.2], calm: [0.0, 0.2, 0.8] },
};

function buildGeometry(W, H, variant) {
  const narrow = (variant === 'hero' && W / H < 2.3) || (variant === 'full' && W / H < 1.2); const key = narrow ? (variant === 'full' ? 'fullNarrow' : 'narrow') : variant; const C = CONF[key] || CONF.hero;
  const rand = seeded({ hero: 7, narrow: 11, card: 17, full: 31, fullNarrow: 37 }[key] || 7); const lowSky = key === 'narrow' || key === 'card'; // words cover the top of these: keep clouds low
  const k = clamp(Math.min(H / 260, W / 380), 0.42, 1.8); /* on a phone the width sets the size, so the city stays below the words */ const kw = clamp(Math.min(k, W / 700 + 0.14), 0.36, 1.6);
  const horizon = H * C.horizon; const bankTop = H * (1 - C.bank);
  const calm = (x) => C.calm[2] + (1 - C.calm[2]) * smooth(W * C.calm[0], W * C.calm[1], x); // keep the side under the words low and quiet

  // the city across the river: blocks of different heights, a few towers with red lights, windows that light up
  const blocks = []; const winPath = []; const winList = [];
  for (let x = W * C.skyFrom - 20 * kw; x < W + 30;) {
    const w = (16 + rand() * 30) * kw; const h = (10 + rand() * 48 + (rand() < 0.12 ? 30 : 0)) * k * calm(x + w / 2);
    const b = { x, w, h, top: horizon - h, step: rand() < 0.3 ? 0.2 + rand() * 0.25 : 0, spire: h > 44 * k && rand() < 0.35 };
    blocks.push(b);
    const cols = Math.max(1, Math.floor((w - 4 * kw) / (5 * kw))); const rows = Math.max(0, Math.floor((h - 6 * k) / (6 * k)));
    for (let r = 0; r < Math.min(rows, 12); r += 1) for (let c = 0; c < cols; c += 1) { const wx = x + 2.5 * kw + c * 5 * kw; const wy = b.top + 4 * k + r * 6 * k + (b.step && c < cols / 2 ? b.h * b.step : 0); if (wy > horizon - 4 * k) continue; winList.push({ x: wx, y: wy, r: rand(), f: rand() < 0.04 }); }
    x += w + (rand() < 0.2 ? 3 * kw : 0.6);
  }
  for (const wn of winList) winPath.push(wn);
  const fb = []; for (let x = -10; x < W + 20; x += (8 + rand() * 10) * kw) fb.push([x, horizon - (1.5 + rand() * 5.5) * k]);
  const farBankD = `M-10 ${f1(horizon + 3)}${fb.map(([x, y], i) => (i ? `Q${f1(x - 4 * kw)} ${f1(y - 2 * k)} ${f1(x)} ${f1(y)}` : `L${f1(x)} ${f1(y)}`)).join('')}L${f1(W + 20)} ${f1(horizon + 3)}Z`;
  const spires = blocks.filter((b) => b.spire).map((b) => ({ x: b.x + b.w / 2, y: b.top - 12 * k }));
  const farD = blocks.map((b) => { const s = b.step ? b.h * b.step : 0; return `M${f1(b.x)} ${f1(horizon + 2)}V${f1(b.top + s)}${s ? `H${f1(b.x + b.w * 0.5)}V${f1(b.top)}` : ''}H${f1(b.x + b.w)}V${f1(horizon + 2)}Z${b.spire ? `M${f1(b.x + b.w / 2 - 0.8)} ${f1(b.top)}V${f1(b.top - 12 * k)}h1.6V${f1(b.top)}Z` : ''}`; }).join('');

  // a cantilever bridge across the river, with traffic
  const bx0 = W * C.bridge[0]; const bx1 = W * C.bridge[1]; const span = bx1 - bx0; const deck = horizon - 1.5 * k; const th = C.bridgeH * k;
  const t1 = bx0 + span * 0.3; const t2 = bx0 + span * 0.7; const mid = (t1 + t2) / 2;
  const chord = [[bx0, deck], [bx0 + span * 0.12, deck - th * 0.45], [t1, deck - th], [mid - span * 0.1, deck - th * 0.5], [mid, deck - th * 0.42], [mid + span * 0.1, deck - th * 0.5], [t2, deck - th], [bx1 - span * 0.12, deck - th * 0.45], [bx1, deck]];
  const yChord = (x) => { for (let i = 0; i < chord.length - 1; i += 1) if (x >= chord[i][0] && x <= chord[i + 1][0]) return lerp(chord[i][1], chord[i + 1][1], (x - chord[i][0]) / (chord[i + 1][0] - chord[i][0])); return deck; };
  const truss = []; const n = Math.max(8, Math.round(span / (9 * kw)));
  for (let i = 0; i <= n; i += 1) { const x = bx0 + (span * i) / n; const y = yChord(x); truss.push(`M${f1(x)} ${f1(deck)}L${f1(x)} ${f1(y)}`); if (i < n) { const x2 = bx0 + (span * (i + 1)) / n; truss.push(`M${f1(x)} ${f1(i % 2 ? y : deck)}L${f1(x2)} ${f1(i % 2 ? deck : yChord(x2))}`); } }
  const bridge = { x0: bx0, x1: bx1, deck, chordD: `M${chord.map((p) => `${f1(p[0])} ${f1(p[1])}`).join('L')}`, trussD: truss.join(''), towers: [t1, t2].map((t) => `M${f1(t - 2.6 * kw)} ${f1(deck + 2)}L${f1(t - 1.4 * kw)} ${f1(deck - th - 5 * k)}L${f1(t + 1.4 * kw)} ${f1(deck - th - 5 * k)}L${f1(t + 2.6 * kw)} ${f1(deck + 2)}Z`).join(''), lamps: [t1, t2].map((t) => ({ x: t, y: deck - th - 6 * k })) };
  const cars = Array.from({ length: Math.max(4, Math.round(span / (60 * kw))) }, (_, i) => ({ dir: i % 2 ? -1 : 1, d: -(rand() * 26), dur: 14 + rand() * 12, s: kw }));

  // the firm's office on the near bank: podium, tower of windows, crown with the name
  const tw = C.towerW * kw; const tcx = W * C.towerX; const podH = 20 * k; const podW = tw * 1.5; const podY = bankTop - podH * 0.55; const shaftTop = horizon - C.towerRise * k; const crownH = 15 * k;
  const cols = Math.max(3, Math.round(tw / (13 * kw))); const rowsN = Math.max(3, Math.floor((podY - (shaftTop + crownH) - 6 * k) / (10 * k))); const cw = (tw - 8 * kw) / cols; const rh = (podY - (shaftTop + crownH) - 6 * k) / rowsN;
  const windows = []; for (let r = 0; r < rowsN; r += 1) for (let c = 0; c < cols; c += 1) windows.push({ x: tcx - tw / 2 + 4 * kw + c * cw + cw * 0.14, y: shaftTop + crownH + 4 * k + r * rh + rh * 0.16, w: cw * 0.72, h: rh * 0.62, o: rand() });
  const order = windows.map((w, i) => [w.o, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  const tower = { cx: tcx, w: tw, top: shaftTop, crownH, podY, podH, podW, base: bankTop + 2 * k, windows, order, mastTop: shaftTop - 16 * k };

  // near bank: promenade, lamps, trees (left), a boat on the river
  const lamps = []; for (let x = W * 0.03; x < tcx - podW / 2 - 14 * kw; x += Math.max(60, 92 * kw)) lamps.push({ x, y: bankTop - 18 * k });
  const trees = []; const cluster = (cx, n2, spread) => { for (let i = 0; i < n2; i += 1) { const x = cx + (rand() - 0.5) * spread; const h = (18 + rand() * 18) * kw; trees.push({ x, base: bankTop + 4 * k, h }); } };
  if (variant === 'full') { cluster(W * 0.55, 3, 90 * kw); cluster(W * 0.66, 2, 50 * kw); } else { cluster(W * 0.05, 2, 40 * kw); cluster(W * (narrow || variant === 'card' ? 0.55 : 0.6), 3, 70 * kw); }
  trees.sort((a, b) => a.h - b.h);
  const flies = Array.from({ length: variant === 'full' ? 24 : 14 }, () => ({ x: W * (0.02 + rand() * 0.75), y: bankTop - rand() * 26 * k, d: rand() * 5, dur: 2.2 + rand() * 2.6, path: 'abc'[Math.floor(rand() * 3)], mdur: 7 + rand() * 7 }));
  const boat = { y: lerp(horizon, bankTop, 0.55), s: kw * 0.9, dur: 120 + rand() * 60, d: -(rand() * 100) };
  const ripples = Array.from({ length: 16 }, () => ({ x: rand() * W, y: lerp(horizon + 4 * k, bankTop - 2 * k, rand()), d: rand() * 2.4, r: (3 + rand() * 4) * kw }));
  const waves = Array.from({ length: 7 }, (_, i) => ({ y: lerp(horizon + 3 * k, bankTop - 3 * k, (i + 0.5) / 7), w: (60 + rand() * 120) * kw, x: rand() * W, dur: 14 + rand() * 16 }));

  // sky things
  const stars = Array.from({ length: Math.round((W * horizon) / 3600) }, () => ({ x: rand() * W, y: rand() * horizon * 0.85, r: (0.45 + rand() * 1.05) * Math.max(0.8, k), tw: rand() < 0.35, d: rand() * 5, dur: 2.4 + rand() * 3 }));
  const clouds = Array.from({ length: clamp(Math.round(W / 380), 2, 6) }, () => ({ y: lowSky ? lerp(H * 0.5, horizon - 18 * k, rand()) : H * (0.1 + rand() * 0.3), s: (lowSky ? 0.32 + rand() * 0.3 : 0.45 + rand() * 0.55) * k, dur: 160 + rand() * 140, d: -(rand() * 300) }));
  const deckClouds = Array.from({ length: clamp(Math.round(W / 140), 6, 18) }, () => ({ y: H * (0.02 + rand() * 0.32), s: (0.85 + rand() * 0.8) * k, dur: 110 + rand() * 120, d: -(rand() * 240) }));
  const flocks = [0, 1].map((i) => ({ y: H * (0.16 + rand() * 0.16) + i * 10 * k, s: kw * (i ? 0.8 : 1), dur: 46 + rand() * 30, d: -(rand() * 60) - i * 25 }));
  const bursts = Array.from({ length: 4 }, (_, i) => ({ x: W * (0.45 + rand() * 0.5), y: H * (0.12 + rand() * 0.25), r: (22 + rand() * 20) * k, d: i * 1.9 + rand(), c: ['#FFD36E', '#FF7AA8', '#7FD7FF', '#B8F28B'][i % 4] }));
  const boltX = W * (C.towerX - 0.12); const by0 = H * 0.03; const seg = (horizon - 20 * k - by0) / 4;
  const bolt = `M${f1(boltX)} ${f1(by0)}L${f1(boltX - 9 * k)} ${f1(by0 + seg * 1.1)}L${f1(boltX + 5 * k)} ${f1(by0 + seg * 1.35)}L${f1(boltX - 7 * k)} ${f1(by0 + seg * 2.6)}L${f1(boltX + 3 * k)} ${f1(by0 + seg * 2.85)}L${f1(boltX - 4 * k)} ${f1(by0 + seg * 4)}`;
  return { W, H, k, kw, variant, narrow, horizon, bankTop, farD, farBankD, winList: winPath, spires, bridge, cars, tower, lamps, trees, flies, boat, ripples, waves, stars, clouds, deckClouds, flocks, bursts, bolt, arc: { x0: W * C.arc[0], x1: W * C.arc[1], top: H * C.arc[2], base: horizon }, sunR: Math.max(variant === 'card' ? 10 : 12, 19 * k), moonR: Math.max(9, 14 * k) };
}

// ---------------------------------------------------------------- pieces
function Cloud({ c, W, fill, opacity, speed = 1 }) {
  const w = 140 * c.s;
  return (
    <g className="sc-cloud" style={{ '--dur': `${f1(c.dur / speed)}s`, '--d': `${f1(c.d / speed)}s`, '--travel': `${f1(W + w * 2 + 40)}px` }}>
      <g transform={`translate(${f1(-w - 20)} ${f1(c.y)}) scale(${f1(c.s * 100) / 100})`} fill={fill} opacity={opacity}>
        <ellipse cx="70" cy="0" rx="62" ry="14" /><ellipse cx="44" cy="-8" rx="28" ry="16" /><ellipse cx="78" cy="-17" rx="32" ry="21" /><ellipse cx="106" cy="-6" rx="24" ry="13" />
      </g>
    </g>
  );
}
function Flock({ f, W, color, opacity }) {
  const bird = (dx, dy, s) => <path key={dx} className="sc-bird" style={{ animationDelay: `${(dx % 5) * 0.11}s` }} d={`M${dx - 6 * s} ${dy} Q${dx - 3 * s} ${dy - 4 * s} ${dx} ${dy} Q${dx + 3 * s} ${dy - 4 * s} ${dx + 6 * s} ${dy}`} fill="none" stroke={color} strokeWidth="1.3" strokeLinecap="round" />;
  return <g className="sc-flock" opacity={opacity} style={{ '--dur': `${f.dur}s`, '--d': `${f.d}s`, '--travel': `${f1(W + 140)}px` }}><g transform={`translate(-70 ${f1(f.y)}) scale(${f1(f.s * 100) / 100})`}>{bird(0, 0, 1)}{bird(17, -7, 0.85)}{bird(33, 3, 0.9)}{bird(48, -4, 0.75)}</g></g>;
}
function Tree({ t, fill }) {
  const { x, base, h } = t;
  return <g fill={fill}><rect x={f1(x - h * 0.04)} y={f1(base - h * 0.42)} width={f1(h * 0.08)} height={f1(h * 0.42)} /><ellipse cx={f1(x)} cy={f1(base - h * 0.66)} rx={f1(h * 0.32)} ry={f1(h * 0.34)} /><ellipse cx={f1(x - h * 0.18)} cy={f1(base - h * 0.48)} rx={f1(h * 0.21)} ry={f1(h * 0.2)} /><ellipse cx={f1(x + h * 0.19)} cy={f1(base - h * 0.5)} rx={f1(h * 0.21)} ry={f1(h * 0.19)} /></g>;
}
function Boat({ b, W, fill, lantern, lampId }) {
  const s = b.s;
  return (
    <g className="sc-boat" style={{ '--dur': `${f1(b.dur)}s`, '--d': `${f1(b.d)}s`, '--travel': `${f1(W + 120)}px` }}>
      <g transform={`translate(-60 ${f1(b.y)}) scale(${f1(s * 100) / 100})`}>
        <g className="sc-bob">
          <path d="M-22 0 Q-14 7 0 7 Q14 7 22 0 Q10 3 0 3 Q-10 3 -22 0Z" fill={fill} />
          <path d="M-9 1 Q-8 -7 0 -8 Q8 -7 9 1Z" fill={fill} opacity="0.9" />
          <path d="M14 1 L13 -13" stroke={fill} strokeWidth="1.2" />
          {lantern > 0.05 && <><circle cx="13" cy="-13" r="7" fill={`url(#${lampId})`} opacity={lantern} /><circle cx="13" cy="-13" r="1.4" fill="#FFE7B8" opacity={lantern} /></>}
        </g>
      </g>
    </g>
  );
}

const fmtTickerNumber = (n) => { const a = Math.abs(Number(n) || 0); if (a >= 1e7) return `₹${(a / 1e7).toFixed(2)} Cr`; if (a >= 1e5) return `₹${(a / 1e5).toFixed(2)} L`; return `₹${Math.round(a).toLocaleString('en-IN')}`; };

function Office({ g, pal, uid, lit, night, brand, market, festival, look }) {
  const T = g.tower; const { k, kw } = g; const x0 = T.cx - T.w / 2; const lights = pal.lights;
  const glass = mix(pal.tower, pal.sky[2], 0.28); const litDay = mix(glass, '#FFF1D6', 0.35); const litNight = '#FFD58A';
  const litSet = new Set(T.order.slice(0, lit));
  const signGlow = clamp(night * 1.2 + (look?.gloom || 0) * 0.6, 0, 1);
  const marketColor = market?.state === 'open' ? '#3EE08F' : market?.state === 'pre' ? '#FFC04D' : '#8A93A8';
  const festLights = festival && /lights/.test(festival.kind);
  const full = String(brand || 'DIC Wealth').toUpperCase().slice(0, 18); const fits = (t) => (T.w * 0.84) / (t.length * 0.62) >= 6; const name = fits(full) ? full : full.split(' ')[0].slice(0, 8);
  return (
    <g className="sc-office">
      {/* shaft and crown */}
      <rect x={f1(x0)} y={f1(T.top + T.crownH)} width={f1(T.w)} height={f1(T.podY - T.top - T.crownH + 2)} fill={pal.tower} />
      <rect x={f1(x0 + T.w * 0.08)} y={f1(T.top)} width={f1(T.w * 0.84)} height={f1(T.crownH + 1)} fill={mix(pal.tower, '#000000', 0.12)} />
      <rect x={f1(x0 - 2 * kw)} y={f1(T.top + T.crownH - 1.5 * k)} width={f1(T.w + 4 * kw)} height={f1(2.4 * k)} fill={mix(pal.tower, pal.sky[3], 0.2)} />
      <path d={`M${f1(T.cx)} ${f1(T.top)}V${f1(T.mastTop)}`} stroke={pal.tower} strokeWidth={f1(Math.max(1, 1.4 * kw))} />
      {night > 0.3 && <circle className="sc-beacon" cx={f1(T.cx)} cy={f1(T.mastTop)} r={f1(Math.max(1.4, 2.2 * k))} fill="#FF4D4D" />}
      {festival?.kind === 'flag' && (
        <g className="sc-flag" transform={`translate(${f1(T.cx)} ${f1(T.mastTop + 1)})`}>
          <g transform={`scale(${f1(k * 100) / 100})`}><rect x="0" y="0" width="16" height="3.6" fill="#FF9933" /><rect x="0" y="3.6" width="16" height="3.6" fill="#FFFFFF" /><rect x="0" y="7.2" width="16" height="3.6" fill="#138808" /><circle cx="8" cy="5.4" r="1.3" fill="none" stroke="#000080" strokeWidth="0.5" /></g>
        </g>
      )}
      {/* the name on the crown, lit at night */}
      <text x={f1(T.cx)} y={f1(T.top + T.crownH * 0.7)} textAnchor="middle" fontSize={f1(Math.max(5.5, Math.min(T.crownH * 0.55, (T.w * 0.84) / (name.length * 0.62))))} fontWeight="800" letterSpacing="0.06em" fill={mix(mix(pal.tower, '#FFFFFF', 0.55), '#BFD0FF', signGlow)} filter={signGlow > 0.4 ? `url(#${uid}soft)` : undefined} opacity={0.85 + signGlow * 0.15}>{name}</text>
      {/* windows: one lit window for each colleague on duty */}
      {T.windows.map((w, i) => { const on = litSet.has(i); return <rect key={i} x={f1(w.x)} y={f1(w.y)} width={f1(w.w)} height={f1(w.h)} rx={f1(0.6 * kw)} fill={on ? (night > 0.35 ? litNight : litDay) : night > 0.35 ? mix(pal.tower, '#000000', 0.25) : glass} opacity={on ? (night > 0.35 ? 0.95 : 0.9) : night > 0.35 ? 0.85 : 0.75} className={on && i % 9 === 4 ? 'sc-win-flicker' : undefined} />; })}
      {/* podium with a running light band and the market lamp */}
      <rect x={f1(T.cx - T.podW / 2)} y={f1(T.podY)} width={f1(T.podW)} height={f1(T.base - T.podY)} rx={f1(1.5 * kw)} fill={mix(pal.tower, '#000000', 0.08)} />
      <rect x={f1(T.cx - T.podW / 2 + 3 * kw)} y={f1(T.podY + 3 * k)} width={f1(T.podW - 6 * kw)} height={f1(4 * k)} rx={f1(1 * kw)} fill="#0A0F1F" />
      <rect className="sc-band" x={f1(T.cx - T.podW / 2 + 3 * kw)} y={f1(T.podY + 3 * k)} width={f1(T.podW - 6 * kw)} height={f1(4 * k)} rx={f1(1 * kw)} fill={`url(#${uid}band)`} opacity={0.55 + lights * 0.45} />
      <circle cx={f1(T.cx + T.podW / 2 - 6 * kw)} cy={f1(T.podY + 11 * k)} r={f1(Math.max(1.6, 2.2 * k))} fill={marketColor} className={market?.state === 'open' ? 'sc-pulse' : undefined} />
      <rect x={f1(T.cx - 5 * kw)} y={f1(T.base - 9 * k)} width={f1(10 * kw)} height={f1(9 * k)} fill={night > 0.35 ? '#FFD58A' : mix(glass, '#FFFFFF', 0.2)} opacity="0.85" />
      {festLights && <g className="sc-fest">{Array.from({ length: Math.max(6, Math.round(T.w / (6 * kw))) }, (_, i) => <circle key={i} className={`sc-bulb b${i % 3}`} cx={f1(x0 - 1 * kw + (i * (T.w + 2 * kw)) / Math.max(5, Math.round(T.w / (6 * kw)) - 1))} cy={f1(T.top + T.crownH + 1.5 * k)} r={f1(Math.max(1, 1.3 * k))} fill={['#FFD36E', '#FF7AA8', '#7FD7FF'][i % 3]} />)}</g>}
    </g>
  );
}

function SceneArt({ g, pal, m, times, uid, look: L, lit, brand, market, festival }) {
  const { W, H, arc, k, kw } = g;
  const s = (m - times.rise) / (times.set - times.rise); const alt = Math.sin(Math.PI * clamp(s, 0, 1)); const sunUp = s > -0.07 && s < 1.07; const below = s < 0 ? -s : s > 1 ? s - 1 : 0;
  const sunX = lerp(arc.x0, arc.x1, clamp(s, -0.04, 1.04)); const sunY = arc.base - alt * (arc.base - arc.top) + below * H * 3 + (1 - alt) * g.sunR * 0.4; const sunR = g.sunR * (1.12 - 0.12 * alt);
  const dim = L ? clamp(L.cover * 0.82 + L.fog * 0.25 + L.smog * 0.35, 0, 0.94) : 0; const smog = L ? L.smog : 0;
  const sunEdge = mix(mix('#F47C3C', '#FFE9D6', smooth(0.08, 0.8, alt)), '#D9692B', smog * 0.6); const sunCore = mix(mix('#FFB27F', '#FFFFFF', smooth(0.05, 0.6, alt)), '#F6B27A', smog * 0.7);
  const rays = smooth(0.6, 0.92, alt) * (1 - smooth(0.08, 0.3, dim)); const sunBlur = L ? g.sunR * 0.32 * smooth(0.45, 1, L.cover) : 0; const speed = L ? 0.75 + Math.min(L.wind, 45) / 16 : 1;
  const deckShow = L ? smooth(0.4, 0.95, L.cover) : 0; const ceilShow = L ? smooth(0.6, 1, L.cover) : 0; const deckFill = mix(pal.cloud[0], '#000000', 0.07);
  const moonRise = times.set - 140; const u = ((((m - moonRise) % 1440) + 1440) % 1440) / (1440 - moonRise + times.rise + 60); const moonUp = u >= 0 && u <= 1; const malt = Math.sin(Math.PI * clamp(u, 0, 1));
  const moonX = lerp(arc.x0 + (arc.x1 - arc.x0) * 0.06, arc.x1, u); const moonY = arc.base - malt * (arc.base - arc.top) * 0.96; const morningSun = s > -0.1 && s < 0.5 ? smooth(-0.1, -0.02, s) : 0;
  const moonShow = (moonUp ? clamp(1 - luminance(pal.sky[1]) * 2.3, 0, 1) * smooth(0, 0.05, u) * (1 - smooth(0.95, 1, u)) * (1 - morningSun) : 0) * (1 - dim);
  const glowR = sunR * 6.5 * (1 + (1 - alt) * 0.6); const night = nightness(pal);
  const tone = toneFor(pal); const shade = tone === 'dark' ? { c: pal.sky[0], a: g.variant === 'full' ? 0 : 0.5 } : { c: '#FFFFFF', a: g.variant === 'full' ? 0 : 0.34 };
  const birdColor = mix(pal.near, pal.far, 0.25);
  const lights = pal.lights; const cityLit = g.winList.filter((w) => w.r < lights * 0.42);
  const winD = cityLit.filter((w) => !w.f).map((w) => `M${f1(w.x)} ${f1(w.y)}h${f1(2.4 * kw)}v${f1(2.6 * k)}h${f1(-2.4 * kw)}Z`).join('');
  // the sun's or the moon's path of light on the water
  const glitterX = sunUp && dim < 0.85 && alt > 0.02 ? sunX : moonShow > 0.15 ? moonX : null; const glitterA = glitterX === sunX ? (1 - dim) * clamp(0.35 + (1 - alt) * 0.6, 0, 0.9) : moonShow * 0.6;
  const glitterC = glitterX === sunX ? mix(sunCore, '#FFFFFF', 0.3) : '#E8EEFF';
  const rows = 9; const glitter = glitterX === null ? [] : Array.from({ length: rows }, (_, i) => { const y = lerp(g.horizon + 2 * k, g.bankTop - 3 * k, (i + 0.5) / rows); const wdt = (6 + i * 3.5) * kw; return { x: glitterX - wdt / 2 + (i % 2 ? 3 : -3) * kw, y, w: wdt, d: i * 0.37 }; });
  const lampGlow = clamp(lights * 1.1, 0, 1);
  const carLights = night > 0.35 || (L && L.gloom > 0.4);
  return (
    <svg className="sc-art" width={W} height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${uid}sky`} x1="0" y1="0" x2="0" y2={g.horizon} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={pal.sky[0]} /><stop offset="0.45" stopColor={pal.sky[1]} /><stop offset="0.8" stopColor={pal.sky[2]} /><stop offset="1" stopColor={pal.sky[3]} /></linearGradient>
        <linearGradient id={`${uid}water`} x1="0" y1={g.horizon} x2="0" y2={g.bankTop} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={mix(pal.water[0], pal.sky[3], 0.35)} /><stop offset="0.35" stopColor={pal.water[0]} /><stop offset="1" stopColor={pal.water[1]} /></linearGradient>
        <radialGradient id={`${uid}glow`}><stop offset="0" stopColor={pal.glow[0]} stopOpacity={pal.glow[1]} /><stop offset="0.3" stopColor={pal.glow[0]} stopOpacity={pal.glow[1] * 0.42} /><stop offset="1" stopColor={pal.glow[0]} stopOpacity="0" /></radialGradient>
        <radialGradient id={`${uid}sun`}><stop offset="0" stopColor={sunCore} /><stop offset="0.7" stopColor={mix(sunCore, sunEdge, 0.6)} /><stop offset="1" stopColor={sunEdge} /></radialGradient>
        <radialGradient id={`${uid}halo`}><stop offset="0" stopColor="#E1E7F5" stopOpacity="0.34" /><stop offset="0.22" stopColor="#E1E7F5" stopOpacity="0.14" /><stop offset="1" stopColor="#E1E7F5" stopOpacity="0" /></radialGradient>
        <radialGradient id={`${uid}lamp`}><stop offset="0" stopColor="#FFE7B8" stopOpacity="0.95" /><stop offset="0.35" stopColor="#FFC86E" stopOpacity="0.45" /><stop offset="1" stopColor="#FFB347" stopOpacity="0" /></radialGradient>
        <radialGradient id={`${uid}fly`}><stop offset="0" stopColor="#FFF7EC" /><stop offset="0.3" stopColor="#FFE3A6" stopOpacity="0.9" /><stop offset="1" stopColor="#FFB347" stopOpacity="0" /></radialGradient>
        <linearGradient id={`${uid}band`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#3D6BFF" stopOpacity="0" /><stop offset="0.45" stopColor="#6F95FF" /><stop offset="0.55" stopColor="#B9CCFF" /><stop offset="1" stopColor="#3D6BFF" stopOpacity="0" /></linearGradient>
        <linearGradient id={`${uid}shadeX`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor={shade.c} stopOpacity={shade.a} /><stop offset="0.28" stopColor={shade.c} stopOpacity={shade.a * 0.7} /><stop offset="0.52" stopColor={shade.c} stopOpacity="0" /></linearGradient>
        <linearGradient id={`${uid}haze`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={pal.haze[0]} stopOpacity="0" /><stop offset="0.6" stopColor={pal.haze[0]} stopOpacity={pal.haze[1]} /><stop offset="1" stopColor={pal.haze[0]} stopOpacity="0" /></linearGradient>
        <linearGradient id={`${uid}refl`} x1="0" y1={g.horizon} x2="0" y2={g.bankTop} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#FFFFFF" stopOpacity="0.55" /><stop offset="1" stopColor="#FFFFFF" stopOpacity="0" /></linearGradient>
        <mask id={`${uid}reflMask`}><rect x="0" y={g.horizon} width={W} height={g.bankTop - g.horizon} fill={`url(#${uid}refl)`} /></mask>
        <filter id={`${uid}blur`} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={f1(1.2 * k)} /></filter>
        <filter id={`${uid}soft`} x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="1.6" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
        {sunBlur > 0.3 && <filter id={`${uid}sunblur`} x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation={f1(sunBlur)} /></filter>}
        {ceilShow > 0.01 && <linearGradient id={`${uid}ceil`} x1="0" y1="0" x2="0" y2={g.horizon} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={deckFill} stopOpacity={f1(ceilShow * 92) / 100} /><stop offset="0.55" stopColor={deckFill} stopOpacity={f1(ceilShow * 38) / 100} /><stop offset="1" stopColor={deckFill} stopOpacity="0" /></linearGradient>}
        <mask id={`${uid}moon`}><rect x="0" y="0" width={W} height={H} fill="black" /><circle cx={f1(moonX)} cy={f1(moonY)} r={g.moonR} fill="white" /><circle cx={f1(moonX + g.moonR * 0.48)} cy={f1(moonY - g.moonR * 0.28)} r={g.moonR * 0.9} fill="black" /></mask>
      </defs>

      <rect width={W} height={g.horizon + 4} fill={`url(#${uid}sky)`} />
      {pal.stars > 0.02 && <g opacity={f1(pal.stars * 100) / 100}>{g.stars.map((st, i) => <circle key={i} className={st.tw ? 'sc-star tw' : 'sc-star'} cx={f1(st.x)} cy={f1(st.y)} r={f1(st.r)} fill="#FFFFFF" style={st.tw ? { '--d': `${f1(st.d)}s`, '--dur': `${f1(st.dur)}s` } : undefined} />)}</g>}
      {sunUp && <circle className="sc-glow" cx={f1(sunX)} cy={f1(sunY)} r={f1(glowR)} fill={`url(#${uid}glow)`} />}
      {moonShow > 0.02 && <g opacity={f1(moonShow * 100) / 100}><circle cx={f1(moonX)} cy={f1(moonY)} r={f1(g.moonR * 5.5)} fill={`url(#${uid}halo)`} /><rect x="0" y="0" width={W} height={H} fill="#F4F6FB" mask={`url(#${uid}moon)`} /></g>}
      {sunUp && dim < 0.99 && (
        <g opacity={f1((1 - dim) * 100) / 100} filter={sunBlur > 0.3 ? `url(#${uid}sunblur)` : undefined}>
          {rays > 0.02 && <g className="sc-rays" opacity={f1(rays * 45) / 100} style={{ transformOrigin: `${f1(sunX)}px ${f1(sunY)}px` }}>{Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * Math.PI * 2; const r1 = sunR * 1.45; const r2 = sunR * (i % 2 ? 2.05 : 2.45); const w = 0.07; return <path key={i} fill="#FFFFFF" d={`M${f1(sunX + Math.cos(a - w) * r1)} ${f1(sunY + Math.sin(a - w) * r1)}L${f1(sunX + Math.cos(a) * r2)} ${f1(sunY + Math.sin(a) * r2)}L${f1(sunX + Math.cos(a + w) * r1)} ${f1(sunY + Math.sin(a + w) * r1)}Z`} />; })}</g>}
          <circle cx={f1(sunX)} cy={f1(sunY)} r={f1(sunR * 1.25)} fill={sunCore} opacity={f1(0.25 + alt * 0.2)} />
          <circle cx={f1(sunX)} cy={f1(sunY)} r={f1(sunR)} fill={`url(#${uid}sun)`} />
        </g>
      )}
      {ceilShow > 0.01 && <rect width={W} height={f1(g.horizon)} fill={`url(#${uid}ceil)`} />}
      {deckShow > 0.01 && g.deckClouds.map((c, i) => <Cloud key={`d${i}`} c={c} W={W} fill={deckFill} opacity={f1(deckShow * pal.cloud[1] * 95) / 100} speed={speed} />)}
      {g.clouds.map((c, i) => <Cloud key={i} c={c} W={W} fill={pal.cloud[0]} opacity={f1(pal.cloud[1] * 100) / 100} speed={speed} />)}
      {L?.storm && <path className="sc-bolt" d={g.bolt} fill="none" stroke="#F4F7FB" strokeWidth={Math.max(1.2, 2.2 * k)} strokeLinejoin="round" strokeLinecap="round" />}
      {pal.birds > 0.05 && g.flocks.map((f, i) => <Flock key={i} f={f} W={W} color={birdColor} opacity={f1(pal.birds * 90) / 100} />)}
      {festival?.kind === 'lights-fireworks' && night > 0.45 && <g>{g.bursts.map((b, i) => <g key={i} className="sc-burst" style={{ '--d': `${f1(b.d)}s`, transformOrigin: `${f1(b.x)}px ${f1(b.y)}px` }}>{Array.from({ length: 16 }, (_, j) => { const a = (j / 16) * Math.PI * 2; const c = Math.cos(a); const sn = Math.sin(a); return <g key={j}><path d={`M${f1(b.x + c * b.r * 0.3)} ${f1(b.y + sn * b.r * 0.3)}L${f1(b.x + c * b.r * 0.92)} ${f1(b.y + sn * b.r * 0.92)}`} stroke={b.c} strokeWidth={f1(Math.max(0.8, 1.1 * k))} strokeLinecap="round" opacity="0.85" /><circle cx={f1(b.x + c * b.r)} cy={f1(b.y + sn * b.r)} r={f1(Math.max(0.9, 1.3 * k))} fill="#FFFFFF" /></g>; })}<circle cx={f1(b.x)} cy={f1(b.y)} r={f1(3 * k)} fill={b.c} opacity="0.7" /></g>)}</g>}

      {/* the city across the river, its lights and the haze on the horizon */}
      <g className="sc-far"><path d={g.farD} fill={pal.far} />{lights > 0.05 && winD && <path d={winD} fill="#FFD58A" opacity={f1(clamp(lights, 0.2, 1) * 90) / 100} />}{lights > 0.05 && cityLit.filter((w) => w.f).map((w, i) => <rect key={i} className="sc-win-flicker" x={f1(w.x)} y={f1(w.y)} width={f1(2.4 * kw)} height={f1(2.6 * k)} fill="#FFD58A" />)}{night > 0.3 && g.spires.map((sp, i) => <circle key={i} className="sc-beacon" style={{ animationDelay: `${i * 0.7}s` }} cx={f1(sp.x)} cy={f1(sp.y)} r={f1(Math.max(1.1, 1.5 * k))} fill="#FF4D4D" />)}</g>
      <rect x="0" y={f1(g.horizon - 30 * k)} width={W} height={f1(36 * k)} fill={`url(#${uid}haze)`} />
      <path d={g.farBankD} fill={mix(pal.far, pal.near, 0.32)} />
      {/* the bridge and its traffic */}
      <g className="sc-bridge" stroke={pal.mid} fill="none" strokeLinecap="round">
        <path d={g.bridge.trussD} strokeWidth={f1(Math.max(0.6, 0.9 * kw))} opacity="0.85" /><path d={g.bridge.chordD} strokeWidth={f1(Math.max(1.4, 2.2 * kw))} /><path d={g.bridge.towers} fill={pal.mid} stroke="none" />
        <path d={`M${f1(g.bridge.x0 - 6 * kw)} ${f1(g.bridge.deck)}H${f1(g.bridge.x1 + 6 * kw)}`} strokeWidth={f1(Math.max(1.6, 2.6 * k))} />
        {night > 0.3 && g.bridge.lamps.map((l, i) => <circle key={i} className="sc-beacon" style={{ animationDelay: `${i * 1.1}s` }} cx={f1(l.x)} cy={f1(l.y)} r={f1(Math.max(1, 1.4 * k))} fill="#FF4D4D" stroke="none" />)}
      </g>
      <g className="sc-cars">{g.cars.map((c, i) => <g key={i} className="sc-car" style={{ '--dur': `${f1(c.dur)}s`, '--d': `${f1(c.d)}s`, '--from': `${f1(c.dir > 0 ? g.bridge.x0 : g.bridge.x1)}px`, '--to': `${f1(c.dir > 0 ? g.bridge.x1 : g.bridge.x0)}px` }}><rect x={f1(-2.2 * c.s)} y={f1(g.bridge.deck - (c.dir > 0 ? 3.2 : 2.1) * g.k)} width={f1(4.4 * c.s)} height={f1(1.8 * g.k)} rx="0.6" fill={mix(pal.mid, '#000000', 0.2)} />{carLights && <circle cx={f1(c.dir * 2.6 * c.s)} cy={f1(g.bridge.deck - (c.dir > 0 ? 2.3 : 1.2) * g.k)} r={f1(Math.max(0.9, 1.1 * g.k))} fill={c.dir > 0 ? '#FFF2C6' : '#FF5A4D'} />}</g>)}</g>

      {/* the river: colour from the sky, the city mirrored, the path of light, ripples and a boat */}
      <rect x="0" y={f1(g.horizon)} width={W} height={f1(g.bankTop - g.horizon + 2)} fill={`url(#${uid}water)`} />
      <g mask={`url(#${uid}reflMask)`} opacity="0.4" filter={`url(#${uid}blur)`}><g transform={`translate(0 ${f1(g.horizon * 2 + 2)}) scale(1 -1)`}><path d={g.farD} fill={mix(pal.far, pal.water[1], 0.35)} />{lights > 0.05 && winD && <path d={winD} fill="#FFD58A" opacity={f1(clamp(lights, 0.2, 1) * 70) / 100} />}<path d={g.bridge.chordD} stroke={pal.mid} strokeWidth={f1(Math.max(1.4, 2.2 * kw))} fill="none" /></g></g>
      {g.waves.map((w, i) => <path key={i} className="sc-wave" style={{ '--dur': `${f1(w.dur)}s` }} d={`M${f1(w.x)} ${f1(w.y)}h${f1(w.w)}`} stroke={mix(pal.water[0], '#FFFFFF', 0.35)} strokeOpacity="0.35" strokeWidth={f1(Math.max(0.6, 0.8 * k))} strokeLinecap="round" />)}
      {glitter.length > 0 && glitterA > 0.03 && <g opacity={f1(glitterA * 100) / 100}>{glitter.map((gl, i) => <rect key={i} className="sc-glint" style={{ '--d': `${f1(gl.d)}s` }} x={f1(gl.x)} y={f1(gl.y)} width={f1(gl.w)} height={f1(Math.max(0.8, 1.1 * k))} rx="0.6" fill={glitterC} />)}</g>}
      {L && L.rain > 0.05 && <g className="sc-ripples" stroke={mix(pal.water[0], '#FFFFFF', 0.5)} fill="none">{g.ripples.map((r, i) => <ellipse key={i} className="sc-ripple" style={{ '--d': `${f1(r.d)}s` }} cx={f1(r.x)} cy={f1(r.y)} rx={f1(r.r)} ry={f1(r.r * 0.32)} strokeWidth="0.8" />)}</g>}
      <Boat b={g.boat} W={W} fill={mix(pal.near, '#000000', 0.15)} lantern={lampGlow} lampId={`${uid}lamp`} />

      <rect width={W} height={f1(g.bankTop)} fill={`url(#${uid}shadeX)`} />

      {/* the near bank: trees, lamps, the promenade, the office */}
      {g.trees.map((t, i) => <Tree key={i} t={t} fill={mix(pal.near, '#000000', 0.1)} />)}
      <rect x="0" y={f1(g.bankTop)} width={W} height={f1(H - g.bankTop + 2)} fill={pal.near} />
      <path d={`M0 ${f1(g.bankTop + 0.5)}H${W}`} stroke={mix(pal.near, pal.sky[3], 0.35)} strokeWidth={f1(Math.max(0.8, 1.2 * k))} />
      {g.lamps.map((l, i) => <g key={i}><path d={`M${f1(l.x)} ${f1(g.bankTop)}V${f1(l.y)}h${f1(4 * kw)}`} stroke={mix(pal.near, pal.far, 0.2)} strokeWidth={f1(Math.max(0.8, 1.1 * kw))} fill="none" />{lampGlow > 0.05 && <><circle cx={f1(l.x + 4 * kw)} cy={f1(l.y + 1.5 * k)} r={f1(16 * k)} fill={`url(#${uid}lamp)`} opacity={f1(lampGlow * 85) / 100} /><circle cx={f1(l.x + 4 * kw)} cy={f1(l.y + 1.2 * k)} r={f1(Math.max(1, 1.4 * k))} fill="#FFE7B8" opacity={f1(lampGlow * 100) / 100} /></>}</g>)}
      {festival && /lights/.test(festival.kind) && <g>{Array.from({ length: Math.round(W / 22) }, (_, i) => <circle key={i} className={`sc-bulb b${i % 3}`} cx={f1(i * 22 + 8)} cy={f1(g.bankTop - 2 + (i % 2) * 2)} r={f1(Math.max(1, 1.3 * k))} fill={['#FFD36E', '#FF7AA8', '#7FD7FF'][i % 3]} />)}</g>}
      <Office g={g} pal={pal} uid={uid} lit={lit} night={night} brand={brand} market={market} festival={festival} look={L} />
      {pal.flies > 0.03 && <g opacity={f1(pal.flies * 100) / 100}>{g.flies.map((fl, i) => <g key={i} className={`sc-fly ${fl.path}`} style={{ '--d': `${f1(-fl.d)}s`, '--mdur': `${f1(fl.mdur)}s` }}><circle className="sc-fly-glow" cx={f1(fl.x)} cy={f1(fl.y)} r={f1(Math.max(5, 8 * k))} fill={`url(#${uid}fly)`} style={{ '--d': `${f1(-fl.d / 2)}s`, '--dur': `${f1(fl.dur)}s` }} /><circle cx={f1(fl.x)} cy={f1(fl.y)} r={f1(Math.max(1.1, 1.5 * k))} fill="#FFF7EC" /></g>)}</g>}
    </svg>
  );
}

/** Rain, snow, fog, smog and lightning: soft layers over the drawing. */
function WeatherLayers({ L, h, night }) {
  const dir = Number.isFinite(L.windDir) && L.windDir < 180 ? -1 : 1; const slant = clamp(5 + L.wind * 0.5, 5, 24); const extra = Math.ceil(h * Math.tan((slant * Math.PI) / 180)) + 24; const a = (v) => f1(clamp(v, 0, 1) * 100) / 100;
  return (
    <div className="sc-wx" aria-hidden="true">
      {L.smog > 0.02 && <div className="sc-smog" style={{ '--a': a(L.smog), '--c': night > 0.5 ? '72,64,52' : '199,178,140' }} />}
      {L.fog > 0.05 && <div className="sc-fog" style={{ '--a': a(L.fog), '--c': night > 0.5 ? '62,74,96' : '226,231,240' }}><i /><i /></div>}
      {L.rain > 0.02 && <div className={`sc-rain${L.rain >= 0.75 ? ' heavy' : L.rain < 0.4 ? ' light' : ''}`} style={{ '--a': a(0.38 + L.rain * 0.55) }}><div className="sc-tilt" style={{ left: -extra, right: -extra, transform: `skewX(${f1(dir * slant)}deg)` }}><i className="far" /><i className="near" /></div></div>}
      {L.snow > 0.02 && <div className="sc-snow" style={{ '--a': a(0.55 + L.snow * 0.45) }}><div className="sc-tilt" style={{ left: -extra, right: -extra, transform: `skewX(${f1(dir * slant * 0.5)}deg)` }}><i className="far" /><i className="near" /></div></div>}
      {L.storm && <div className="sc-flash" />}
    </div>
  );
}

/** A scrolling line of live numbers along the bottom of the scene. */
function Ticker({ items }) {
  const inner = useRef(null); const [dur, setDur] = useState(40);
  const text = items.filter(Boolean);
  useLayoutEffect(() => { const el = inner.current; if (!el) return; const w = el.scrollWidth / 2; setDur(Math.max(18, Math.round(w / 45))); }, [text.map((x) => x.text).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!text.length) return null;
  const row = (key) => <span className="sc-tk-row" key={key} aria-hidden={key === 'b' ? 'true' : undefined}>{text.map((t, i) => <span key={i} className={`sc-tk-item ${t.tone || ''}`}>{t.dot && <i style={{ background: t.dot }} />}{t.text}</span>)}</span>;
  return <div className="sc-ticker" role="marquee" aria-label={text.map((t) => t.text).join('. ')}><div className="sc-tk-track" ref={inner} style={{ '--dur': `${dur}s` }}>{row('a')}{row('b')}</div></div>;
}

// ---------------------------------------------------------------- component
/**
 * <DayScene variant="hero" mode="staff" ticker={(s) => [...]}>{(s) => content}</DayScene>
 * variant: hero (home banner), card (client app), full (sign-in background). mode: staff, client or public.
 * Children and ticker may be functions receiving { period, tone, minutes, times, market, data, look, night }.
 */
export default function DayScene({ variant = 'hero', mode = 'staff', className = '', brand, ticker, children }) {
  const ref = useRef(null); const [size, setSize] = useState(null); const uid = `sc${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  useLayoutEffect(() => { const el = ref.current; if (!el) return undefined; const measure = () => { const w = Math.max(1, el.clientWidth); const h = Math.max(1, el.clientHeight); setSize((o) => (o && o.w === w && o.h === h ? o : { w, h })); }; measure(); if (typeof ResizeObserver === 'undefined') return undefined; const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect(); }, []);
  const now = useSceneClock(); const live = useScene(mode); const data = live.data;
  const minutes = sceneMinutes(now); const day = istParts(now).key; const office = data?.office || { lat: 23.52, lon: 87.31 };
  const times = useMemo(() => sunTimes(new Date(`${day}T12:00:00+05:30`), { lat: office.lat, lng: office.lon }), [day, office.lat, office.lon]);
  const look = useMemo(() => weatherLook(data?.weather), [data?.weather]);
  const basePal = useMemo(() => paletteAt(minutes, times), [minutes, times]); const pal = useMemo(() => weatherPalette(basePal, look), [basePal, look]);
  const geo = useMemo(() => (size ? buildGeometry(size.w, size.h, variant) : null), [size, variant]);
  const market = useMemo(() => marketState(now, data?.market?.cfg || {}, previewing() ? minutes : null), [now, data?.market?.cfg, minutes]);
  const period = periodFor(minutes, times); const tone = toneFor(pal); const night = nightness(pal);
  const total = geo ? geo.tower.windows.length : 0; const book = data?.book;
  // one lit window for each colleague on duty; with no numbers (sign-in, clients) a believable working day
  const lit = book ? clamp(Math.round(book.onDuty), 0, total) : Math.round(total * (minutes >= 570 && minutes <= 1140 ? 0.55 : minutes > 1140 && minutes < 1320 ? 0.12 : 0.03));
  const ctx = { period, tone, minutes, times, market, data, look, night, weather: data?.weather, festival: data?.festival, askable: live.askable };
  const content = typeof children === 'function' ? children(ctx) : children; const items = typeof ticker === 'function' ? ticker(ctx) : ticker;
  const wxClass = look ? ` wx-${look.kind}${look.smog > 0.3 ? ' wx-smog' : ''}` : '';
  return (
    <div ref={ref} className={`sc sc-${variant} sc-${period} tone-${tone}${wxClass} ${className}`.trim()} data-period={period} data-weather={look?.kind || undefined} data-market={market.state}>
      {geo && <SceneArt g={geo} pal={pal} m={minutes} times={times} uid={uid} look={look} lit={lit} brand={brand} market={market} festival={data?.festival} />}
      {geo && look && <WeatherLayers L={look} h={geo.H} night={nightness(basePal)} />}
      {content && <div className="sc-content">{content}</div>}
      {items && items.length > 0 && <Ticker items={items} />}
    </div>
  );
}

export { fmtTickerNumber };

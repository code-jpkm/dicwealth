'use client';
// Visual building blocks, drawn in SVG with no chart library: animated numbers, sparklines, area and bar charts with
// hover read-outs, donuts, progress rings, a heat map, a money-flow (Sankey) diagram, a tree map and a funnel.
// Colours come from the theme (light and dark), and every animation stops when the person asks for reduced motion.
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { fmtVal } from './kit.jsx';

export const PALETTE = ['#2f5bea', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#84cc16', '#ec4899', '#64748b', '#0ea5e9'];
export const colorAt = (i, c) => c || PALETTE[i % PALETTE.length];
const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const calm = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Short money and number labels for axes and tight spaces: ₹4.2 Cr, ₹38 L, 12.5K. */
export function short(v, fmt = 'num') {
  const x = n0(v); const a = Math.abs(x); const rupee = fmt === 'inr' || fmt === 'inr0';
  if (fmt === 'pct') return `${(x * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0)}%`;
  if (fmt === 'pp') return `${x.toFixed(1)}%`;
  const s = a >= 1e7 ? `${(x / 1e7).toFixed(a >= 1e9 ? 0 : 2)} Cr` : a >= 1e5 ? `${(x / 1e5).toFixed(a >= 1e6 ? 1 : 2)} L` : a >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : `${Math.round(x * 10) / 10}`;
  return rupee ? `₹${s}` : s;
}
const show = (v, fmt) => (fmt === 'pp' ? `${n0(v).toFixed(1)}%` : fmt === 'short' ? short(v) : fmt === 'inrs' ? short(v, 'inr') : fmtVal(v, fmt || 'num'));

/** Width of an element, kept up to date. */
export function useWidth(init = 600) {
  const ref = useRef(null); const [w, setW] = useState(init);
  useEffect(() => { const el = ref.current; if (!el || typeof ResizeObserver === 'undefined') return undefined; const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width)))); ro.observe(el); return () => ro.disconnect(); }, []);
  return [ref, w];
}
/** True once the element has scrolled into view, so charts animate when they are seen. */
function useSeen() {
  const ref = useRef(null); const [seen, setSeen] = useState(false);
  useEffect(() => { const el = ref.current; if (!el) return undefined; if (calm() || typeof IntersectionObserver === 'undefined') { setSeen(true); return undefined; } const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold: 0.15 }); io.observe(el); return () => io.disconnect(); }, []);
  return [ref, seen];
}

/** A number that counts up to its value. */
export function CountUp({ value, fmt = 'num', ms = 900, className }) {
  const target = n0(value); const [v, setV] = useState(calm() ? target : 0); const from = useRef(calm() ? target : 0);
  useEffect(() => {
    if (calm()) { setV(target); return undefined; }
    const start = performance.now(); const a = from.current; let raf = 0;
    const step = (t) => { const p = Math.min(1, (t - start) / ms); const e = 1 - (1 - p) ** 3; setV(a + (target - a) * e); if (p < 1) raf = requestAnimationFrame(step); else from.current = target; };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  const whole = fmt === 'num' || fmt === 'count';
  return <span className={className}>{value == null || value === '' ? '–' : show(whole ? Math.round(v) : v, fmt === 'count' ? 'num' : fmt)}</span>;
}

/** A change chip: ▲ 4.2% in green or ▼ 1.1% in red. */
export function Delta({ value, suffix = '%', digits = 1, invert = false }) {
  if (value == null || !Number.isFinite(Number(value))) return null; const v = Number(value); const up = invert ? v < 0 : v > 0; const flat = Math.abs(v) < 0.05;
  return <span className={`delta ${flat ? 'flat' : up ? 'up' : 'down'}`}>{flat ? '•' : v > 0 ? '▲' : '▼'} {Math.abs(v).toFixed(digits)}{suffix}</span>;
}

/** A small trend line for a stat card. */
export function Spark({ data = [], color = 'var(--accent)', h = 36, w = 120, fill = true }) {
  const id = useId().replace(/:/g, ''); const vals = data.map(n0); if (vals.length < 2) return null;
  const lo = Math.min(...vals); const hi = Math.max(...vals); const span = hi - lo || 1;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 3 - ((v - lo) / span) * (h - 6)]);
  const d = smooth(pts);
  return <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={`sg${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>{fill && <path d={`${d} L${w},${h} L0,${h} Z`} fill={`url(#sg${id})`} />}<path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" /></svg>;
}
function smooth(pts) {
  if (!pts.length) return ''; let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1]; const [x1, y1] = pts[i]; const cx = (x0 + x1) / 2; d += ` C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`; }
  return d;
}
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }

/**
 * Area chart. series: [{ name, values: [number], color, dashed }], labels: x labels. Hover shows every series at that point.
 * markers: [{ index, label }] draws a dotted line with a note (for example "Today" or "Goal").
 */
export function Area({ series = [], labels = [], fmt = 'num', height = 230, legend = true, markers = [], yMin }) {
  const [ref, W] = useWidth(); const [seenRef, seen] = useSeen(); const id = useId().replace(/:/g, ''); const [hover, setHover] = useState(null);
  const n = Math.max(0, ...series.map((s) => s.values.length)); const L = 52, R = 14, T = 14, B = 28; const H = height;
  const all = series.flatMap((s) => s.values.map(n0)); if (!n || !all.length) return <div className="empty">Nothing to show yet.</div>;
  const lo = yMin ?? Math.min(0, ...all); const hi = niceMax(Math.max(...all)); const span = hi - lo || 1;
  const X = (i) => L + (n === 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R)); const Y = (v) => T + (1 - (n0(v) - lo) / span) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * span); const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 74))));
  const move = (e) => { const r = e.currentTarget.getBoundingClientRect(); const x = e.clientX - r.left; const i = Math.round(((x - L) / Math.max(1, W - L - R)) * (n - 1)); setHover(Math.max(0, Math.min(n - 1, i))); };
  return <div className="viz-area" ref={(el) => { ref.current = el; seenRef.current = el; }}>
    {legend && series.length > 1 && <div className="viz-legend">{series.map((s, i) => <span key={i}><i style={{ background: colorAt(i, s.color), opacity: s.dashed ? 0.6 : 1 }} />{s.name}</span>)}</div>}
    <svg width={W} height={H} onMouseMove={move} onMouseLeave={() => setHover(null)} role="img" aria-label={series.map((s) => s.name).join(', ')}>
      <defs>{series.map((s, i) => <linearGradient key={i} id={`ag${id}${i}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={colorAt(i, s.color)} stopOpacity={s.dashed ? 0.06 : 0.26} /><stop offset="1" stopColor={colorAt(i, s.color)} stopOpacity="0" /></linearGradient>)}</defs>
      {ticks.map((t, i) => <g key={i}><line x1={L} x2={W - R} y1={Y(t)} y2={Y(t)} className="viz-grid" /><text x={L - 8} y={Y(t) + 4} textAnchor="end" className="viz-tick">{short(t, fmt === 'inr' || fmt === 'inrs' ? 'inr' : 'num')}</text></g>)}
      {labels.map((l, i) => (i % every === 0 || i === n - 1) && <text key={i} x={X(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="viz-tick">{l}</text>)}
      {series.map((s, si) => { const pts = s.values.map((v, i) => [X(i), Y(v)]); const d = smooth(pts); const c = colorAt(si, s.color);
        return <g key={si} className={seen ? 'viz-in' : 'viz-wait'}>{!s.noFill && <path d={`${d} L${X(pts.length - 1)},${Y(lo)} L${X(0)},${Y(lo)} Z`} fill={`url(#ag${id}${si})`} className="viz-fill" />}<path d={d} fill="none" stroke={c} strokeWidth={s.dashed ? 2 : 2.6} strokeDasharray={s.dashed ? '6 6' : undefined} strokeLinecap="round" pathLength={s.dashed ? undefined : 1} className={s.dashed ? '' : 'viz-draw'} /></g>; })}
      {markers.map((m, i) => m.index >= 0 && m.index < n && <g key={i}><line x1={X(m.index)} x2={X(m.index)} y1={T} y2={H - B} className="viz-mark" /><text x={X(m.index) + 6} y={T + 12} className="viz-mark-t">{m.label}</text></g>)}
      {hover != null && <g><line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} className="viz-cross" />{series.map((s, si) => s.values[hover] != null && <circle key={si} cx={X(hover)} cy={Y(s.values[hover])} r="5" fill="var(--solid)" stroke={colorAt(si, s.color)} strokeWidth="2.5" />)}</g>}
    </svg>
    {hover != null && <div className="viz-tip" style={{ left: Math.min(W - 170, Math.max(0, X(hover) - 80)) }}><b>{labels[hover] ?? hover + 1}</b>{series.map((s, si) => s.values[hover] != null && <div key={si}><i style={{ background: colorAt(si, s.color) }} />{s.name}<span>{show(s.values[hover], fmt)}</span></div>)}</div>}
  </div>;
}

/** Vertical bars with hover read-outs. data: [{ label, value, color, note }]. highlight: 'max', 'last' or an index. */
export function VBars({ data = [], fmt = 'num', height = 220, highlight = 'max', color = 'var(--accent)', onPick }) {
  const [ref, W] = useWidth(); const [seenRef, seen] = useSeen(); const [hover, setHover] = useState(null); const id = useId().replace(/:/g, '');
  if (!data.length) return <div className="empty">Nothing to show yet.</div>;
  const L = 44, R = 8, T = 18, B = 30; const H = height; const max = niceMax(Math.max(1, ...data.map((d) => n0(d.value))));
  const slot = (W - L - R) / data.length; const bw = Math.max(6, Math.min(46, slot * 0.62)); const hi = highlight === 'max' ? data.reduce((b, d, i) => (n0(d.value) > n0(data[b].value) ? i : b), 0) : highlight === 'last' ? data.length - 1 : highlight;
  const Y = (v) => T + (1 - n0(v) / max) * (H - T - B); const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor((W - L - R) / 58))));
  return <div className="viz-area" ref={(el) => { ref.current = el; seenRef.current = el; }}>
    <svg width={W} height={H} role="img">
      <defs><linearGradient id={`vb${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} /><stop offset="1" stopColor={color} stopOpacity=".55" /></linearGradient></defs>
      {[0, 0.5, 1].map((f, i) => <g key={i}><line x1={L} x2={W - R} y1={Y(max * f)} y2={Y(max * f)} className="viz-grid" /><text x={L - 8} y={Y(max * f) + 4} textAnchor="end" className="viz-tick">{short(max * f, fmt === 'inr' ? 'inr' : 'num')}</text></g>)}
      {data.map((d, i) => { const x = L + slot * i + (slot - bw) / 2; const y = Y(d.value); const h = Math.max(2, H - B - y); const on = hover === i || (hover == null && i === hi);
        return <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={onPick ? () => onPick(d, i) : undefined} style={{ cursor: onPick ? 'pointer' : 'default' }}>
          <rect x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" />
          <rect x={x} y={y} width={bw} height={h} rx={Math.min(10, bw / 2)} fill={d.color || (on ? `url(#vb${id})` : 'color-mix(in srgb, var(--accent) 22%, transparent)')} className={`viz-bar ${seen ? 'viz-grow' : 'viz-wait'}`} style={{ transformOrigin: `${x + bw / 2}px ${H - B}px`, animationDelay: `${i * 35}ms` }} />
          {(i % every === 0 || i === data.length - 1) && <text x={x + bw / 2} y={H - 9} textAnchor="middle" className="viz-tick">{d.label}</text>}
        </g>; })}
    </svg>
    {hover != null && <div className="viz-tip" style={{ left: Math.min(W - 170, Math.max(0, L + slot * hover + slot / 2 - 80)) }}><b>{data[hover].label}</b><div>{data[hover].note || 'Value'}<span>{show(data[hover].value, fmt)}</span></div></div>}
  </div>;
}

/** Ranked horizontal bars. data: [{ label, value, sub, link, color }]. */
export function HBars({ data = [], fmt = 'num', onPick, rank = false, max: maxIn }) {
  const [ref, seen] = useSeen(); if (!data.length) return <div className="empty">Nothing to show yet.</div>;
  const max = maxIn || Math.max(1, ...data.map((d) => Math.abs(n0(d.value))));
  return <div className="hbars" ref={ref}>{data.map((d, i) => { const pct = Math.max(1.5, (Math.abs(n0(d.value)) / max) * 100);
    return <div key={i} className={`hbar ${onPick || d.link ? 'click' : ''}`} onClick={onPick ? () => onPick(d, i) : undefined}>
      <div className="hb-top">{rank && <span className="hb-rank">{i + 1}</span>}<span className="hb-l">{d.label}{d.sub && <small>{d.sub}</small>}</span><b className="num">{show(d.value, fmt)}</b></div>
      <div className="hb-track"><i className={seen ? 'viz-wgrow' : 'viz-wait'} style={{ width: `${pct}%`, background: d.color || `linear-gradient(90deg, ${colorAt(i)}cc, ${colorAt(i)})`, animationDelay: `${i * 45}ms` }} /></div>
    </div>; })}</div>;
}

/** Donut with a centre read-out and a legend; hovering a slice or a legend line shows it in the centre. */
export function Donut2({ data = [], fmt = 'num', size = 176, center, legend = true, thick = 18 }) {
  const [ref, seen] = useSeen(); const [hover, setHover] = useState(null);
  const rows = data.filter((d) => n0(d.value) > 0); const total = rows.reduce((a, d) => a + n0(d.value), 0);
  if (!total) return <div className="empty">Nothing to show yet.</div>;
  const r = (size - thick) / 2 - 2; const C = 2 * Math.PI * r; let acc = 0; const gap = rows.length > 1 ? Math.min(6, C * 0.008) : 0;
  const h = hover != null ? rows[hover] : null;
  return <div className="donut2" ref={ref}>
    <div className="d2-chart" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--hover)" strokeWidth={thick} />
        {rows.map((d, i) => { const len = (n0(d.value) / total) * C; const off = acc; acc += len;
          return <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={colorAt(i, d.color)} strokeWidth={hover === i ? thick + 6 : thick} strokeLinecap="butt"
            strokeDasharray={`${Math.max(0.5, len - gap)} ${C}`} strokeDashoffset={-off} transform={`rotate(-90 ${size / 2} ${size / 2})`}
            className={seen ? 'd2-seg in' : 'd2-seg'} style={{ transitionDelay: `${i * 70}ms`, opacity: hover == null || hover === i ? 1 : 0.35 }}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />; })}
      </svg>
      <div className="d2-mid">{h ? <><b className="num">{show(h.value, fmt)}</b><small>{h.label} · {((n0(h.value) / total) * 100).toFixed(0)}%</small></> : <><b className="num">{center?.value != null ? show(center.value, center.fmt || fmt) : show(total, fmt)}</b><small>{center?.label || 'Total'}</small></>}</div>
    </div>
    {legend && <div className="d2-legend">{rows.map((d, i) => <div key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} className={hover === i ? 'on' : ''}><i style={{ background: colorAt(i, d.color) }} /><span>{d.label}</span><b className="num">{show(d.value, fmt)}</b><em>{((n0(d.value) / total) * 100).toFixed(0)}%</em></div>)}</div>}
  </div>;
}

/** A progress ring, for goals and targets. */
export function Ring({ value = 0, max = 100, size = 96, label, sub, color = 'var(--accent)', thick = 10, children }) {
  const [ref, seen] = useSeen(); const f = Math.max(0, Math.min(1, max ? n0(value) / max : 0)); const r = (size - thick) / 2; const C = 2 * Math.PI * r;
  return <div className="ring" ref={ref} style={{ width: size }}>
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size}><circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--hover)" strokeWidth={thick} /><circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={thick} strokeLinecap="round" strokeDasharray={`${C}`} strokeDashoffset={seen ? C * (1 - f) : C} transform={`rotate(-90 ${size / 2} ${size / 2})`} className="ring-arc" /></svg>
      <div className="ring-mid">{children || <b className="num">{Math.round(f * 100)}%</b>}</div>
    </div>
    {label && <div className="ring-l">{label}</div>}{sub && <div className="ring-s">{sub}</div>}
  </div>;
}

/** Heat map: rows × columns of rounded cells; darker means more. */
export function Heat({ rows = [], cols = [], cells = [], fmt = 'num', color = 'var(--accent)', unit = '' }) {
  const [tip, setTip] = useState(null); const max = Math.max(1, ...cells.flat().map(n0));
  if (!rows.length || !cols.length) return <div className="empty">Nothing to show yet.</div>;
  return <div className="heat"><div className="heat-grid" style={{ gridTemplateColumns: `auto repeat(${cols.length}, minmax(14px, 1fr))` }}>
    <span />{cols.map((c, j) => <span key={j} className="heat-c">{c}</span>)}
    {rows.map((r, i) => <React.Fragment key={i}><span className="heat-r">{r}</span>{cols.map((c, j) => { const v = n0(cells[i]?.[j]); const a = v ? 0.12 + 0.88 * (v / max) : 0;
      return <span key={j} className="heat-cell" style={{ background: v ? `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)` : undefined }} onMouseEnter={() => setTip(`${r} ${c}: ${show(v, fmt)}${unit}`)} onMouseLeave={() => setTip(null)} />; })}</React.Fragment>)}
  </div><div className="heat-foot">{tip || <><span>Less</span>{[0.15, 0.35, 0.6, 0.85, 1].map((a, i) => <i key={i} style={{ background: `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)` }} />)}<span>More</span></>}</div></div>;
}

/**
 * Money flow (Sankey). nodes: [{ id, label, color, col }] (col 0, 1, 2 from left to right); links: [{ from, to, value }].
 * Each node's height is its money; each band is drawn in its source colour.
 */
export function Sankey({ nodes = [], links = [], fmt = 'inr', height = 320, onPick }) {
  const [ref, W] = useWidth(); const [hover, setHover] = useState(null);
  const lay = useMemo(() => {
    const cols = Math.max(1, ...nodes.map((n) => n.col || 0)) + 1; const nw = 14; const pad = 12; const L = 6, R = 6;
    const val = {}; for (const n of nodes) { const out = links.filter((l) => l.from === n.id).reduce((a, l) => a + n0(l.value), 0); const inn = links.filter((l) => l.to === n.id).reduce((a, l) => a + n0(l.value), 0); val[n.id] = Math.max(out, inn, n0(n.value)); }
    const byCol = Array.from({ length: cols }, (_, c) => nodes.filter((n) => (n.col || 0) === c));
    const scale = Math.min(...byCol.map((list) => { const t = list.reduce((a, n) => a + val[n.id], 0); return t ? (height - pad * (list.length - 1)) / t : Infinity; }));
    const pos = {}; byCol.forEach((list, c) => { const t = list.reduce((a, n) => a + val[n.id] * scale, 0) + pad * (list.length - 1); let y = (height - t) / 2; const x = L + (c / Math.max(1, cols - 1)) * (W - L - R - nw);
      for (const n of list) { const h = Math.max(3, val[n.id] * scale); pos[n.id] = { x, y, h, out: 0, in: 0 }; y += h + pad; } });
    const bands = links.filter((l) => pos[l.from] && pos[l.to] && n0(l.value) > 0).map((l, i) => { const a = pos[l.from]; const b = pos[l.to]; const w = n0(l.value) * scale;
      const y0 = a.y + a.out + w / 2; a.out += w; const y1 = b.y + b.in + w / 2; b.in += w; const x0 = a.x + nw; const x1 = b.x; const cx = (x0 + x1) / 2;
      return { i, l, w, d: `M${x0},${y0} C${cx},${y0} ${cx},${y1} ${x1},${y1}` }; });
    return { pos, bands, nw, val };
  }, [nodes, links, W, height]);
  if (!nodes.length) return <div className="empty">Nothing to show yet.</div>;
  const colorOf = (id) => nodes.find((n) => n.id === id)?.color || colorAt(nodes.findIndex((n) => n.id === id));
  return <div className="viz-area sankey" ref={ref}><svg width={W} height={height} role="img" aria-label="Money flow">
    {lay.bands.map((b) => <path key={b.i} d={b.d} fill="none" stroke={colorOf(b.l.from)} strokeWidth={Math.max(1, b.w)} strokeOpacity={hover == null ? 0.28 : hover === b.l.from || hover === b.l.to ? 0.55 : 0.08} className="sk-band" />)}
    {nodes.map((n) => { const p = lay.pos[n.id]; if (!p) return null; const right = p.x > W / 2;
      return <g key={n.id} onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onClick={onPick ? () => onPick(n) : undefined} style={{ cursor: onPick ? 'pointer' : 'default' }}>
        <rect x={p.x} y={p.y} width={lay.nw} height={p.h} rx="4" fill={colorOf(n.id)} />
        {p.h >= 26 ? <><text x={right ? p.x - 8 : p.x + lay.nw + 8} y={p.y + p.h / 2 - 2} textAnchor={right ? 'end' : 'start'} className="sk-l">{n.label}</text>
        <text x={right ? p.x - 8 : p.x + lay.nw + 8} y={p.y + p.h / 2 + 13} textAnchor={right ? 'end' : 'start'} className="sk-v">{show(lay.val[n.id], fmt)}</text></>
          : <text x={right ? p.x - 8 : p.x + lay.nw + 8} y={p.y + p.h / 2 + 4} textAnchor={right ? 'end' : 'start'} className="sk-l sm">{n.label} · {show(lay.val[n.id], fmt)}</text>}
      </g>; })}
  </svg></div>;
}

/** Tree map, coloured by change: items [{ label, value, change, sub }]. */
export function Treemap({ items = [], height = 300, fmt = 'pp', onPick }) {
  const [ref, W] = useWidth(); const rows = items.filter((x) => n0(x.value) > 0).sort((a, b) => n0(b.value) - n0(a.value));
  const rects = useMemo(() => squarify(rows.map((x) => n0(x.value)), 0, 0, W, height), [rows, W, height]);
  if (!rows.length) return <div className="empty">Nothing to show yet.</div>;
  return <div className="treemap" ref={ref} style={{ height }}>{rows.map((x, i) => { const r = rects[i]; if (!r) return null; const ch = n0(x.change); const a = Math.min(1, Math.abs(ch) / 3);
    const bg = ch >= 0 ? `color-mix(in srgb, var(--good) ${Math.round(25 + a * 60)}%, var(--solid))` : `color-mix(in srgb, var(--risk) ${Math.round(25 + a * 60)}%, var(--solid))`;
    return <div key={i} className="tm" style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: bg }} title={`${x.label}: ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`} onClick={onPick ? () => onPick(x) : undefined}>
      {r.w > 54 && r.h > 34 && <><b>{x.label}</b><span>{ch >= 0 ? '+' : ''}{ch.toFixed(2)}%</span>{r.h > 64 && x.sub && <small>{x.sub}</small>}</>}
    </div>; })}</div>;
}
function squarify(values, x, y, w, h) {
  const total = values.reduce((a, b) => a + b, 0); if (!total || w <= 0 || h <= 0) return [];
  const area = values.map((v) => (v / total) * w * h); const out = new Array(values.length); let i = 0; let X = x, Y = y, Wd = w, Ht = h;
  while (i < area.length) {
    const short = Math.min(Wd, Ht); let row = [area[i]]; let j = i + 1;
    const worst = (r) => { const s = r.reduce((a, b) => a + b, 0); const mx = Math.max(...r); const mn = Math.min(...r); return Math.max((short * short * mx) / (s * s), (s * s) / (short * short * mn)); };
    while (j < area.length && worst([...row, area[j]]) <= worst(row)) { row.push(area[j]); j++; }
    const s = row.reduce((a, b) => a + b, 0); const thick = s / short; let off = 0;
    for (let k = 0; k < row.length; k++) { const len = row[k] / thick; out[i + k] = Wd >= Ht ? { x: X, y: Y + off, w: thick, h: len } : { x: X + off, y: Y, w: len, h: thick }; off += len; }
    if (Wd >= Ht) { X += thick; Wd -= thick; } else { Y += thick; Ht -= thick; }
    i = j;
  }
  return out.map((r) => r && { x: r.x + 2, y: r.y + 2, w: Math.max(0, r.w - 4), h: Math.max(0, r.h - 4) });
}

/** Funnel: steps [{ label, value }], each narrower than the last, with the share kept from the first step. */
export function Funnel({ steps = [], fmt = 'num' }) {
  const [ref, seen] = useSeen(); if (!steps.length) return <div className="empty">Nothing to show yet.</div>; const top = Math.max(1, n0(steps[0].value));
  return <div className="funnel" ref={ref}>{steps.map((s, i) => { const f = Math.max(0.08, n0(s.value) / top);
    return <div key={i} className="fn-row"><div className="fn-bar"><i className={seen ? 'viz-wgrow' : 'viz-wait'} style={{ width: `${f * 100}%`, background: colorAt(i), animationDelay: `${i * 80}ms` }} /></div><span className="fn-l">{s.label}</span><b className="num">{show(s.value, fmt)}</b><em>{i ? `${Math.round((n0(s.value) / top) * 100)}%` : ''}</em></div>; })}</div>;
}

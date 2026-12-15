'use client';
// The wealth visualiser: four tools a client can play with (and an advisor can show in a meeting).
//  SIP growth   what a monthly SIP becomes, with a yearly step-up, against what was put in
//  Goal         what a goal will cost then, and the SIP or lump sum that gets there
//  Allocation   a split between equity, debt, gold and cash for a risk profile, and the range it may give
//  Budget       where a month's income goes, drawn as a money-flow picture, against the 50/30/20 guide
// Everything is worked out in the browser. Returns are assumptions, never promises, and every tool says so.
import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from './kit.jsx';
import { Area, Donut2, Ring, Sankey, CountUp, short, colorAt } from './viz.jsx';

const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const inr = (v) => `₹${Math.round(n0(v)).toLocaleString('en-IN')}`;
const keep = (k, v) => { try { localStorage.setItem(`dw_tools_${k}`, JSON.stringify(v)); } catch { /* private mode */ } };
const kept = (k, d) => { try { const v = JSON.parse(localStorage.getItem(`dw_tools_${k}`) || 'null'); return v && typeof v === 'object' ? { ...d, ...v } : d; } catch { return d; } };

/** Month-by-month SIP growth (paid at the start of each month), with a step-up once a year. Returns yearly points. */
export function sipPath({ monthly, years, rate, stepUp = 0, lump = 0 }) {
  const r = n0(rate) / 100 / 12; let value = n0(lump); let invested = n0(lump); let sip = n0(monthly); const out = [{ year: 0, invested, value }];
  for (let m = 1; m <= Math.round(n0(years) * 12); m++) { value = (value + sip) * (1 + r); invested += sip; if (m % 12 === 0) { out.push({ year: m / 12, invested, value }); sip *= 1 + n0(stepUp) / 100; } }
  return out;
}
const sipFor = (target, years, rate) => { const r = n0(rate) / 100 / 12; const n = Math.round(n0(years) * 12); if (!n) return target; return r ? target / ((((1 + r) ** n - 1) / r) * (1 + r)) : target / n; };

function Slider({ label, value, onChange, min, max, step = 1, fmt = (v) => v, suffix = '' }) {
  const pct = ((n0(value) - min) / (max - min)) * 100;
  return <label className="wt-sl"><span className="wt-sl-top"><span>{label}</span><input className="num" value={value} onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))} onBlur={() => onChange(Math.min(max, Math.max(min, n0(value))))} inputMode="decimal" aria-label={label} /><em>{suffix}</em></span>
    <input type="range" min={min} max={max} step={step} value={Math.min(max, Math.max(min, n0(value)))} onChange={(e) => onChange(Number(e.target.value))} style={{ '--p': `${pct}%` }} aria-label={`${label} slider`} />
    <span className="wt-sl-ends"><span>{fmt(min)}</span><span>{fmt(max)}</span></span></label>;
}
const Note = () => <p className="wt-note">Returns here are assumptions, not promises. Mutual fund investments are subject to market risks; read all scheme related documents carefully.</p>;
function Big({ items }) { return <div className="wt-big">{items.map((x, i) => <div key={i} className={x.tone || ''}><span>{x.label}</span><b className="num"><CountUp value={x.value} fmt="inr" /></b>{x.sub && <small>{x.sub}</small>}</div>)}</div>; }

export function SipViz({ start }) {
  const [v, setV] = useState(() => kept('sip', { monthly: start?.sip || 10000, years: 15, rate: 12, stepUp: 10, lump: start?.value || 0, compare: true }));
  useEffect(() => keep('sip', v), [v]); const set = (k) => (x) => setV((s) => ({ ...s, [k]: x }));
  const path = useMemo(() => sipPath(v), [v]); const late = useMemo(() => (v.compare ? sipPath({ ...v, years: Math.max(0, n0(v.years) - 5) }) : null), [v]);
  const end = path[path.length - 1]; const gain = end.value - end.invested; const times = end.invested ? end.value / end.invested : 0;
  const miles = [1e6, 2.5e6, 5e6, 1e7, 5e7].map((t) => ({ t, i: path.findIndex((p) => p.value >= t) })).filter((m) => m.i > 0).slice(0, 3);
  const series = [{ name: 'Your money grows to', values: path.map((p) => Math.round(p.value)) }, { name: 'What you put in', values: path.map((p) => Math.round(p.invested)), color: '#94a3b8', dashed: true }];
  if (late) series.push({ name: 'If you start 5 years later', values: path.map((_, i) => Math.round((late[i - 5] || { value: 0 }).value)), color: '#f59e0b', dashed: true, noFill: true });
  return <div className="wt-tool">
    <div className="wt-in">
      <Slider label="Monthly SIP" value={v.monthly} onChange={set('monthly')} min={500} max={500000} step={500} fmt={(x) => short(x, 'inr')} suffix="₹" />
      <Slider label="For how many years" value={v.years} onChange={set('years')} min={1} max={40} suffix="yrs" />
      <Slider label="Expected return a year" value={v.rate} onChange={set('rate')} min={4} max={18} step={0.5} fmt={(x) => `${x}%`} suffix="%" />
      <Slider label="Raise the SIP every year by" value={v.stepUp} onChange={set('stepUp')} min={0} max={25} fmt={(x) => `${x}%`} suffix="%" />
      <Slider label="Already invested (lump sum)" value={v.lump} onChange={set('lump')} min={0} max={20000000} step={10000} fmt={(x) => short(x, 'inr')} suffix="₹" />
      <label className="wt-check"><input type="checkbox" checked={!!v.compare} onChange={(e) => set('compare')(e.target.checked)} /> Show what waiting 5 years costs</label>
    </div>
    <div className="wt-out">
      <Big items={[{ label: 'You put in', value: end.invested }, { label: 'Growth', value: gain, tone: 'good' }, { label: `After ${v.years} years`, value: end.value, tone: 'hero', sub: times ? `${times.toFixed(1)} times what you put in` : '' }]} />
      <Area series={series} labels={path.map((p) => (p.year ? `Yr ${p.year}` : 'Now'))} fmt="inr" height={260} markers={miles.map((m) => ({ index: m.i, label: short(m.t, 'inr') }))} />
      {late && <div className="wt-callout"><Icon n="warn" s={16} /><span>Starting 5 years later ends at <b>{short(late[late.length - 1].value, 'inr')}</b> instead of <b>{short(end.value, 'inr')}</b>: waiting costs <b>{short(end.value - late[late.length - 1].value, 'inr')}</b>.</span></div>}
      <Note />
    </div>
  </div>;
}

const GOALS = [['Child\'s education', 2500000, 12, 'book'], ['Own home', 8000000, 10, 'home'], ['Retirement', 30000000, 25, 'sunset'], ['Car', 1200000, 5, 'pin'], ['Wedding', 2000000, 8, 'heart'], ['Holiday', 400000, 3, 'sun']];
export function GoalViz() {
  const [v, setV] = useState(() => kept('goal', { name: GOALS[0][0], cost: GOALS[0][1], years: GOALS[0][2], infl: 7, rate: 12, saved: 0, stepUp: 0 }));
  useEffect(() => keep('goal', v), [v]); const set = (k) => (x) => setV((s) => ({ ...s, [k]: x }));
  const future = n0(v.cost) * (1 + n0(v.infl) / 100) ** n0(v.years); const savedThen = n0(v.saved) * (1 + n0(v.rate) / 100) ** n0(v.years); const gap = Math.max(0, future - savedThen);
  const monthly = gap ? sipFor(gap, v.years, v.rate) : 0; const lumpNow = gap / (1 + n0(v.rate) / 100) ** n0(v.years);
  const path = sipPath({ monthly, years: v.years, rate: v.rate, lump: v.saved }); const target = path.map(() => Math.round(future));
  return <div className="wt-tool">
    <div className="wt-in">
      <div className="wt-chips">{GOALS.map(([g, c, y, ic]) => <button key={g} className={v.name === g ? 'on' : ''} onClick={() => setV((s) => ({ ...s, name: g, cost: c, years: y }))}><Icon n={ic} s={14} />{g}</button>)}</div>
      <Slider label="What it costs today" value={v.cost} onChange={set('cost')} min={50000} max={100000000} step={50000} fmt={(x) => short(x, 'inr')} suffix="₹" />
      <Slider label="Years from now" value={v.years} onChange={set('years')} min={1} max={35} suffix="yrs" />
      <Slider label="Prices rise each year by" value={v.infl} onChange={set('infl')} min={2} max={12} step={0.5} fmt={(x) => `${x}%`} suffix="%" />
      <Slider label="Expected return a year" value={v.rate} onChange={set('rate')} min={4} max={16} step={0.5} fmt={(x) => `${x}%`} suffix="%" />
      <Slider label="Already saved for it" value={v.saved} onChange={set('saved')} min={0} max={50000000} step={10000} fmt={(x) => short(x, 'inr')} suffix="₹" />
    </div>
    <div className="wt-out">
      <div className="wt-goal"><Ring value={Math.min(savedThen, future)} max={future || 1} size={132} label="Already covered" color="var(--good)"><b className="num">{future ? Math.round((Math.min(savedThen, future) / future) * 100) : 0}%</b></Ring>
        <Big items={[{ label: `${v.name} will cost`, value: future, sub: `in ${v.years} years, at ${v.infl}% price rise`, tone: 'hero' }, { label: 'SIP needed each month', value: monthly, tone: 'good', sub: monthly ? 'from this month' : 'Already covered' }, { label: 'Or one lump sum today', value: lumpNow }]} /></div>
      <Area series={[{ name: 'Your savings for it', values: path.map((p) => Math.round(p.value)) }, { name: 'The goal', values: target, color: '#f59e0b', dashed: true, noFill: true }]} labels={path.map((p) => (p.year ? `Yr ${p.year}` : 'Now'))} fmt="inr" height={240} />
      <Note />
    </div>
  </div>;
}

const MIX = { Conservative: { Equity: 25, Debt: 55, Gold: 10, Cash: 10 }, Moderate: { Equity: 50, Debt: 35, Gold: 10, Cash: 5 }, Aggressive: { Equity: 75, Debt: 15, Gold: 7, Cash: 3 } };
const RET = { Equity: [12, 18], Debt: [7, 4], Gold: [8, 14], Cash: [4, 1] }; // [expected return %, yearly swing %], long-run assumptions
export function AllocViz({ current }) {
  const [v, setV] = useState(() => kept('alloc', { profile: 'Moderate', mix: MIX.Moderate, amount: current?.total || 1000000, years: 10 }));
  useEffect(() => keep('alloc', v), [v]);
  const setMix = (k, x) => setV((s) => { const val = Math.max(0, Math.min(100, n0(x))); const others = Object.keys(s.mix).filter((o) => o !== k); const rest = others.reduce((a, o) => a + s.mix[o], 0); const left = 100 - val; const mix = { ...s.mix, [k]: val }; for (const o of others) mix[o] = rest ? Math.round((s.mix[o] / rest) * left) : Math.round(left / others.length); const fix = 100 - Object.values(mix).reduce((a, b) => a + b, 0); mix[others[0]] += fix; return { ...s, mix, profile: 'Custom' }; });
  const exp = Object.entries(v.mix).reduce((a, [k, p]) => a + (p / 100) * RET[k][0], 0); const swing = Math.sqrt(Object.entries(v.mix).reduce((a, [k, p]) => a + ((p / 100) * RET[k][1]) ** 2, 0));
  const yrs = Array.from({ length: n0(v.years) + 1 }, (_, i) => i); const amt = n0(v.amount);
  const likely = yrs.map((y) => Math.round(amt * (1 + exp / 100) ** y)); const good = yrs.map((y) => Math.round(amt * (1 + (exp + swing / Math.sqrt(Math.max(1, y))) / 100) ** y)); const poor = yrs.map((y) => Math.round(amt * Math.max(0.2, 1 + (exp - swing / Math.sqrt(Math.max(1, y))) / 100) ** y));
  const risk = swing < 6 ? 'Low' : swing < 10 ? 'Moderate' : swing < 14 ? 'High' : 'Very high';
  return <div className="wt-tool">
    <div className="wt-in">
      <div className="wt-chips">{Object.keys(MIX).map((p) => <button key={p} className={v.profile === p ? 'on' : ''} onClick={() => setV((s) => ({ ...s, profile: p, mix: MIX[p] }))}>{p}</button>)}{v.profile === 'Custom' && <button className="on">Custom</button>}</div>
      {Object.keys(v.mix).map((k, i) => <Slider key={k} label={k} value={v.mix[k]} onChange={(x) => setMix(k, x)} min={0} max={100} fmt={(x) => `${x}%`} suffix="%" />)}
      <Slider label="Amount to invest" value={v.amount} onChange={(x) => setV((s) => ({ ...s, amount: x }))} min={10000} max={100000000} step={10000} fmt={(x) => short(x, 'inr')} suffix="₹" />
      <Slider label="Years" value={v.years} onChange={(x) => setV((s) => ({ ...s, years: x }))} min={1} max={30} suffix="yrs" />
    </div>
    <div className="wt-out">
      <div className="wt-two"><div><h4>This split</h4><Donut2 data={Object.entries(v.mix).map(([k, p], i) => ({ label: k, value: p, color: colorAt(i) }))} fmt="pp" center={{ label: 'Expected a year', value: exp, fmt: 'pp' }} size={170} /></div>
        {current?.parts?.length ? <div><h4>What you hold now</h4><Donut2 data={current.parts} fmt="inrs" size={170} center={{ label: 'Total', value: current.total, fmt: 'inrs' }} /></div> : <div className="wt-risk"><span>Risk</span><b>{risk}</b><div className="wt-meter"><i style={{ width: `${100 - Math.min(100, (swing / 16) * 100)}%` }} /></div><small>A typical year could be {exp.toFixed(1)}% ± {swing.toFixed(1)}%.</small></div>}</div>
      <Area series={[{ name: 'Likely', values: likely }, { name: 'A good run', values: good, color: '#14b8a6', dashed: true, noFill: true }, { name: 'A poor run', values: poor, color: '#ef4444', dashed: true, noFill: true }]} labels={yrs.map((y) => (y ? `Yr ${y}` : 'Now'))} fmt="inr" height={230} />
      <Note />
    </div>
  </div>;
}

const BUDGET = [['rent', 'Rent or home loan EMI', 'need'], ['bills', 'Groceries and bills', 'need'], ['travel', 'Fuel and travel', 'need'], ['insure', 'Insurance', 'need'], ['kids', 'Children and school', 'need'], ['fun', 'Eating out and shopping', 'want'], ['trips', 'Holidays', 'want'], ['sip', 'SIPs', 'save'], ['rainy', 'Emergency fund', 'save'], ['other', 'Other savings', 'save']];
export function BudgetViz() {
  const [v, setV] = useState(() => kept('budget', { income: 100000, rent: 25000, bills: 15000, travel: 6000, insure: 4000, kids: 8000, fun: 12000, trips: 5000, sip: 15000, rainy: 5000, other: 0 }));
  useEffect(() => keep('budget', v), [v]);
  const sum = (g) => BUDGET.filter((b) => b[2] === g).reduce((a, b) => a + n0(v[b[0]]), 0); const need = sum('need'), want = sum('want'), save = sum('save'); const spent = need + want + save; const left = n0(v.income) - spent;
  const inc = Math.max(1, n0(v.income)); const rate = save / inc;
  const nodes = [{ id: 'inc', label: 'Income', col: 0, color: '#2f5bea' }, { id: 'need', label: 'Needs', col: 1, color: '#f59e0b' }, { id: 'want', label: 'Wants', col: 1, color: '#ec4899' }, { id: 'save', label: 'Savings', col: 1, color: '#14b8a6' }, ...(left > 0 ? [{ id: 'left', label: 'Not planned', col: 1, color: '#94a3b8' }] : []),
    ...BUDGET.filter((b) => n0(v[b[0]]) > 0).map((b) => ({ id: b[0], label: b[1], col: 2, color: b[2] === 'need' ? '#fbbf24' : b[2] === 'want' ? '#f472b6' : '#2dd4bf' }))];
  const links = [{ from: 'inc', to: 'need', value: need }, { from: 'inc', to: 'want', value: want }, { from: 'inc', to: 'save', value: save }, ...(left > 0 ? [{ from: 'inc', to: 'left', value: left }] : []), ...BUDGET.filter((b) => n0(v[b[0]]) > 0).map((b) => ({ from: b[2], to: b[0], value: n0(v[b[0]]) }))];
  const tips = []; if (rate < 0.2) tips.push(`Saving ${Math.round(rate * 100)}% of income. Moving ${inr(Math.min(want, 0.2 * inc - save))} a month from wants to a SIP reaches the 20% guide.`); if (need / inc > 0.5) tips.push(`Needs take ${Math.round((need / inc) * 100)}% of income, more than the 50% guide. A cheaper loan or plan may help.`); if (n0(v.rainy) === 0) tips.push('Nothing goes to an emergency fund. Six months of needs set aside comes before riskier investing.'); if (left < 0) tips.push(`The plan spends ${inr(-left)} more than the income.`); if (!tips.length) tips.push('A balanced month: needs within half, savings at a fifth or more.');
  const sip10 = sipPath({ monthly: n0(v.sip), years: 10, rate: 12 }).pop().value;
  return <div className="wt-tool">
    <div className="wt-in">
      <Slider label="Take-home income a month" value={v.income} onChange={(x) => setV((s) => ({ ...s, income: x }))} min={10000} max={2000000} step={1000} fmt={(x) => short(x, 'inr')} suffix="₹" />
      <div className="wt-cats">{BUDGET.map(([k, l, g]) => <label key={k} className={`wt-cat ${g}`}><span>{l}</span><input className="num" value={v[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value.replace(/[^0-9]/g, '') }))} inputMode="numeric" aria-label={l} /></label>)}</div>
    </div>
    <div className="wt-out">
      <div className="wt-goal"><Ring value={Math.max(0, save)} max={inc} size={128} label="Saved of income" color="var(--good)"><b className="num">{Math.round(rate * 100)}%</b></Ring>
        <div className="wt-503020">{[['Needs', need, 0.5, '#f59e0b'], ['Wants', want, 0.3, '#ec4899'], ['Savings', save, 0.2, '#14b8a6']].map(([l, x, g, c]) => <div key={l}><span>{l}</span><div className="wt-bar"><i style={{ width: `${Math.min(100, (x / inc) * 100)}%`, background: c }} /><em style={{ left: `${g * 100}%` }} title={`Guide ${g * 100}%`} /></div><b className="num">{Math.round((x / inc) * 100)}%</b><small>guide {g * 100}%</small></div>)}</div></div>
      <Sankey nodes={nodes} links={links} fmt="inrs" height={300} />
      <div className="wt-tips">{tips.map((t, i) => <p key={i}><Icon n="spark" s={14} />{t}</p>)}{n0(v.sip) > 0 && <p><Icon n="trend" s={14} />Your {inr(v.sip)} a month in SIPs could grow to about <b>{short(sip10, 'inr')}</b> in 10 years at 12% a year.</p>}</div>
      <Note />
    </div>
  </div>;
}

const TABS = [['sip', 'SIP growth', 'trend'], ['goal', 'Goal planner', 'target'], ['alloc', 'Allocation', 'pie'], ['budget', 'Monthly budget', 'flow']];
export default function WealthTools({ start, current, only }) {
  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem('dw_tools_tab') || 'sip'; } catch { return 'sip'; } });
  useEffect(() => { try { sessionStorage.setItem('dw_tools_tab', tab); } catch { /* ignore */ } }, [tab]);
  const list = only ? TABS.filter((t) => only.includes(t[0])) : TABS;
  return <div className="wt">
    <div className="wt-tabs" role="tablist">{list.map(([k, l, ic]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><Icon n={ic} s={15} />{l}</button>)}</div>
    {tab === 'sip' && <SipViz start={start} />}{tab === 'goal' && <GoalViz />}{tab === 'alloc' && <AllocViz current={current} />}{tab === 'budget' && <BudgetViz />}
  </div>;
}

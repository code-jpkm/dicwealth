'use client';
// Autopilot: everything the platform does by itself, as cards you can switch on and off and as flows you can read:
// when it starts, what the platform does, and the one moment a person decides. With what ran today.
import React, { useMemo, useState } from 'react';
import { api, toast, Icon, Btn, Modal, fmtVal } from './kit.jsx';
import { CountUp } from './viz.jsx';

const GROUP_ICON = { Clients: 'users', Data: 'upload', Team: 'user', Money: 'wallet', Compliance: 'shield', Sales: 'trend', Service: 'chat' };
const ago = (iso) => { if (!iso) return 'not yet'; const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 90) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; return `${Math.round(s / 86400)} d ago`; };

export default function Autopilot({ w, onRefresh }) {
  const { stats = {}, items = [], groups = [] } = w; const [g, setG] = useState(''); const [flow, setFlow] = useState(null); const [q, setQ] = useState('');
  const list = useMemo(() => items.filter((x) => (!g || x.group === g) && (!q || `${x.id} ${x.trigger} ${x.does} ${x.human}`.toLowerCase().includes(q.toLowerCase()))), [items, g, q]);
  const toggle = async (x) => { const r = await api('/act/auto.toggle', { body: { id: x.id } }).catch((e) => { toast(e.message, true); return null; }); if (r) { toast(r.msg); onRefresh?.(); } };
  const run = async (x) => { const r = await api('/act/auto.run', { body: { id: x.id } }).catch((e) => { toast(e.message, true); return null; }); if (r) { toast(r.msg); onRefresh?.(); } };
  const hrs = Math.floor((stats.minutesSaved || 0) / 60); const mins = (stats.minutesSaved || 0) % 60;
  return <div className="ap">
    <div className="ap-hero">
      <div className="ap-hero-l"><span className="ap-live"><i />Autopilot is on</span><h2><CountUp value={stats.on} /> of {stats.total} jobs running by themselves</h2><p>{stats.clock} run on the clock and {stats.event} the moment something happens. Each one stops at a single point where a person decides; everything else needs nobody.</p></div>
      <div className="ap-hero-r">
        <div><b className="num"><CountUp value={stats.ranToday} /></b><span>jobs ran today</span></div>
        <div><b className="num"><CountUp value={stats.actionsToday} /></b><span>things done today</span></div>
        <div><b className="num">{hrs ? `${hrs} h ` : ''}{mins} min</b><span>of manual work saved today (estimate: 2 min per thing)</span></div>
        <div className={stats.failedWeek ? 'warn' : ''}><b className="num">{stats.failedWeek || 0}</b><span>needed attention this week</span></div>
      </div>
    </div>
    <div className="ap-bar"><div className="oc-chips"><button className={!g ? 'on' : ''} onClick={() => setG('')}>All {items.length}</button>{groups.map((x) => <button key={x} className={g === x ? 'on' : ''} onClick={() => setG(x)}><Icon n={GROUP_ICON[x] || 'bolt'} s={13} />{x} {items.filter((i) => i.group === x).length}</button>)}</div><input className="oc-tray-q" style={{ margin: 0, width: 240 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a job" /></div>
    <div className="ap-grid">{list.map((x) => <div key={x.id} className={`ap-card ${x.on ? '' : 'off'} ${x.ok === false ? 'bad' : ''}`}>
      <div className="ap-top"><span className="ap-ic"><Icon n={x.clock ? 'cal' : 'bolt'} s={16} /></span><span className="ap-id">{x.id} · {x.group}</span>{x.clock && w.canToggle ? <button className={`sw ${x.on ? 'on' : ''}`} onClick={() => toggle(x)} title={x.on ? 'Switch off' : 'Switch on'} aria-label={x.on ? 'Switch off' : 'Switch on'} /> : <span className="ap-tag">{x.clock ? (x.on ? 'On' : 'Off') : 'On event'}</span>}</div>
      <b className="ap-t">{x.trigger}</b>
      <p className="ap-d">{x.does}</p>
      <div className="ap-h"><Icon n="user" s={13} /><span>{x.human}</span></div>
      <div className="ap-foot"><span>{x.when}</span><span className={x.ok === false ? 'risk' : x.today ? 'good' : ''}>{x.clock ? `${x.ok === false ? 'Failed' : 'Ran'} ${ago(x.lastAt)}` : 'Runs inside the event'}</span></div>
      {x.result && <div className="ap-res" title={x.result}>{x.result}</div>}
      <div className="ap-acts"><Btn sm icon="flow" onClick={() => setFlow(x)}>See the flow</Btn>{x.clock && w.canRun && <Btn sm icon="play" onClick={() => run(x)}>Run now</Btn>}</div>
    </div>)}</div>
    {flow && <Modal title={flow.trigger} sub={`${flow.id} · ${flow.group} · ${flow.when}`} onClose={() => setFlow(null)}>
      <div className="flow">
        <div className="fl-node trig"><span><Icon n={flow.clock ? 'cal' : 'bolt'} s={16} /></span><div><small>Trigger</small><b>{flow.clock ? flow.when : 'When it happens'}</b><p>{flow.trigger}</p></div></div>
        <div className="fl-link"><i /></div>
        <div className="fl-node does"><span><Icon n="sparkle" s={16} /></span><div><small>The platform does it</small><b>Automatically</b><p>{flow.does}</p></div></div>
        <div className="fl-link"><i /></div>
        <div className="fl-node human"><span><Icon n="user" s={16} /></span><div><small>A person steps in only when</small><b>Human decision</b><p>{flow.human}</p></div></div>
        <div className="fl-link"><i /></div>
        <div className="fl-node end"><span><Icon n="check" s={16} /></span><div><small>Result</small><b>{flow.result || 'Shown here after it runs'}</b><p>{flow.lastAt ? `Last run ${fmtVal(flow.lastAt, 'dt')}${flow.ms ? `, took ${(flow.ms / 1000).toFixed(1)} s` : ''}.` : 'Not run yet.'}</p></div></div>
      </div>
    </Modal>}
  </div>;
}

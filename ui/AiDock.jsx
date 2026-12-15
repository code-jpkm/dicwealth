'use client';
// The assistant, on every screen: a panel from the right with a chat, suggestions for the screen you are on, the
// morning brief and "what needs me now". It answers from the firm's own data, within the person's own scope (the same
// answers as AI > Ask anything), and every answer can open the records behind it.
import React, { useEffect, useRef, useState } from 'react';
import { api, Icon, Mic, useApp } from './kit.jsx';
import { Widgets } from './Widgets.jsx';
import { pop } from './sound.js';

const SUGGEST = {
  home: ['Overdue tasks', 'SIPs at risk', 'Client birthdays this week', 'Total AUM'],
  crm: ['Clients without a relationship manager', 'Top 10 clients by SIP', 'Client birthdays this week', 'Redemption risk'],
  mf: ['SIPs at risk', 'Top 10 clients by SIP', 'Redemption risk', 'AUM by advisor'],
  equity: ['Dormant accounts that still hold assets', 'Brokerage this month', 'AUM by advisor'],
  incentives: ['My incentive so far', 'Brokerage this month'],
  desk: ['Open tickets', 'Overdue tasks'], work: ['Overdue tasks', 'Client birthdays this week'], engage: ['Client birthdays this week', 'SIPs at risk'],
  markets: ['Total AUM', 'AUM by advisor'], people: ['Overdue tasks'], finance: ['Brokerage this month', 'Total AUM'],
};
const ALL = ['Top 10 clients by SIP', 'Clients without a relationship manager', 'My incentive so far', 'SIPs at risk', 'Dormant accounts that still hold assets', 'Total AUM', 'AUM by advisor', 'Open tickets', 'Overdue tasks', 'Client birthdays this week', 'Brokerage this month', 'Redemption risk'];

export default function AiDock({ open, onClose, module = 'home', label = '' }) {
  const { user } = useApp() || {}; const [msgs, setMsgs] = useState([]); const [q, setQ] = useState(''); const [busy, setBusy] = useState(false); const end = useRef(null); const box = useRef(null);
  useEffect(() => { if (open) { pop(); setTimeout(() => box.current?.focus(), 120); } }, [open]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);
  const say = async (text, how = 'ask') => {
    const t = String(text || '').trim(); if (!t || busy) return; setQ(''); setMsgs((m) => [...m, { me: true, text: t }]); setBusy(true);
    try {
      let widgets = [];
      if (how === 'brief') widgets = (await api('/tool/ai/brief')).widgets || [];
      else if (how === 'myday') widgets = ((await api('/tool/work/myday')).widgets || []).slice(0, 4);
      else { const r = await api('/act/ai.ask', { body: { q: t, screen: module } }); widgets = r?.show?.widgets || [{ t: 'text', text: r?.msg || 'Done.' }]; }
      setMsgs((m) => [...m, { me: false, widgets }]);
    } catch (e) { setMsgs((m) => [...m, { me: false, error: e.message }]); }
    setBusy(false);
  };
  const first = String(user?.name || '').split(' ')[0];
  const chips = [...new Set([...(SUGGEST[module] || []), ...ALL])].slice(0, 6);
  return <>
    {open && <div className="ai-scrim" onMouseDown={onClose} />}
    <aside className={`ai-dock ${open ? 'open' : ''}`} aria-hidden={!open} role="dialog" aria-label="Assistant">
      <div className="ai-head"><span className="ai-orb"><Icon n="sparkle" s={18} /></span><div style={{ flex: 1, minWidth: 0 }}><b>Ask AI</b><small>{label ? `On ${label}. ` : ''}Answers from your firm's data, within what you may see.</small></div><button className="ib" onClick={onClose} title="Close (Esc)"><Icon n="x" s={16} /></button></div>
      <div className="ai-body">
        {!msgs.length && <div className="ai-hello"><h3>Hi{first ? ` ${first}` : ''}, what do you need?</h3><p>Ask in plain words, or start with one of these.</p>
          <div className="ai-tiles"><button onClick={() => say('Morning brief', 'brief')}><Icon n="sunrise" s={18} /><b>Morning brief</b><small>Today in one read</small></button><button onClick={() => say('What needs me now', 'myday')}><Icon n="target" s={18} /><b>What needs me now</b><small>Your day, in order</small></button><button onClick={() => say('SIPs at risk')}><Icon n="warn" s={18} /><b>SIPs at risk</b><small>Before they stop</small></button><button onClick={() => say('Client birthdays this week')}><Icon n="gift" s={18} /><b>Birthdays</b><small>This week</small></button></div></div>}
        {msgs.map((m, i) => m.me ? <div key={i} className="ai-me">{m.text}</div> : <div key={i} className="ai-it">{m.error ? <div className="alert risk">{m.error}</div> : <Widgets list={m.widgets} stack />}</div>)}
        {busy && <div className="ai-it"><span className="ai-typing"><i /><i /><i /></span></div>}
        <div ref={end} />
      </div>
      <div className="ai-chips">{chips.map((c) => <button key={c} onClick={() => say(c)}>{c}</button>)}</div>
      <form className="ai-in" onSubmit={(e) => { e.preventDefault(); say(q); }}><input ref={box} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything about your clients, book or day" aria-label="Ask anything" /><Mic lang={user?.lang} onText={(t) => say(t)} /><button className="ai-send" disabled={!q.trim() || busy} title="Send"><Icon n="send" s={16} /></button></form>
    </aside>
  </>;
}

'use client';
// The firm's hierarchy as a tree you can move around in: zoom with the buttons or Ctrl + wheel, drag the empty space to
// pan, search to jump to a person, fold teams open and shut. People with the right to change it drag a card onto
// another card to change who that person reports to (their whole team moves with them), or onto the tray to take
// them out. Every move is confirmed first, written to the audit trail, and can be undone from the message that follows.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, toast, Icon, Btn, Modal, Field } from './kit.jsx';
import { short } from './viz.jsx';

const NW = 236, NH = 112, HGAP = 26, VGAP = 64, SGAP = 12, STACK_IN = 30;
const ROLE_HUE = { head: '#2f5bea', advisor: '#14b8a6', associate: '#8b5cf6', ops: '#f59e0b', desk: '#ef4444', support: '#06b6d4', accounts: '#84cc16', hr: '#ec4899', admin: '#0e1116' };
const DEPT_ROLES = ['ops', 'desk', 'support', 'accounts', 'hr'];
const ini = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export default function OrgChart({ w, onRefresh }) {
  const { firm = 'The firm', canEdit = false, roleLabels = {} } = w;
  const people = useMemo(() => (w.people || []).filter((p) => p.code), [w.people]);
  const byCode = useMemo(() => Object.fromEntries(people.map((p) => [p.code, p])), [people]);
  const [collapsed, setCollapsed] = useState(() => new Set((w.people || []).filter((p) => DEPT_ROLES.includes(p.role) && !p.reportsTo).map((p) => `dept:${p.role}`))); // departments start folded, so the tree opens readable
  const [drag, setDrag] = useState(null); const [over, setOver] = useState(null); const [ask, setAsk] = useState(null); const [moveFor, setMoveFor] = useState(null);
  const [q, setQ] = useState(''); const [trayQ, setTrayQ] = useState(''); const [trayRole, setTrayRole] = useState(''); const [focus, setFocus] = useState(null); const [suggest, setSuggest] = useState(null);
  const view = useRef(null); const [tf, setTf] = useState({ x: 40, y: 30, k: 0.9 });

  // ---- the tree: who sits under whom
  const model = useMemo(() => {
    const parent = {}; const kids = {}; const add = (p, c) => { parent[c] = p; (kids[p] = kids[p] || []).push(c); };
    const depts = {};
    for (const p of people) {
      if (p.reportsTo && byCode[p.reportsTo] && p.reportsTo !== p.code) add(p.reportsTo, p.code);
      else if (p.role === 'head') add('__firm', p.code);
      else if (DEPT_ROLES.includes(p.role)) { const d = `dept:${p.role}`; depts[d] = true; add(d, p.code); }
    }
    for (const d of Object.keys(depts)) add('__firm', d);
    // a loop in old data (A under B under A) would hide both: cut it at the first repeat
    for (const code of Object.keys(parent)) { const seen = new Set(); let c = code; while (parent[c] && !seen.has(c)) { seen.add(c); c = parent[c]; } if (seen.has(c) && c !== '__firm') { const i = kids[parent[code]].indexOf(code); kids[parent[code]].splice(i, 1); delete parent[code]; } }
    const placed = new Set(Object.keys(parent)); const tray = people.filter((p) => !placed.has(p.code));
    const roll = {}; const sum = (id) => { if (roll[id]) return roll[id]; const own = byCode[id] || {}; const r = { clients: own.clients || 0, aum: own.aum || 0, sip: own.sip || 0, team: 0, duty: own.onDuty ? 1 : 0 }; for (const k of kids[id] || []) { const s = sum(k); r.clients += s.clients; r.aum += s.aum; r.sip += s.sip; r.team += 1 + s.team; r.duty += s.duty; } roll[id] = r; return r; };
    sum('__firm'); for (const p of tray) sum(p.code);
    const sortKids = (id) => { (kids[id] || []).sort((a, b) => (a.startsWith('dept:') - b.startsWith('dept:')) || (roll[b]?.aum || 0) - (roll[a]?.aum || 0)); (kids[id] || []).forEach(sortKids); };
    sortKids('__firm');
    return { parent, kids, tray, roll };
  }, [people, byCode]);

  const isUnder = useCallback((code, maybeAncestor) => { let c = model.parent[code]; while (c) { if (c === maybeAncestor) return true; c = model.parent[c]; } return false; }, [model]);
  const label = (id) => (id === '__firm' ? firm : id.startsWith('dept:') ? roleLabels[id.slice(5)] || id.slice(5) : byCode[id]?.name || id);

  // ---- layout
  const lay = useMemo(() => {
    const vis = (id) => (collapsed.has(id) ? [] : model.kids[id] || []);
    const size = {}; const measure = (id) => { const ks = vis(id); if (!ks.length) return (size[id] = { w: NW, h: NH }); ks.forEach(measure);
      if (ks.length >= 3 && ks.every((k) => !vis(k).length)) return (size[id] = { w: NW + STACK_IN, h: NH + VGAP * 0.55 + ks.length * (NH + SGAP) - SGAP, stack: true });
      const w = ks.reduce((a, k) => a + size[k].w, 0) + HGAP * (ks.length - 1); return (size[id] = { w: Math.max(NW, w), h: NH + VGAP + Math.max(...ks.map((k) => size[k].h)) }); };
    measure('__firm');
    const pos = {}; const lines = [];
    const place = (id, x, y) => { const s = size[id]; const ks = vis(id);
      if (s.stack) { pos[id] = { x, y }; let cy = y + NH + VGAP * 0.55; for (const k of ks) { pos[k] = { x: x + STACK_IN, y: cy }; lines.push({ k, d: `M${x + 16},${y + NH} L${x + 16},${cy + NH / 2 - 10} Q${x + 16},${cy + NH / 2} ${x + 26},${cy + NH / 2} L${x + STACK_IN},${cy + NH / 2}` }); cy += NH + SGAP; } return; }
      const px = x + (s.w - NW) / 2; pos[id] = { x: px, y }; const tw = ks.reduce((a, k) => a + size[k].w, 0) + HGAP * (ks.length - 1); let cx = x + (s.w - tw) / 2;
      for (const k of ks) { place(k, cx, y + NH + VGAP); const c = pos[k]; const x0 = px + NW / 2; const y0 = y + NH; const x1 = c.x + NW / 2; const y1 = c.y; lines.push({ k, d: `M${x0},${y0} C${x0},${y0 + VGAP / 2} ${x1},${y1 - VGAP / 2} ${x1},${y1}` }); cx += size[k].w + HGAP; } };
    place('__firm', 0, 0);
    return { pos, lines, W: size.__firm.w, H: size.__firm.h };
  }, [model, collapsed]);

  // ---- pan and zoom
  const fit = useCallback((min = 0.3) => { const el = view.current; if (!el) return; const r = el.getBoundingClientRect(); const k = Math.max(min, Math.min(1, Math.min((r.width - 40) / lay.W, (r.height - 120) / lay.H))); setTf({ k, x: (r.width - lay.W * k) / 2, y: 66 }); }, [lay.W, lay.H]);
  const fitted = useRef(false); useEffect(() => { if (!fitted.current && lay.W) { fitted.current = true; fit(0.6); } }, [lay.W, fit]);
  const zoomAt = (f, cx, cy) => setTf((t) => { const k = Math.max(0.2, Math.min(1.8, t.k * f)); const el = view.current.getBoundingClientRect(); const px = (cx ?? el.width / 2); const py = (cy ?? el.height / 2); return { k, x: px - ((px - t.x) * k) / t.k, y: py - ((py - t.y) * k) / t.k }; });
  useEffect(() => { const el = view.current; if (!el) return undefined; const wheel = (e) => { e.preventDefault(); const r = el.getBoundingClientRect(); if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top); else setTf((t) => ({ ...t, x: t.x - e.deltaX, y: t.y - e.deltaY })); }; el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel); }, []);
  const pan = useRef(null);
  const onDown = (e) => { if (e.target.closest('.oc-node,.oc-tools,button,input')) return; pan.current = { x: e.clientX, y: e.clientY, t: tf }; e.currentTarget.setPointerCapture?.(e.pointerId); };
  const onMove = (e) => { if (!pan.current) return; const p = pan.current; setTf({ ...p.t, x: p.t.x + e.clientX - p.x, y: p.t.y + e.clientY - p.y }); };
  const onUp = () => { pan.current = null; };

  // ---- find a person and bring them into view
  const goTo = (code) => { const open = new Set(collapsed); let c = model.parent[code]; while (c) { open.delete(c); c = model.parent[c]; } setCollapsed(open); setFocus(code); setQ(''); setTimeout(() => { const p = lay.pos[code]; const el = view.current?.getBoundingClientRect(); if (p && el) setTf((t) => ({ ...t, x: el.width / 2 - (p.x + NW / 2) * t.k, y: el.height / 3 - p.y * t.k })); }, 60); setTimeout(() => setFocus(null), 2600); };
  const matches = q.trim().length > 1 ? people.filter((p) => `${p.name} ${p.code} ${p.job || ''}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8) : [];

  // ---- drag a person onto a manager
  const canDropOn = (code, target) => { if (!code || !target || code === target) return false; if (target === 'tray') return !!model.parent[code]; if (target === '__firm') return byCode[code]?.role === 'head' || !!byCode[code]?.reportsTo; if (target.startsWith('dept:')) return target === `dept:${byCode[code]?.role}` && !!byCode[code]?.reportsTo; return !isUnder(target, code) && model.parent[code] !== target; };
  const startDrag = (e, code) => { if (!canEdit || e.button !== 0) return; const sx = e.clientX, sy = e.clientY; let live = false;
    const mv = (ev) => { if (!live && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; live = true; setDrag({ code, x: ev.clientX, y: ev.clientY }); const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-drop]'); const t = el?.getAttribute('data-drop') || null; setOver(t && canDropOn(code, t) ? t : t ? `no:${t}` : null); };
    const up = (ev) => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('keydown', esc); setDrag(null); setOver(null); if (!live) return; const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-drop]'); const t = el?.getAttribute('data-drop'); if (t && canDropOn(code, t)) setAsk({ code, to: t }); else if (t && t !== code) toast(isUnder(t, code) ? `${byCode[t]?.name || 'That person'} is in ${byCode[code]?.name}'s own team, so that would make a loop.` : 'That move is not possible.', true); };
    const esc = (ev) => { if (ev.key === 'Escape') { live = false; up(ev); } };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('keydown', esc); };
  const move = async (code, to, undo) => { const prev = byCode[code]?.reportsTo || ''; const target = to === 'tray' || to === '__firm' || to.startsWith('dept:') ? '' : to;
    const r = await api('/act/team.move', { body: { code, to: target } }).catch((e) => { toast(e.message, true); return null; }); if (!r) return;
    setAsk(null); setMoveFor(null); onRefresh?.(); if (!undo) toast(`${r.msg || 'Moved.'} `, false, { label: 'Undo', run: () => move(code, prev || '__firm', true) }); };

  const s = model.roll.__firm; const onDutyNow = people.filter((p) => p.onDuty).length;
  const trayList = model.tray.filter((p) => (!trayRole || p.role === trayRole) && (!trayQ || `${p.name} ${p.code}`.toLowerCase().includes(trayQ.toLowerCase())));
  const trayRoles = [...new Set(model.tray.map((p) => p.role))];

  const card = (id, ghost) => { const p = byCode[id]; const r = model.roll[id] || {}; const isFirm = id === '__firm'; const isDept = id.startsWith('dept:'); const role = isFirm ? 'admin' : isDept ? id.slice(5) : p?.role; const hue = ROLE_HUE[role] || '#64748b';
    const nk = (model.kids[id] || []).length; const open = !collapsed.has(id); const tgt = over === id; const bad = over === `no:${id}`;
    return <div key={id} className={`oc-node ${isFirm ? 'firm' : ''} ${isDept ? 'dept' : ''} ${tgt ? 'drop-ok' : ''} ${bad ? 'drop-no' : ''} ${focus === id ? 'focus' : ''} ${drag?.code === id && !ghost ? 'dragging' : ''}`}
      data-drop={ghost ? undefined : id} style={ghost ? undefined : { left: lay.pos[id].x, top: lay.pos[id].y, '--hue': hue }} onPointerDown={!ghost && p ? (e) => startDrag(e, id) : undefined}>
      <div className="oc-top">
        <span className="oc-av" style={{ background: `linear-gradient(135deg, ${hue}, color-mix(in srgb, ${hue} 55%, #fff))` }}>{isFirm ? <Icon n="home" s={18} /> : isDept ? <Icon n="users" s={18} /> : ini(p?.name)}{p?.onDuty && <i className="oc-on" title="On duty now" />}</span>
        <span className="oc-id"><b>{label(id)}</b><small>{isFirm ? `${s.team} people` : isDept ? `${nk} ${nk === 1 ? 'person' : 'people'}` : `${roleLabels[p?.role] || p?.role}${p?.job && p.job !== 'other' ? ` · ${p.job}` : ''} · ${p?.code}`}</small></span>
        {canEdit && p && !ghost && <button className="oc-more" title="Move to…" onClick={(e) => { e.stopPropagation(); setMoveFor(id); }} onPointerDown={(e) => e.stopPropagation()}><Icon n="more" s={14} /></button>}
      </div>
      <div className="oc-kpi">{r.aum ? <span><b>{short(r.aum, 'inr')}</b> assets</span> : null}{r.clients ? <span><b>{r.clients.toLocaleString('en-IN')}</b> clients</span> : null}{r.sip ? <span><b>{short(r.sip, 'inr')}</b> SIP/m</span> : null}{!r.aum && !r.clients && !r.sip && <span className="mute">{isDept || isFirm ? `${r.duty} on duty now` : p?.onDuty ? 'On duty now' : 'No client book'}</span>}</div>
      {nk > 0 && !ghost && <button className="oc-fold" onClick={(e) => { e.stopPropagation(); setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; }); }} onPointerDown={(e) => e.stopPropagation()}>{open ? '−' : '+'} {r.team} in team</button>}
    </div>; };

  return <div className="oc">
    <div className="oc-head">
      <div className="oc-stats"><div><b>{people.length}</b><span>people</span></div><div><b>{people.filter((p) => p.role === 'head').length}</b><span>team heads</span></div><div><b>{people.filter((p) => p.role === 'advisor').length}</b><span>relationship managers</span></div><div><b className="good">{onDutyNow}</b><span>on duty now</span></div><div><b>{short(s.aum, 'inr')}</b><span>assets in the tree</span></div>{model.tray.length > 0 && <div><b className="warn">{model.tray.length}</b><span>not placed yet</span></div>}</div>
      <div className="oc-legend">{Object.entries(ROLE_HUE).filter(([r]) => people.some((p) => p.role === r)).map(([r, c]) => <span key={r}><i style={{ background: c }} />{roleLabels[r] || r}</span>)}</div>
    </div>
    <div className="oc-body">
      <div className="oc-view" ref={view} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="oc-tools noprint">
          <div className="oc-search"><Icon n="search" s={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person" aria-label="Find a person" />{matches.length > 0 && <div className="oc-found">{matches.map((p) => <button key={p.code} onClick={() => goTo(p.code)}><b>{p.name}</b><small>{roleLabels[p.role] || p.role} · {p.code}</small></button>)}</div>}</div>
          <div className="oc-zoom"><button onClick={() => zoomAt(1 / 1.2)} title="Zoom out">−</button><span>{Math.round(tf.k * 100)}%</span><button onClick={() => zoomAt(1.2)} title="Zoom in">+</button><button onClick={() => fit()} title="Fit to screen"><Icon n="expand" s={13} /></button></div>
          <div className="oc-zoom"><button onClick={() => setCollapsed(new Set())}>Open all</button><button onClick={() => setCollapsed(new Set(Object.keys(model.kids).filter((k) => k !== '__firm')))}>Fold all</button></div>
          {canEdit && w.canSuggest && <Btn sm icon="sparkle" onClick={async () => { const r = await api('/act/team.suggest', { body: {} }).catch((e) => { toast(e.message, true); return null; }); if (r) setSuggest(r.items || []); }}>Suggest from the client book</Btn>}
        </div>
        <div className="oc-canvas" style={{ transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})`, width: lay.W, height: lay.H }}>
          <svg className="oc-lines" width={lay.W} height={lay.H}>{lay.lines.map((l, i) => <path key={i} d={l.d} className={focus && (l.k === focus || isUnder(focus, l.k)) ? 'hot' : ''} />)}</svg>
          {Object.keys(lay.pos).map((id) => card(id))}
        </div>
        {canEdit && <div className="oc-hint noprint">{drag ? 'Drop on the person they should report to · Esc to cancel' : 'Drag a card onto a manager to move a person · Ctrl + wheel to zoom · drag the background to pan'}</div>}
      </div>
      {(model.tray.length > 0 || drag) && <aside className={`oc-tray ${over === 'tray' ? 'drop-ok' : ''}`} data-drop="tray">
        <div className="oc-tray-h"><b>Not placed yet</b><span>{model.tray.length}</span></div>
        <p className="mute" style={{ fontSize: 12, margin: '0 0 8px' }}>{canEdit ? 'Drag a person onto the manager they report to.' : 'These people have no reporting line yet.'}</p>
        <input className="oc-tray-q" value={trayQ} onChange={(e) => setTrayQ(e.target.value)} placeholder="Search" />
        <div className="oc-chips">{trayRoles.map((r) => <button key={r} className={trayRole === r ? 'on' : ''} onClick={() => setTrayRole(trayRole === r ? '' : r)}>{roleLabels[r] || r}</button>)}</div>
        <div className="oc-tray-list">{trayList.map((p) => <div key={p.code} className={`oc-chip ${drag?.code === p.code ? 'dragging' : ''}`} onPointerDown={(e) => startDrag(e, p.code)} style={{ '--hue': ROLE_HUE[p.role] || '#64748b' }}>
          <span className="oc-av sm" style={{ background: ROLE_HUE[p.role] || '#64748b' }}>{ini(p.name)}{p.onDuty && <i className="oc-on" />}</span><span><b>{p.name}</b><small>{roleLabels[p.role] || p.role} · {p.code}{p.aum ? ` · ${short(p.aum, 'inr')}` : ''}</small></span>
          {canEdit && <button className="oc-more" onClick={() => setMoveFor(p.code)} onPointerDown={(e) => e.stopPropagation()} title="Place under…"><Icon n="more" s={14} /></button>}
        </div>)}{!trayList.length && <div className="mute" style={{ fontSize: 12.5, padding: 8 }}>{drag ? 'Drop here to take the person out of the tree.' : 'Nobody matches.'}</div>}</div>
      </aside>}
    </div>
    {drag && <div className="oc-ghost" style={{ left: drag.x + 12, top: drag.y + 10 }}>{card(drag.code, true)}</div>}
    {ask && <MoveConfirm ask={ask} byCode={byCode} label={label} roll={model.roll} onYes={() => move(ask.code, ask.to)} onNo={() => setAsk(null)} />}
    {moveFor && <MovePicker code={moveFor} people={people} byCode={byCode} isUnder={isUnder} roleLabels={roleLabels} onPick={(to) => move(moveFor, to || '__firm')} onClose={() => setMoveFor(null)} />}
    {suggest && <Suggestions items={suggest} byCode={byCode} onClose={() => setSuggest(null)} onDone={() => { setSuggest(null); onRefresh?.(); }} />}
  </div>;
}

function MoveConfirm({ ask, byCode, label, roll, onYes, onNo }) {
  const p = byCode[ask.code]; const team = roll[ask.code]?.team || 0; const out = ask.to === 'tray' || ask.to === '__firm' || ask.to.startsWith('dept:');
  return <Modal title={out ? `Take ${p?.name} out of their team?` : `Move ${p?.name} under ${label(ask.to)}?`} onClose={onNo}>
    <p style={{ marginTop: 0 }}>{out ? `${p?.name} will no longer report to ${label(p?.reportsTo || '')}.` : `${p?.name} will report to ${label(ask.to)}${p?.reportsTo ? ` instead of ${label(p.reportsTo)}` : ''}.`}{team ? ` The ${team} ${team === 1 ? 'person' : 'people'} in ${p?.name}'s team move too.` : ''} Team heads see their new team's clients from the next screen they open.</p>
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><Btn onClick={onNo}>Cancel</Btn><Btn kind="pri" icon="check" onClick={onYes}>{out ? 'Take out' : 'Move'}</Btn></div>
  </Modal>;
}
function MovePicker({ code, people, byCode, isUnder, roleLabels, onPick, onClose }) {
  const [to, setTo] = useState(byCode[code]?.reportsTo || ''); const opts = people.filter((p) => p.code !== code && !isUnder(p.code, code) && ['head', 'advisor', 'associate', 'admin', 'ops', 'hr', 'accounts', 'support', 'desk'].includes(p.role)).map((p) => [p.code, `${p.name} · ${roleLabels[p.role] || p.role}`]);
  return <Modal title={`Who does ${byCode[code]?.name} report to?`} onClose={onClose}>
    <Field f={{ label: 'Reports to', type: 'sel', options: [['', 'Nobody yet (top level)'], ...opts] }} value={to} onChange={setTo} />
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" icon="check" onClick={() => onPick(to)}>Save</Btn></div>
  </Modal>;
}
function Suggestions({ items, byCode, onClose, onDone }) {
  const [pick, setPick] = useState(() => new Set(items.map((x) => x.code)));
  return <Modal title="Suggested reporting lines" sub="From the client book: each associate placed under the relationship manager who looks after most of the clients they brought in." onClose={onClose} wide>
    {!items.length ? <p>Nothing to suggest: everyone with a clear pattern in the client book is already placed.</p> : <div className="oc-sug">{items.map((x) => <label key={x.code}><input type="checkbox" checked={pick.has(x.code)} onChange={() => setPick((s) => { const n = new Set(s); if (n.has(x.code)) n.delete(x.code); else n.add(x.code); return n; })} /><span><b>{byCode[x.code]?.name}</b> under <b>{byCode[x.to]?.name}</b><small>{x.why}</small></span></label>)}</div>}
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}><Btn onClick={onClose}>Close</Btn>{items.length > 0 && <Btn kind="pri" icon="check" disabled={!pick.size} onClick={async () => { const r = await api('/act/team.apply', { body: { items: items.filter((x) => pick.has(x.code)) } }).catch((e) => { toast(e.message, true); return null; }); if (r) { toast(r.msg || 'Placed.'); onDone(); } }}>Place {pick.size}</Btn>}</div>
  </Modal>;
}

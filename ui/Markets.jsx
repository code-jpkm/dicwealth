'use client';
// Markets: the live market board, news, the dates coming up, and the dealing desk. Also the small news, dates and
// market boxes used on the home page and in the client app.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, toast, Icon, Btn, Card, Field, Modal, Link, useLoad, fmtVal } from './kit.jsx';
import { Treemap, HBars, Delta, CountUp, short } from './viz.jsx';

const ago = (iso) => { if (!iso) return ''; const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); if (s < 90) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; const d = Math.round(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago`; };
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const price = (v) => (v == null ? '–' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const KIND = { holiday: ['Market holiday', 'var(--risk)'], tax: ['Tax date', 'var(--warn)'], policy: ['Policy', 'var(--accent)'], firm: ['From the firm', 'var(--good)'], nfo: ['New fund offer', '#8b5cf6'], ipo: ['IPO', '#06b6d4'], sip: ['Your SIP', 'var(--good)'], goal: ['Your goal', '#8b5cf6'] };

export function MarketState({ st }) { if (!st) return null; const tone = st.state === 'open' ? 'good' : st.state === 'pre' ? 'warn' : ''; return <span className={`mk-state ${tone}`}><i />{st.label}</span>; }

/** Index tiles: the big numbers at the top of the market board. */
export function IndexTiles({ indices = [] }) {
  if (!indices.length) return null;
  return <div className="mk-tiles">{indices.map((x, i) => { const up = (x.changePct ?? 0) >= 0; const range = x.high != null && x.low != null && x.high > x.low ? ((x.last - x.low) / (x.high - x.low)) * 100 : null;
    return <div key={i} className={`mk-tile ${up ? 'up' : 'down'}`}><div className="mk-name">{x.name}</div><div className="mk-last num"><CountUp value={x.last} fmt="num2" /></div><div className="mk-ch"><Delta value={x.changePct} digits={2} />{x.change != null && <span className="num">{x.change >= 0 ? '+' : ''}{price(x.change)}</span>}</div>
      {range != null && <div className="mk-range" title="Today's low to high"><span className="num">{price(x.low)}</span><div><i style={{ left: `${Math.max(0, Math.min(100, range))}%` }} /></div><span className="num">{price(x.high)}</span></div>}</div>; })}</div>;
}

/** The full market board. */
export function MarketView({ w, onRefresh }) {
  const s = w.snap || {}; const [tick, setTick] = useState(0); const [add, setAdd] = useState(false); const [ixEdit, setIxEdit] = useState(false);
  useEffect(() => { if (s.state?.state !== 'open' || !s.live) return undefined; const t = setInterval(() => { setTick((x) => x + 1); onRefresh?.({ quiet: true }); }, 30000); return () => clearInterval(t); }, [s.state?.state, s.live, onRefresh]);
  const quotes = s.quotes || [];
  return <div className="mk">
    <div className="mk-head"><MarketState st={s.state} /><span className="mute">{s.live ? `Prices ${s.provider === 'mosl' ? 'from Motilal Oswal' : 'from the price feed'} · updated ${ago(s.at)}${s.state?.state === 'open' ? ' · refreshes every 30 s' : ''}` : ''}</span>{w.canEdit && <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}><Btn sm icon="plus" onClick={() => setAdd(true)}>Add to watch list</Btn><Btn sm icon="edit" onClick={() => setIxEdit(true)}>Indices</Btn></span>}</div>
    {!s.live && <div className="mk-connect"><Icon n="trend" s={26} /><div><b>Live prices are not connected yet.</b><p>The firm is a Motilal Oswal sub-broker, and Motilal Oswal's OpenAPI is free to its users: register an app at the API portal, then put <code>MOSL_API_KEY</code>, <code>MOSL_USER_ID</code>, <code>MOSL_PASSWORD</code>, <code>MOSL_2FA</code> and <code>MOSL_TOTP_SECRET</code> in <code>.env</code> and restart. Any other price feed works through <code>MARKET_FEED_URL</code>. Until then this board shows the market's hours, the news and the dates, and never invents prices.</p>{(s.errors || []).length > 0 && <p className="mute">Last attempt: {s.errors.slice(0, 2).join(' · ')}</p>}</div></div>}
    <IndexTiles indices={s.indices} />
    {quotes.length > 0 && <div className="grid"><div className="s8 wcell"><Card title="Watch list" note={`${quotes.length} stocks`}><div className="mk-table"><div className="mk-row h"><span>Stock</span><span>Price</span><span>Change</span><span>Day range</span><span /></div>{quotes.map((q) => <div key={q.symbol} className="mk-row"><span><b>{q.symbol}</b><small>{q.name !== q.symbol ? q.name : q.exchange}</small></span><span className="num">{price(q.last)}</span><span><Delta value={q.changePct} digits={2} /></span><span className="num mute">{price(q.low)} – {price(q.high)}</span><span>{w.canEdit && <button className="ib sm" title="Remove" onClick={async () => { await api('/act/market.watch', { body: { action: 'remove', symbol: q.symbol } }).catch((e) => toast(e.message, true)); onRefresh?.(); }}><Icon n="x" s={13} /></button>}</span></div>)}</div></Card></div>
      <div className="s4 wcell"><Card title="Top gainers"><HBars data={(s.gainers || []).map((q) => ({ label: q.symbol, value: q.changePct, color: 'var(--good)', sub: price(q.last) }))} fmt="pp" /></Card><div style={{ height: 14 }} /><Card title="Top losers"><HBars data={(s.losers || []).map((q) => ({ label: q.symbol, value: Math.abs(q.changePct), color: 'var(--risk)', sub: price(q.last) }))} fmt="pp" /></Card></div></div>}
    {(s.sectors || []).length > 0 && <Card title="Sectors today" note="Size by weight, colour by change"><Treemap items={s.sectors.map((x) => ({ label: x.label, value: x.value, change: x.changePct }))} height={260} /></Card>}
    <div className="grid" style={{ marginTop: 14 }}><div className="s7 wcell"><NewsBox title="Market news" limit={6} /></div><div className="s5 wcell"><EventsBox title="Coming up" limit={6} /></div></div>
    {add && <AddWatch onClose={() => setAdd(false)} onDone={() => { setAdd(false); onRefresh?.(); }} />}
    {ixEdit && <EditIndices list={w.indices || []} onClose={() => setIxEdit(false)} onDone={() => { setIxEdit(false); onRefresh?.(); }} />}
    <span hidden>{tick}</span>
  </div>;
}
function AddWatch({ onClose, onDone }) {
  const [q, setQ] = useState(''); const [found, setFound] = useState([]); const [manual, setManual] = useState({ symbol: '', code: '' });
  useEffect(() => { if (q.trim().length < 2) { setFound([]); return undefined; } const t = setTimeout(async () => { const r = await api('/act/market.find', { body: { text: q } }).catch(() => null); setFound(r?.items || []); }, 300); return () => clearTimeout(t); }, [q]);
  const save = async (x) => { const r = await api('/act/market.watch', { body: { action: 'add', symbol: x.symbol, code: x.code, name: x.name } }).catch((e) => { toast(e.message, true); return null; }); if (r) { toast(r.msg); onDone(); } };
  return <Modal title="Add a stock to the watch list" onClose={onClose}>
    <Field f={{ label: 'Search the Motilal Oswal list', ph: 'Type a name or symbol, for example HDFCBANK' }} value={q} onChange={setQ} />
    <div className="mk-found">{found.map((x) => <button key={x.code} onClick={() => save(x)}><b>{x.symbol}</b><small>{x.name} · code {x.code}</small></button>)}{q.length > 1 && !found.length && <p className="mute" style={{ fontSize: 12.5 }}>Nothing found. Without the Motilal Oswal connection the list cannot be searched: add the stock by hand below.</p>}</div>
    <div className="frow" style={{ marginTop: 10 }}><Field f={{ label: 'Symbol' }} value={manual.symbol} onChange={(v) => setManual({ ...manual, symbol: v })} /><Field f={{ label: 'Scrip code' }} value={manual.code} onChange={(v) => setManual({ ...manual, code: v })} /></div>
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><Btn onClick={onClose}>Close</Btn><Btn kind="pri" disabled={!manual.symbol} onClick={() => save({ ...manual, name: manual.symbol })}>Add</Btn></div>
  </Modal>;
}
function EditIndices({ list, onClose, onDone }) {
  const [rows, setRows] = useState(list.length ? list : [{ name: 'Nifty 50', exchange: 'NSE', code: '26000' }]);
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return <Modal title="Indices on the board" sub="Index codes come from Motilal Oswal's index list. Nifty 50 is 26000 on NSE." onClose={onClose} wide>
    {rows.map((r, i) => <div key={i} className="frow"><Field f={{ label: 'Name' }} value={r.name} onChange={(v) => set(i, 'name', v)} /><Field f={{ label: 'Exchange', type: 'sel', options: ['NSE', 'BSE'], req: true }} value={r.exchange} onChange={(v) => set(i, 'exchange', v)} /><Field f={{ label: 'Index code' }} value={r.code} onChange={(v) => set(i, 'code', v)} /><button className="ib" style={{ alignSelf: 'end' }} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon n="trash" s={14} /></button></div>)}
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 12 }}><Btn icon="plus" onClick={() => setRows([...rows, { name: '', exchange: 'NSE', code: '' }])}>Add an index</Btn><span style={{ display: 'flex', gap: 8 }}><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" onClick={async () => { const r = await api('/act/market.indices', { body: { list: rows } }).catch((e) => { toast(e.message, true); return null; }); if (r) { toast(r.msg); onDone(); } }}>Save</Btn></span></div>
  </Modal>;
}

/** News stories as cards, with filters by subject. */
export function NewsList({ items = [], errors = [], at, compact = false, limit }) {
  const [tag, setTag] = useState(''); const tags = useMemo(() => [...new Set(items.map((x) => x.tag))], [items]); const list = items.filter((x) => !tag || x.tag === tag).slice(0, limit || 200);
  if (!items.length) return <div className="mk-empty"><Icon n="news" s={22} /><div><b>No news yet.</b><p className="mute">{errors.length ? `The news sites did not answer (${errors.slice(0, 2).join('; ')}). The server needs the internet to read them.` : 'Stories appear here as soon as the news sites answer.'}</p></div></div>;
  return <div className={`news ${compact ? 'compact' : ''}`}>
    {!compact && <div className="news-tags"><button className={!tag ? 'on' : ''} onClick={() => setTag('')}>All</button>{tags.map((t) => <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(t)}>{t}</button>)}{at && <span className="mute" style={{ marginLeft: 'auto', fontSize: 12 }}>Read {ago(at)}</span>}</div>}
    {list.map((x, i) => <a key={i} className="news-item" href={x.link} target="_blank" rel="noopener noreferrer"><span className="news-tag">{x.tag}</span><b>{x.title}</b>{!compact && x.summary && <p>{x.summary}</p>}<small>{x.source || host(x.link)} · {ago(x.at)}</small></a>)}
  </div>;
}
export function NewsBox({ title = 'Market news', limit = 8, url = '/tool/home/newsbox', more = '/markets/news' }) {
  const { data, loading } = useLoad(url);
  return <Card title={title} right={more ? <Link to={more} className="btn sm ghost">All news</Link> : null}>{loading ? <div className="sk" style={{ height: 180 }} /> : <NewsList items={(data?.items || []).slice(0, limit)} errors={data?.errors || []} compact />}</Card>;
}

/** The dates coming up, with a countdown. */
export function EventsList({ items = [], canEdit = false, own = [], onRefresh, compact = false }) {
  const [add, setAdd] = useState(false); const [v, setV] = useState({ date: '', title: '', note: '', kind: 'firm' });
  return <div className={`events ${compact ? 'compact' : ''}`}>
    {!items.length && <p className="mute">Nothing in the coming weeks.</p>}
    {items.map((e, i) => { const [k, c] = KIND[e.kind] || KIND.firm; const d = new Date(`${e.date}T00:00:00Z`); const mine = own.some((o) => o.date === e.date && o.title === e.title);
      return <div key={i} className="ev"><div className="ev-date" style={{ '--c': c }}><b>{d.getUTCDate()}</b><span>{d.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })}</span></div><div className="ev-body"><b>{e.title}</b>{!compact && e.note && <p>{e.note}</p>}<small style={{ color: c }}>{k}</small></div><span className={`ev-in ${e.inDays <= 3 ? 'soon' : ''}`}>{e.inDays === 0 ? 'Today' : e.inDays === 1 ? 'Tomorrow' : `in ${e.inDays} days`}</span>{canEdit && mine && <button className="ib sm" title="Remove" onClick={async () => { await api('/act/events.remove', { body: { date: e.date, title: e.title } }).catch((er) => toast(er.message, true)); onRefresh?.(); }}><Icon n="x" s={13} /></button>}</div>; })}
    {canEdit && !compact && <div style={{ marginTop: 12 }}><Btn sm icon="plus" onClick={() => setAdd(true)}>Add a date</Btn></div>}
    {add && <Modal title="Add a date" sub="For example a new fund offer closing, a results day the team should know, or a client event." onClose={() => setAdd(false)}>
      <div className="frow"><Field f={{ label: 'Date', type: 'date' }} value={v.date} onChange={(x) => setV({ ...v, date: x })} /><Field f={{ label: 'Kind', type: 'sel', req: true, options: [['firm', 'From the firm'], ['nfo', 'New fund offer'], ['ipo', 'IPO'], ['policy', 'Policy'], ['tax', 'Tax date'], ['holiday', 'Market holiday']] }} value={v.kind} onChange={(x) => setV({ ...v, kind: x })} /></div>
      <Field f={{ label: 'What' }} value={v.title} onChange={(x) => setV({ ...v, title: x })} /><Field f={{ label: 'Note (optional)' }} value={v.note} onChange={(x) => setV({ ...v, note: x })} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><Btn onClick={() => setAdd(false)}>Cancel</Btn><Btn kind="pri" onClick={async () => { const r = await api('/act/events.add', { body: v }).catch((er) => { toast(er.message, true); return null; }); if (r) { toast(r.msg); setAdd(false); onRefresh?.(); } }}>Add</Btn></div>
    </Modal>}
  </div>;
}
export function EventsBox({ title = 'Coming up', limit = 6, url = '/tool/home/eventsbox', more = '/markets/events' }) {
  const { data, loading } = useLoad(url);
  return <Card title={title} right={more ? <Link to={more} className="btn sm ghost">All dates</Link> : null}>{loading ? <div className="sk" style={{ height: 180 }} /> : <><EventsList items={(data?.items || []).slice(0, limit)} compact />{data?.market && <p className="mute" style={{ fontSize: 12, margin: '10px 0 0' }}>{data.market.line}</p>}</>}</Card>;
}

/** The dealing desk: an order ticket for a client, sent through Motilal Oswal, and the orders placed so far. */
export function TradeDesk({ w, onRefresh }) {
  const s = w.snap || {}; const watch = w.watch || []; const quotes = Object.fromEntries((s.quotes || []).map((q) => [q.symbol, q]));
  const [v, setV] = useState({ clientId: '', clientCode: '', symbol: watch[0]?.symbol || '', side: 'BUY', qty: '', type: 'MARKET', price: '', product: 'DELIVERY', confirm: '' }); const [ask, setAsk] = useState(false);
  const pick = watch.find((x) => x.symbol === v.symbol); const q = quotes[v.symbol]; const est = (v.type === 'LIMIT' ? Number(v.price) : q?.last || 0) * Number(v.qty || 0);
  const ok = v.clientId && pick && Number(v.qty) > 0 && (v.type === 'MARKET' || Number(v.price) > 0) && v.confirm;
  return <div className="grid">
    <div className="s5 wcell"><Card title="New order">
      {w.provider !== 'mosl' && <div className="alert warn" style={{ marginBottom: 12 }}><Icon n="warn" s={16} /><div>Motilal Oswal is not connected, so orders are saved but not sent. Set the <code>MOSL_</code> keys in <code>.env</code> to place them.</div></div>}
      <div className="tk-form"><div className={`tk-side ${v.side === 'BUY' ? 'buy' : 'sell'}`}><button className={v.side === 'BUY' ? 'on' : ''} onClick={() => setV({ ...v, side: 'BUY' })}>Buy</button><button className={v.side === 'SELL' ? 'on' : ''} onClick={() => setV({ ...v, side: 'SELL' })}>Sell</button></div>
      <Field f={{ label: 'Client', type: 'client' }} value={v.clientId} onChange={(x) => setV({ ...v, clientId: x })} />
      <Field f={{ label: 'Stock', type: 'sel', req: true, options: watch.map((x) => [x.symbol, `${x.symbol}${quotes[x.symbol]?.last != null ? ` · ₹${price(quotes[x.symbol].last)}` : ''}`]) }} value={v.symbol} onChange={(x) => setV({ ...v, symbol: x })} />
      {!watch.length && <p className="mute" style={{ fontSize: 12.5 }}>Add stocks to the watch list on the Live market tab first.</p>}
      <div className="frow"><Field f={{ label: 'Quantity', type: 'num' }} value={v.qty} onChange={(x) => setV({ ...v, qty: x })} /><Field f={{ label: 'Order', type: 'sel', req: true, options: [['MARKET', 'At market'], ['LIMIT', 'Limit price']] }} value={v.type} onChange={(x) => setV({ ...v, type: x })} /></div>
      <div className="frow">{v.type === 'LIMIT' && <Field f={{ label: 'Limit price (₹)', type: 'num' }} value={v.price} onChange={(x) => setV({ ...v, price: x })} />}<Field f={{ label: 'Product', type: 'sel', req: true, options: [['DELIVERY', 'Delivery'], ['NORMAL', 'Normal (as Motilal Oswal defines it)']] }} value={v.product} onChange={(x) => setV({ ...v, product: x })} /></div>
      <Field f={{ label: 'Motilal Oswal client code (if not on record)' }} value={v.clientCode} onChange={(x) => setV({ ...v, clientCode: x })} />
      <Field f={{ label: 'How the client confirmed this order', type: 'sel', req: true, options: [['', 'Choose'], ['Recorded call', 'On a recorded call'], ['In person, signed', 'In person, signed slip'], ['Written message', 'In writing (email or message)']] }} value={v.confirm} onChange={(x) => setV({ ...v, confirm: x })} />
      <div className="tk-sum"><span>Approximate value</span><b className="num">{est ? `₹${est.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '–'}</b></div>
      <Btn kind="pri" icon="send" disabled={!ok} onClick={() => setAsk(true)} style={{ width: '100%', justifyContent: 'center' }}>{v.side === 'BUY' ? 'Buy' : 'Sell'} {v.qty || ''} {v.symbol}</Btn></div>
    </Card></div>
    <div className="s7 wcell"><Card title="Orders" note="Newest first">{!(w.orders || []).length ? <p className="mute">No orders yet.</p> : <div className="mk-table">{(w.orders || []).map((o) => <div key={o._id} className="mk-row"><span><b className={o.side === 'BUY' ? 'good' : 'risk'}>{o.side}</b> {o.qty} {o.symbol}<small>{o.clientName} · {o.clientCode}</small></span><span className="num">{o.orderType === 'LIMIT' ? `₹${price(o.price)}` : 'Market'}</span><span><span className={`st ${o.status === 'sent' ? 'good' : o.status === 'refused' ? 'risk' : 'warn'}`}>{o.status}</span></span><span className="mute" style={{ fontSize: 12 }}>{fmtVal(o.at, 'dt')}{o.brokerOrderId ? ` · ${o.brokerOrderId}` : ''}{o.note ? ` · ${o.note}` : ''}</span></div>)}</div>}</Card></div>
    {ask && <Modal title={`${v.side === 'BUY' ? 'Buy' : 'Sell'} ${v.qty} ${v.symbol}?`} onClose={() => setAsk(false)}>
      <p style={{ marginTop: 0 }}>{v.type === 'LIMIT' ? `Limit ₹${price(v.price)}` : 'At the market price'} · {v.product === 'DELIVERY' ? 'Delivery' : 'Normal'} · valid for today. The client confirmed it: {v.confirm.toLowerCase()}.</p>
      <p className="mute" style={{ fontSize: 12.5 }}>The order goes to Motilal Oswal under the client's code. Its fill shows in Motilal Oswal's order book.</p>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><Btn onClick={() => setAsk(false)}>Cancel</Btn><Btn kind="pri" icon="send" onClick={async () => { const r = await api('/act/market.order', { body: { ...v, code: pick?.code, exchange: pick?.exchange || 'NSE' } }).catch((e) => { toast(e.message, true); return null; }); setAsk(false); if (r) { toast(r.msg); setV({ ...v, qty: '', price: '', confirm: '' }); } onRefresh?.(); }}>Send the order</Btn></div>
    </Modal>}
  </div>;
}


// TradingView's free Advanced Chart widget: their script builds an iframe; their branding stays visible under it.
export function TvChart({ symbol = 'NSE:NIFTY', height = 560 }) {
  const box = useRef(null); const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
  useEffect(() => {
    const el = box.current; if (!el) return undefined;
    el.innerHTML = '<div class="tradingview-widget-container__widget" style="height:calc(100% - 28px);width:100%"></div><div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/" rel="noopener nofollow" target="_blank">Track all markets on TradingView</a></div>';
    const s = document.createElement('script'); s.type = 'text/javascript'; s.async = true; s.referrerPolicy = 'strict-origin-when-cross-origin';
    s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    s.innerHTML = JSON.stringify({ autosize: true, symbol, interval: 'D', timezone: 'Asia/Kolkata', theme: dark ? 'dark' : 'light', style: '1', locale: 'en', allow_symbol_change: true, calendar: false, support_host: 'https://www.tradingview.com' });
    el.appendChild(s); return () => { el.innerHTML = ''; };
  }, [symbol, dark]);
  return <div className="tradingview-widget-container tv-box" ref={box} style={{ height, width: '100%' }} />;
}

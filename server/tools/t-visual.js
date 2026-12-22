// The visual screens: the firm's hierarchy, the pictures on the home page, Markets (live prices, news, dates and the
// dealing desk) and the wealth visualiser.
import { col, getSetting, setSetting } from '../db.js';
import { tool, act, codesOf, isAll, W } from './reg.js';
import { audit } from '../auth.js';
import { ROLES } from '../../shared/roles.js';
import { latestNews, upcoming } from '../engines/news.js';
import { marketSnapshot, marketProvider, placeOrder, findScrip, DEFAULT_INDICES } from '../engines/market.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const roleLabels = () => Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label]));
const active = (e) => !/^left$/i.test(String(e.status || ''));
const ownerOf = (c) => c.advisorId || c.acquirerId || (c.owners || [])[0] || '';

// ---------------------------------------------------------------- hierarchy
async function hierarchyPeople(user) {
  const emps = (await col('employees').find({})).filter(active); const today = todayIST();
  const duty = new Set((await col('attendance').find({ date: today })).filter((a) => a.in && !a.out).map((a) => a.employeeCode));
  const book = {}; for (const c of await col('clients').find({}, { fields: { advisorId: 1, acquirerId: 1, owners: 1, aumTotal: 1, sipMonthly: 1 } })) { const o = ownerOf(c); if (!o) continue; const b = (book[o] = book[o] || { clients: 0, aum: 0, sip: 0 }); b.clients++; b.aum += num(c.aumTotal); b.sip += num(c.sipMonthly); }
  const mine = new Set(codesOf(user) || []); const all = isAll(user);
  return emps.map((e) => { const b = all || mine.has(e.code) ? book[e.code] || {} : {}; return { code: e.code, name: e.name, role: e.access || 'associate', job: e.job || '', reportsTo: e.reportsTo || '', onDuty: duty.has(e.code), clients: b.clients || 0, aum: Math.round(b.aum || 0), sip: Math.round(b.sip || 0) }; });
}
const canShape = (u) => ['admin', 'hr', 'head'].includes(u.role);
tool('people/hierarchy', async ({ user }) => {
  const people = await hierarchyPeople(user); const brand = (await getSetting('brand')) || {};
  return { title: 'Hierarchy', sub: canShape(user) ? 'Who reports to whom. Drag a card onto a manager to change it.' : 'Who reports to whom across the firm.', widgets: [{ t: 'org', span: 12, firm: brand.name || 'DIC Wealth', people, canEdit: canShape(user), canSuggest: user.role !== 'head' && canShape(user), roleLabels: roleLabels() }] };
});
async function moveOne(user, code, to) {
  const all = (await col('employees').find({})).filter(active); const by = Object.fromEntries(all.map((e) => [e.code, e]));
  const e = by[code]; if (!e) throw new Error('No such person'); if (to && !by[to]) throw new Error('No such manager'); if (to === code) throw new Error('Nobody reports to themselves');
  for (let c = to, n = 0; c && n < 60; c = by[c]?.reportsTo, n++) if (c === code) throw new Error(`${by[to].name} is in ${e.name}'s own team, so that would make a loop.`);
  if (user.role === 'head' && !isAll(user)) { const team = new Set(codesOf(user) || []); if (!team.has(code) || (to && !team.has(to))) throw new Error('Team heads can only rearrange their own team'); }
  const was = e.reportsTo || ''; await col('employees').update(e._id, { reportsTo: to || '' });
  await audit(user, 'team.move', 'employees', e._id, `${e.name} (${code}): reports to ${was ? `${by[was]?.name || was}` : 'nobody'} -> ${to ? by[to].name : 'nobody'}`);
  return { name: e.name, to: to ? by[to].name : '' };
}
act('team.move', async ({ user }, { code, to }) => { const r = await moveOne(user, String(code || ''), String(to || '')); return { msg: r.to ? `${r.name} now reports to ${r.to}.` : `${r.name} has no manager now.` }; }, ['hr', 'head']);
act('team.suggest', async () => {
  const emps = (await col('employees').find({})).filter(active); const by = Object.fromEntries(emps.map((e) => [e.code, e])); const pairs = {};
  for (const c of await col('clients').find({}, { fields: { advisorId: 1, acquirerId: 1 } })) { if (!c.acquirerId || !c.advisorId || c.acquirerId === c.advisorId) continue; const p = (pairs[c.acquirerId] = pairs[c.acquirerId] || {}); p[c.advisorId] = (p[c.advisorId] || 0) + 1; }
  const items = [];
  for (const e of emps) { if (e.reportsTo || (e.access || '') !== 'associate') continue; const p = pairs[e.code]; if (!p) continue; const total = Object.values(p).reduce((a, b) => a + b, 0); const [to, n] = Object.entries(p).filter(([k]) => by[k]).sort((a, b) => b[1] - a[1])[0] || [];
    if (to && n >= 5 && n / total >= 0.5) items.push({ code: e.code, to, why: `${n.toLocaleString('en-IN')} of the ${total.toLocaleString('en-IN')} clients ${e.name} brought in are looked after by ${by[to].name}.` }); }
  return { items, quiet: true };
}, ['hr']);
act('team.apply', async ({ user }, { items = [] }) => { let n = 0; for (const x of items.slice(0, 200)) { try { await moveOne(user, String(x.code), String(x.to)); n++; } catch { /* a line that no longer fits is skipped */ } } return { msg: `${n} ${n === 1 ? 'person' : 'people'} placed.` }; }, ['hr']);

// ---------------------------------------------------------------- the pictures on the home page
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const istHourDay = (iso) => { const d = new Date(Date.parse(iso) + 5.5 * 3600e3); return { h: d.getUTCHours(), wd: (d.getUTCDay() + 6) % 7 }; };
const weekKey = (iso) => { const d = new Date(Date.parse(iso) + 5.5 * 3600e3); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day); return d.toISOString().slice(0, 10); };
const monthLabel = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });

export async function recordBookDay() {
  const date = todayIST(); const clients = await col('clients').find({}, { fields: { advisorId: 1, acquirerId: 1, owners: 1, aumTotal: 1, sipMonthly: 1 } });
  const firm = { aum: 0, sip: 0, clients: 0 }; const per = {};
  for (const c of clients) { const aum = num(c.aumTotal); const sip = num(c.sipMonthly); if (aum > 0 || sip > 0) firm.clients++; firm.aum += aum; firm.sip += sip; const o = ownerOf(c); if (o) { const p = (per[o] = per[o] || { aum: 0, sip: 0, clients: 0 }); p.aum += aum; p.sip += sip; if (aum > 0 || sip > 0) p.clients++; } }
  await col('book_days').upsert({ date, scope: 'firm' }, { aum: Math.round(firm.aum), sip: Math.round(firm.sip), clients: firm.clients });
  for (const [code, p] of Object.entries(per)) await col('book_days').upsert({ date, scope: code }, { aum: Math.round(p.aum), sip: Math.round(p.sip), clients: p.clients });
  return { date, scopes: 1 + Object.keys(per).length };
}

tool('home/visuals', async ({ user }) => {
  const codes = codesOf(user); const all = !codes; const mineSet = new Set(codes || []);
  const inScope = (c) => all || (c.owners || []).some((o) => mineSet.has(o)) || mineSet.has(c.advisorId) || mineSet.has(c.acquirerId);
  const clients = (await col('clients').find({}, { fields: { name: 1, owners: 1, advisorId: 1, acquirerId: 1, aumTotal: 1, aumMf: 1, aumEquity: 1, aumDistribution: 1, sipMonthly: 1, sipCount: 1, tier: 1, city: 1, churnRisk: 1, sipStopRisk: 1, dormancy: 1 } })).filter(inScope);
  const emps = (await col('employees').find({})).filter(active); const name = Object.fromEntries(emps.map((e) => [e.code, e.name]));
  const sumBy = (k) => clients.reduce((a, c) => a + num(c[k]), 0);
  const aum = sumBy('aumTotal'); const sip = sumBy('sipMonthly'); const holding = clients.filter((c) => num(c.aumTotal) > 0).length;
  const days = (await col('book_days').find({ scope: all ? 'firm' : codes.length === 1 ? codes[0] : 'firm' })).sort((a, b) => a.date.localeCompare(b.date)).slice(-60);
  const trend = (k) => { const v = days.map((d) => num(d[k])); return v.length >= 2 ? v : null; }; const delta = (k) => (days.length >= 2 && num(days[days.length - 2][k]) ? ((num(days[days.length - 1][k]) - num(days[days.length - 2][k])) / num(days[days.length - 2][k])) * 100 : null);
  const ids = new Set(clients.map((c) => c._id));
  const notes = (await col('notes').find({})).filter((n) => ids.has(n.clientId) || (codes && mineSet.has(n.authorId)) || all);
  const since = Date.now() - 16 * 7 * 86400e3; const weeks = {}; for (const n of notes) { const t = n.at || n.createdAt; if (!t || Date.parse(t) < since) continue; const k = weekKey(t); weeks[k] = (weeks[k] || 0) + 1; }
  const wk = []; for (let i = 15; i >= 0; i--) wk.push(weekKey(new Date(Date.now() - i * 7 * 86400e3).toISOString()));
  const heat = Array.from({ length: 7 }, () => Array(12).fill(0)); for (const n of notes) { const t = n.at || n.createdAt; if (!t) continue; const { h, wd } = istHourDay(t); if (h >= 8 && h < 20) heat[wd][h - 8]++; }
  const sales = (await col('sales').find({})).filter((s) => all || mineSet.has(s.advisorId) || ids.has(s.clientId)); const months = {}; for (const s of sales) { const t = String(s.declaredOn || s.createdAt || '').slice(0, 7); if (t) months[t] = (months[t] || 0) + num(s.amount); }
  const mkeys = Object.keys(months).sort().slice(-6);
  const tiers = {}; for (const c of clients) if (num(c.aumTotal) > 0) tiers[c.tier || 'Untiered'] = (tiers[c.tier || 'Untiered'] || 0) + 1;
  const cities = {}; for (const c of clients) if (c.city && num(c.aumTotal) > 0) { const k = String(c.city).trim().replace(/\b\w/g, (x) => x.toUpperCase()); cities[k] = (cities[k] || 0) + num(c.aumTotal); }
  const rm = {}; for (const c of clients) { const o = ownerOf(c); if (!o) continue; const r = (rm[o] = rm[o] || { aum: 0, n: 0, sip: 0 }); r.aum += num(c.aumTotal); r.n++; r.sip += num(c.sipMonthly); }
  const leads = (await col('leads').find({})).filter((l) => all || mineSet.has(l.ownerId)); const st = (re) => leads.filter((l) => re.test(String(l.status || ''))).length;
  const today = todayIST(); const staff = emps.filter((e) => all || mineSet.has(e.code)); const duty = new Set((await col('attendance').find({ date: today })).filter((a) => a.in && !a.out).map((a) => a.employeeCode));
  const tasks = (await col('tasks').find({})).filter((t) => all || mineSet.has(t.ownerId)); const dueToday = tasks.filter((t) => String(t.due || '').slice(0, 10) === today); const doneToday = dueToday.filter((t) => /done|closed/i.test(String(t.status || ''))).length;
  const atRisk = clients.filter((c) => num(c.churnRisk) >= 0.5).length; const sipRisk = clients.filter((c) => num(c.sipStopRisk) >= 0.3).length; // the same lines the brief and the scores screen use
  const lead = all ? 'The firm at a glance' : codes.length > 1 ? 'Your team at a glance' : 'Your book at a glance';
  const widgets = [
    { t: 'kpis', span: 12, title: lead, items: [
      { label: all ? 'Assets with the firm' : 'Assets in your book', value: aum, fmt: 'inr', trend: trend('aum'), delta: delta('aum'), sub: `${holding.toLocaleString('en-IN')} clients holding assets`, icon: 'wallet' },
      { label: 'SIP book a month', value: sip, fmt: 'inr', trend: trend('sip'), delta: delta('sip'), sub: `${clients.reduce((a, c) => a + num(c.sipCount), 0).toLocaleString('en-IN')} SIPs`, icon: 'trend' },
      { label: 'Conversations, last 4 weeks', value: wk.slice(-4).reduce((a, k) => a + (weeks[k] || 0), 0), fmt: 'num', trend: wk.map((k) => weeks[k] || 0), sub: 'Calls, visits and notes', icon: 'chat' },
      { label: 'Clients at risk of leaving', value: atRisk, fmt: 'num', sub: `${sipRisk.toLocaleString('en-IN')} SIPs may stop`, icon: 'warn', tone: atRisk ? 'warn' : '', link: '/ai/scores' },
    ] },
    { t: 'area', span: 8, title: 'Conversations with clients each week', labels: wk.map((k) => new Date(`${k}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })), series: [{ name: 'Conversations', values: wk.map((k) => weeks[k] || 0) }], fmt: 'num', note: 'Every call, visit and note logged against a client.' },
    { t: 'donut', span: 4, title: 'Clients by tier', data: Object.entries(tiers).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v })), fmt: 'num', center: { label: 'Clients with assets', value: holding } },
    { t: 'heat', span: 7, title: 'When conversations happen', rows: WEEKDAYS, cols: Array.from({ length: 12 }, (_, i) => `${((i + 8 + 11) % 12) + 1}${i + 8 < 12 ? 'a' : 'p'}`), cells: heat, fmt: 'num', unit: ' conversations', note: 'India time, 8 a.m. to 8 p.m.' },
    { t: 'rings', span: 5, title: 'Today', items: [{ label: 'On duty now', value: staff.filter((e) => duty.has(e.code)).length, max: Math.max(1, staff.length), sub: `of ${staff.length} people`, color: 'var(--good)' }, { label: 'Tasks due today done', value: doneToday, max: Math.max(1, dueToday.length), sub: `${doneToday} of ${dueToday.length}` }, { label: 'Clients with a SIP', value: clients.filter((c) => num(c.sipMonthly) > 0).length, max: Math.max(1, holding), sub: 'of clients holding assets', color: '#8b5cf6' }] },
    { t: 'vbars', span: 4, title: 'Sales declared each month', data: mkeys.map((k) => ({ label: monthLabel(k), value: Math.round(months[k]), note: 'Amount' })), fmt: 'inr', highlight: 'last' },
    { t: 'funnel', span: 4, title: 'Leads', steps: [{ label: 'All leads', value: leads.length }, { label: 'Contacted', value: leads.length - st(/^new$/i) }, { label: 'Interested or meeting', value: st(/interest|meeting|qualified|proposal|won|converted|client/i) }, { label: 'Became clients', value: st(/won|converted|client/i) }] },
    all ? { t: 'bars', span: 4, title: 'Assets by city', data: Object.entries(cities).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([k, v]) => ({ label: k, value: Math.round(v) })), fmt: 'inr' } : codes.length > 1 ? { t: 'bars', span: 4, title: 'Biggest books', data: Object.entries(rm).sort((a, b) => b[1].aum - a[1].aum).slice(0, 8).map(([k, r]) => ({ label: name[k] || k, value: Math.round(r.aum), sub: `${r.n.toLocaleString('en-IN')} clients · SIP ${Math.round(r.sip).toLocaleString('en-IN')}/m` })), fmt: 'inr', rank: true } : { t: 'bars', span: 4, title: 'Your biggest clients', data: [...clients].sort((a, b) => num(b.aumTotal) - num(a.aumTotal)).slice(0, 8).map((c) => ({ label: c.name, value: Math.round(num(c.aumTotal)), link: `/client/${c._id}`, sub: c.tier || '' })), fmt: 'inr', rank: true },
    { t: 'newsbox', span: 7, title: 'Market news' },
    { t: 'eventsbox', span: 5, title: 'Coming up' },
  ].filter(Boolean);
  return { title: lead, widgets };
});

// ---------------------------------------------------------------- Markets
const TRADERS = ['admin', 'head', 'advisor', 'desk', 'ops'];
tool('markets/live', async ({ user }) => {
  const s = await marketSnapshot(); const watch = (await getSetting('market.watch')) || []; const indices = (await getSetting('market.indices')) || DEFAULT_INDICES;
  return { title: 'Live market', sub: s.state.line, widgets: [{ t: 'market', span: 12, snap: s, watch, indices, canEdit: ['admin', 'head', 'ops'].includes(user.role), canTrade: TRADERS.includes(user.role) }] };
});
tool('markets/news', async () => { const n = await latestNews(); return { title: 'News', sub: 'From the business papers and the RBI, newest first. Each story opens on the publisher\'s site.', widgets: [{ t: 'news', span: 12, items: n.items, errors: n.errors, at: n.at ? new Date(n.at).toISOString() : null }] }; });
tool('markets/events', async ({ user }) => { const u = await upcoming({ days: 200 }); return { title: 'Coming up', sub: 'Market holidays, tax dates, RBI policy and the firm\'s own dates.', widgets: [{ t: 'events', span: 12, ...u, canEdit: ['admin', 'head', 'ops'].includes(user.role), own: (await getSetting('events')) || [] }] }; });
// Charts: TradingView's free embeddable chart for any NSE or BSE symbol (their data and their branding).
const tvSymbol = (s) => { const v = String(s || '').trim().toUpperCase().replace(/[^A-Z0-9:_&.-]/g, ''); if (!v) return 'NSE:NIFTY'; return v.includes(':') ? v : `NSE:${v}`; };
tool('markets/chart', async ({ q }) => {
  const symbol = tvSymbol(q.s); const watch = (await getSetting('market.watch')) || [];
  const quick = [['Nifty 50', 'NSE:NIFTY'], ['Bank Nifty', 'NSE:BANKNIFTY'], ['Sensex', 'BSE:SENSEX'], ...watch.slice(0, 8).map((w) => [w.name || w.symbol, `${w.exchange || 'NSE'}:${w.symbol}`])];
  return { title: 'Charts', sub: 'TradingView charts for any NSE or BSE symbol, with drawings, indicators and time frames. TradingView supplies the data; how live it is depends on the exchange.', widgets: [
    W.form('', [{ k: 's', label: 'Symbol (for example RELIANCE, NSE:INFY or BSE:SENSEX)', type: 'text', value: symbol }], 'nav.q', { span: 12, submit: 'Show', inline: true, nav: true, args: { path: '/markets/chart' } }),
    W.acts('', quick.map(([label, s]) => ({ label, link: `/markets/chart?s=${encodeURIComponent(s)}` })), { span: 12 }),
    { t: 'tvchart', title: symbol, symbol, span: 12 },
  ] };
});
tool('markets/trade', async ({ user }) => {
  const s = await marketSnapshot(); const watch = (await getSetting('market.watch')) || [];
  const orders = (await col('orders').find({ kind: 'equity' }, { sort: '-at', limit: 60 })).filter((o) => isAll(user) || (codesOf(user) || []).includes(o.placedBy) || o.placedBy === user.code);
  return { title: 'Dealing desk', sub: 'Orders for a client, sent through Motilal Oswal after the client has confirmed them.', widgets: [{ t: 'trade', span: 12, provider: marketProvider(), snap: s, watch, orders }] };
});
act('market.find', async (_c, { text }) => ({ items: await findScrip(text), quiet: true }), ['head', 'ops', 'advisor', 'desk']);
act('market.watch', async ({ user }, { action, symbol, code, name, exchange = 'NSE' }) => {
  const list = (await getSetting('market.watch')) || []; const s = String(symbol || '').trim().toUpperCase(); if (!s) throw new Error('Choose a stock');
  const next = action === 'remove' ? list.filter((x) => x.symbol !== s) : list.some((x) => x.symbol === s) ? list : [...list, { symbol: s, name: name || s, code: String(code || ''), exchange }].slice(0, 60);
  await setSetting('market.watch', next); await audit(user, `market.watch.${action === 'remove' ? 'remove' : 'add'}`, 'settings', 'market.watch', s);
  (await import('../engines/market.js')).clearMarketCache(); return { msg: action === 'remove' ? `${s} taken off the watch list.` : `${s} added to the watch list.` };
}, ['head', 'ops']);
act('market.indices', async ({ user }, { list }) => { const clean = (Array.isArray(list) ? list : []).filter((x) => x?.name && x?.code).map((x) => ({ name: String(x.name).slice(0, 40), exchange: x.exchange === 'BSE' ? 'BSE' : 'NSE', code: String(x.code).slice(0, 20) })).slice(0, 12); await setSetting('market.indices', clean.length ? clean : DEFAULT_INDICES); await audit(user, 'market.indices', 'settings', 'market.indices', clean.map((x) => x.name).join(', ')); (await import('../engines/market.js')).clearMarketCache(); return { msg: 'Indices saved.' }; }, ['head', 'ops']);
act('market.order', async ({ user }, a) => {
  const client = a.clientId ? await col('clients').get(String(a.clientId)) : null; if (!client) throw new Error('Choose the client');
  const acct = (await col('accounts').find({ clientId: client._id })).find((x) => /mo|motilal/i.test(`${x.book || ''} ${x.broker || ''}`)) || null;
  const clientCode = String(a.clientCode || acct?.code || '').trim();
  const r = await placeOrder({ user, client, clientCode, exchange: a.exchange || 'NSE', code: a.code, symbol: a.symbol, side: a.side, qty: a.qty, type: a.type, price: a.price, product: a.product, confirm: a.confirm });
  await audit(user, 'market.order', 'orders', r._id, `${r.side} ${r.qty} ${r.symbol} for ${client.name} (${clientCode}): ${r.status}${r.brokerOrderId ? ` ${r.brokerOrderId}` : ''}`);
  return { msg: `Sent to Motilal Oswal${r.brokerOrderId ? `: order ${r.brokerOrderId}` : ''}. Check its status in the order book.` };
}, ['head', 'advisor', 'desk', 'ops']);
act('events.add', async ({ user }, { date, title, note, kind }) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new Error('Choose the date'); if (!String(title || '').trim()) throw new Error('Give the event a name'); const list = (await getSetting('events')) || []; list.push({ date, title: String(title).slice(0, 120), note: String(note || '').slice(0, 200), kind: kind || 'firm', by: user.code || user.email }); await setSetting('events', list.slice(-300)); return { msg: 'Added to the dates.' }; }, ['head', 'ops']);
act('events.remove', async (_c, { date, title }) => { const list = (await getSetting('events')) || []; await setSetting('events', list.filter((e) => !(e.date === date && e.title === title))); return { msg: 'Removed.' }; }, ['head', 'ops']);
act('news.refresh', async () => { const n = await latestNews({ force: true }); return { msg: n.items.length ? `${n.items.length} stories.` : 'No feed answered. Check the internet connection.', quiet: true }; });

// small read-only boxes used on the home page and the client app
tool('home/newsbox', async () => { const n = await latestNews(); return { items: n.items.slice(0, 8), errors: n.errors }; });
tool('home/eventsbox', async () => { const u = await upcoming({ days: 90 }); return { ...u, items: u.items.slice(0, 7) }; });
tool('home/marketbox', async () => { const s = await marketSnapshot(); return { snap: s }; });

// ---------------------------------------------------------------- wealth visualiser (staff use it with clients)
tool('goals/visual', async () => ({ title: 'Wealth visualiser', sub: 'Show a client how a SIP grows, what a goal needs, how to split their money and where their month goes.', widgets: [{ t: 'wealthtools', span: 12 }] }));

// ---------------------------------------------------------------- Autopilot: what the platform does by itself
// Every automation as a card and a flow (when → the platform → where a person steps in), switchable on and off, with
// what ran today. "Actions" counts the numbers in each run's result (for example "12 reminders sent"); the time saved is
// an estimate at two minutes of manual work per action, and says so.
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const whenText = (w) => (!w ? 'When it happens' : w.every ? `Every ${w.every >= 60 ? `${w.every / 60} h` : `${w.every} min`}` : w.daily ? `Daily at ${w.daily}` : w.weekly ? `${WEEK[w.weekly[0]]}s at ${w.weekly[1]}` : `Day ${w.monthly[0]} of the month at ${w.monthly[1]}`);
tool('ai/autopilot', async ({ user }) => {
  const { A } = await import('../engines/automation.js'); const last = (await getSetting('automation_last')) || {}; const off = (await getSetting('automation_off')) || {};
  const since = new Date(`${todayIST()}T00:00:00+05:30`).toISOString(); const weekAgo = new Date(Date.now() - 7 * 86400e3).toISOString();
  // only numbers that stand for something done (sent, created, alerts, tasks…), never counts of records looked at
  const ACT = /(\d[\d,]*)\s+(?:[a-z'-]+\s+){0,3}?(sent|created|added|raised|opened|assigned|reminders?|alerts?|tasks?|messages?|notices?|calls?|flagged|matched|merged|queued|nudges?|emails?|wishes|greetings?|follow-ups?)\b/gi;
  const actions = (r) => { let n = 0; for (const m of String(r || '').matchAll(ACT)) n += Math.min(1000, Number(m[1].replace(/,/g, '')) || 0); return n; };
  const items = A.filter((a) => a.group !== 'Housekeeping').map((a) => { const l = last[a.id]; return { id: a.id, group: a.group, trigger: a.trigger, does: a.does, human: a.human, when: whenText(a.when), clock: !!a.run, on: !off[a.id], lastAt: l?.at || '', result: l?.result || '', ok: l ? l.ok !== false : null, ms: l?.ms || 0, today: !!l && l.at >= since }; });
  const today = items.filter((x) => x.today); const done = today.reduce((a, x) => a + (x.ok ? actions(x.result) : 0), 0);
  return { title: 'Autopilot', sub: 'What the platform does by itself, and the one moment in each where a person decides.', widgets: [{ t: 'autopilot', span: 12, items, groups: [...new Set(items.map((x) => x.group))], canToggle: user.role === 'admin', canRun: ['admin', 'head', 'ops'].includes(user.role),
    stats: { total: items.length, clock: items.filter((x) => x.clock).length, event: items.filter((x) => !x.clock).length, on: items.filter((x) => x.on).length, ranToday: today.length, actionsToday: done, minutesSaved: done * 2, failedWeek: items.filter((x) => x.ok === false && x.lastAt >= weekAgo).length } }] };
});

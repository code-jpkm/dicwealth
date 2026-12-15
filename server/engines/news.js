// Money and market news for the home page, the client app and the Markets screen, read from the public RSS feeds of
// Indian business papers and the RBI. Each story shows its headline, a short summary as the publisher sends it in the
// feed, the source and the time, and opens on the publisher's own site; nothing else is copied. Feeds are read at most
// every 10 minutes; if they cannot be reached, the last stories stay for six hours. Settings > Firm can change the list
// (setting "news.feeds"), and NEWS_FEEDS in .env can replace it (comma-separated "Name|https://…" entries).
import { getSetting } from '../db.js';
import { marketState } from '../../shared/market.js';
import { getRules } from './incentive.js';

export const DEFAULT_FEEDS = [
  { name: 'Economic Times · Markets', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', tag: 'Markets' },
  { name: 'Economic Times · Stocks', url: 'https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms', tag: 'Markets' },
  { name: 'Economic Times · Economy', url: 'https://economictimes.indiatimes.com/news/economy/rssfeeds/1373380680.cms', tag: 'Economy' },
  { name: 'Mint · Markets', url: 'https://www.livemint.com/rss/markets', tag: 'Markets' },
  { name: 'Moneycontrol · Latest', url: 'https://www.moneycontrol.com/rss/latestnews.xml', tag: 'Markets' },
  { name: 'RBI · Press releases', url: 'https://rbi.org.in/pressreleases_rss.xml', tag: 'RBI' },
];
const TAGS = [
  ['Mutual funds', /\b(mutual funds?|sip|nfo|amfi|fund house|amc|index fund|elss|flexi[- ]?cap|large[- ]?cap|mid[- ]?cap|small[- ]?cap)\b/i],
  ['IPO', /\b(ipo|listing|grey market|gmp|subscribed|anchor investors?)\b/i],
  ['RBI', /\b(rbi|repo rate|monetary policy|mpc|reserve bank)\b/i],
  ['SEBI', /\b(sebi|regulator|circular)\b/i],
  ['Economy', /\b(gdp|inflation|cpi|wpi|fiscal|budget|gst|rupee|forex|exports?|imports?|economy)\b/i],
  ['Gold', /\b(gold|silver|bullion|sgb)\b/i],
  ['Markets', /\b(sensex|nifty|stocks?|shares?|market|bse|nse|rally|crash|fii|dii)\b/i],
];
let cache = { at: 0, items: [], errors: [], feeds: 0 };
let inflight = null;

const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/\s+/g, ' ').trim();
const tagOf = (block, name) => { const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };
/** Times without a zone (the RBI sends "Thu, 16 Apr 2026 12:00:00") are India time. */
function when(s) { const t = String(s || '').trim(); if (!t) return null; const z = /([+-]\d{4}|GMT|UTC|Z|[A-Z]{3})$/.test(t) ? t : `${t} +0530`; const ms = Date.parse(z); return Number.isFinite(ms) ? new Date(ms).toISOString() : null; }

/** Reads RSS 2.0 and Atom. */
export function parseFeed(xml, feed = {}) {
  const out = []; const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks.slice(0, 40)) {
    const title = decode(tagOf(b, 'title')); if (!title) continue;
    let link = decode(tagOf(b, 'link')); if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; } link = link.trim();
    if (!/^https?:\/\//i.test(link)) continue;
    const at = when(tagOf(b, 'pubDate') || tagOf(b, 'updated') || tagOf(b, 'published') || tagOf(b, 'dc:date'));
    let summary = decode(tagOf(b, 'description') || tagOf(b, 'summary') || tagOf(b, 'content')); if (summary.toLowerCase().startsWith(title.toLowerCase())) summary = summary.slice(title.length).trim();
    if (summary.length > 180) summary = `${summary.slice(0, 177).replace(/\s+\S*$/, '')}…`;
    const tag = (TAGS.find(([, re]) => re.test(`${title} ${summary}`)) || [feed.tag || 'Markets'])[0];
    out.push({ title: title.length > 200 ? `${title.slice(0, 197)}…` : title, link, at, summary, source: feed.name || '', tag });
  }
  return out;
}

async function feedList() {
  const env = String(process.env.NEWS_FEEDS || '').trim();
  if (env) return env.split(',').map((x) => { const [name, url] = x.includes('|') ? x.split('|') : [new URL(x.trim()).hostname, x]; return { name: name.trim(), url: url.trim(), tag: 'Markets' }; }).filter((f) => /^https?:\/\//.test(f.url));
  const saved = await getSetting('news.feeds'); return Array.isArray(saved) && saved.length ? saved.filter((f) => f?.url && f.on !== false) : DEFAULT_FEEDS;
}
async function readOne(f) {
  const r = await fetch(f.url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 (DIC Wealth news reader)', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' } });
  if (!r.ok) throw new Error(`${f.name}: HTTP ${r.status}`); return parseFeed(await r.text(), f);
}

/** All stories, newest first, without repeats (the same headline from two feeds shows once). */
export async function latestNews({ force = false } = {}) {
  const fresh = Date.now() - cache.at < 10 * 60 * 1000; if (fresh && !force && cache.items.length) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const feeds = await feedList(); const errors = []; const all = [];
    const res = await Promise.allSettled(feeds.map(readOne));
    res.forEach((r, i) => { if (r.status === 'fulfilled') all.push(...r.value); else errors.push(`${feeds[i].name}: ${String(r.reason?.message || r.reason).replace(/^.*?: /, '')}`); });
    const seen = new Set(); const items = [];
    for (const x of all.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))) { const k = x.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80); if (seen.has(k) || seen.has(x.link)) continue; seen.add(k); seen.add(x.link); items.push(x); }
    if (items.length) cache = { at: Date.now(), items: items.slice(0, 120), errors, feeds: feeds.length };
    else cache = { ...cache, errors, feeds: feeds.length, at: cache.items.length && Date.now() - cache.at < 6 * 3600 * 1000 ? cache.at : Date.now() };
    return cache;
  })().finally(() => { inflight = null; });
  return inflight;
}
export const clearNewsCache = () => { cache = { at: 0, items: [], errors: [], feeds: 0 }; };

// ---- what is coming up: market holidays, tax dates, the RBI's policy dates and the firm's own events
const RBI_MPC = [['2026-12-04', 'RBI policy decision', 'Monetary Policy Committee, 2–4 Dec'], ['2027-02-05', 'RBI policy decision', 'Monetary Policy Committee, 3–5 Feb 2027 (as scheduled by the RBI)']];
const md = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export async function upcoming({ days = 120, client = null } = {}) {
  const R = await getRules();
  const t = new Date(); const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t); const end = new Date(t.getTime() + days * 86400000).toISOString().slice(0, 10); const y = Number(today.slice(0, 4));
  const ev = [];
  for (const h of R.market?.holidays || []) ev.push({ date: h, kind: 'holiday', title: 'Stock market holiday', note: 'NSE and BSE closed' });
  for (const yy of [y, y + 1]) {
    for (const [m, d, part] of [[6, 15, 'first'], [9, 15, 'second'], [12, 15, 'third'], [3, 15, 'last']]) ev.push({ date: md(yy, m, d), kind: 'tax', title: `Advance tax, ${part} instalment`, note: 'Due date under the Income-tax Act' });
    ev.push({ date: md(yy, 7, 31), kind: 'tax', title: 'Income-tax return due (most individuals)', note: 'The usual date; the tax department sometimes extends it' });
    ev.push({ date: md(yy, 12, 31), kind: 'tax', title: 'Last day for belated or revised returns', note: 'For the previous financial year' });
    ev.push({ date: md(yy, 2, 1), kind: 'policy', title: 'Union Budget', note: 'Usually presented on 1 February' });
    ev.push({ date: md(yy, 3, 31), kind: 'tax', title: 'Financial year ends', note: 'Last day for 80C investments (ELSS, PPF) under the old regime' });
  }
  for (const [date, title, note] of RBI_MPC) ev.push({ date, kind: 'policy', title, note });
  for (const e of (await getSetting('events')) || []) if (e?.date && e?.title) ev.push({ date: e.date, kind: e.kind || 'firm', title: e.title, note: e.note || '', link: e.link || '' });
  if (client) for (const e of client) ev.push(e);
  const st = marketState(new Date(), { preOpen: R.market?.preOpen, open: R.market?.open, close: R.market?.close, holidays: R.market?.holidays });
  const list = ev.filter((e) => e.date >= today && e.date <= end).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const seen = new Set(); const out = list.filter((e) => { const k = `${e.date}|${e.title}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { today, market: { state: st.state, label: st.label, line: st.line }, items: out.map((e) => ({ ...e, inDays: Math.round((Date.parse(e.date) - Date.parse(today)) / 86400000) })) };
}

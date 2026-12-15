// What the scenery's words and ticker say, for staff, clients and sign-in pages.
import { weatherIcon } from './live.js';
import { fmtTickerNumber } from './DayScene.jsx';

/** The clock chip's icon follows the sky: sunrise, sun or the weather, sunset, moon. */
export const clockIcon = (s) => { const n = s.weather?.now; if (s.period === 'night') return n && !['clear', 'partly'].includes(n.kind) ? weatherIcon(n, true) : 'moon'; if (s.period === 'dawn') return 'sunrise'; if (s.period === 'evening') return 'sunset'; return n && n.kind !== 'clear' ? weatherIcon(n, false) : 'sun'; };
export function heroLine(s) { const b = s.data?.book; const parts = [s.market.line]; if (b?.sipsToday?.count) parts.push(`${b.sipsToday.count} SIP${b.sipsToday.count > 1 ? 's go' : ' goes'} out today.`); if (s.festival) parts.push(`Happy ${s.festival.name}!`); return parts.join(' '); }
export function marketTickerText(m) { if (m.state === 'open') return `Market open · closes ${m.close}`; if (m.state === 'pre') return `Pre-open · opens in ${m.opensIn} min`; if (m.today && m.opensIn != null) return `Market opens at ${m.open}`; const when = !m.next ? '' : m.next.inDays === 1 ? 'tomorrow' : ({ Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday' }[m.next.weekday] || ''); return `${m.label} · opens ${when} ${m.open}`.replace(/\s+/g, ' '); }
export const marketDot = (m) => (m.state === 'open' ? '#3EE08F' : m.state === 'pre' ? '#FFC04D' : '#8A93A8');
export function staffTicker(s) {
  const d = s.data; if (!d) return []; const b = d.book || {}; const w = d.weather?.now; const air = d.weather?.air; const idx = d.market?.index;
  return [{ text: marketTickerText(s.market), dot: marketDot(s.market) }, idx && { text: `${idx.name} ${idx.changePct >= 0 ? '▲' : '▼'} ${Math.abs(idx.changePct).toFixed(2)}%${idx.level ? ` · ${Math.round(idx.level).toLocaleString('en-IN')}` : ''}`, tone: idx.changePct >= 0 ? 'up' : 'down' },
    b.aum ? { text: `${b.all ? 'Assets with the firm' : 'My book'} ${fmtTickerNumber(b.aum)}`, tone: 'gold' } : null, b.sipBook ? { text: `SIP book ${fmtTickerNumber(b.sipBook)} a month` } : null,
    b.sipsToday ? { text: b.sipsToday.count ? `${b.sipsToday.count} SIP${b.sipsToday.count > 1 ? 's go' : ' goes'} out today · ${fmtTickerNumber(b.sipsToday.amount)}` : 'No SIP debits today' } : null,
    b.staff ? { text: `${b.onDuty} of ${b.staff} colleagues on duty`, tone: 'dim' } : null, b.tasksDue ? { text: `${b.tasksDue} task${b.tasksDue > 1 ? 's' : ''} due for you`, tone: 'dim' } : null,
    w ? { text: `${d.place} ${w.temp}°C · ${w.label}${air ? ` · AQI ${air.aqi} ${air.label}` : ''}`, tone: 'dim' } : null, d.festival ? { text: `Happy ${d.festival.name}!`, tone: 'gold' } : null].filter(Boolean);
}

/** The client's own live line: their money, their next SIP, the market, the weather where they are. */
export function clientTicker(s, d) {
  const sc = s.data; const w = sc?.weather?.now; const air = sc?.weather?.air; const next = (d?.calendar || [])[0];
  return [{ text: marketTickerText(s.market), dot: marketDot(s.market) },
    d?.totals?.total ? { text: `Your investments ${fmtTickerNumber(d.totals.total)}`, tone: 'gold' } : null,
    next ? { text: `Next SIP ${fmtTickerNumber(next.amount)} on ${new Date(`${next.date}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` } : null,
    d?.totals?.sip ? { text: `SIPs ${fmtTickerNumber(d.totals.sip)} a month` } : null,
    w ? { text: `${sc.place} ${w.temp}°C · ${w.label}${air ? ` · AQI ${air.aqi} ${air.label}` : ''}`, tone: 'dim' } : null,
    sc?.festival ? { text: `Happy ${sc.festival.name}!`, tone: 'gold' } : null].filter(Boolean);
}
/** Sign-in pages: the market and the weather only. */
export function publicTicker(s) {
  const sc = s.data; const w = sc?.weather?.now; const air = sc?.weather?.air;
  return [{ text: marketTickerText(s.market), dot: marketDot(s.market) }, w ? { text: `${sc.place} ${w.temp}°C · ${w.label}${air ? ` · AQI ${air.aqi} ${air.label}` : ''}`, tone: 'dim' } : null, sc?.festival ? { text: `Happy ${sc.festival.name}!`, tone: 'gold' } : null, { text: 'Mutual fund investments are subject to market risks. Read all scheme related documents carefully.', tone: 'dim' }].filter(Boolean);
}

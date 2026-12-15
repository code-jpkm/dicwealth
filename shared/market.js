// The stock market's day, India time: NSE equity hours (pre-open 9:00, open 9:15 to 3:30) on weekdays that are not
// exchange holidays. Hours and holidays come from the rules (Settings > Rules: market), so next year's list is one
// edit. Used by the server and by the scenery's clock, so a preview time (?sceneAt=) moves the market with it.
const FMT = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }) : null;

/** The India-time parts of a moment: year, month, day, hours, minutes, weekday, the date key and minutes after midnight. */
export function istParts(d = new Date()) {
  const p = FMT.formatToParts(d); const g = (t) => p.find((x) => x.type === t)?.value || '';
  const hh = Number(g('hour')) % 24; const mm = Number(g('minute'));
  return { year: Number(g('year')), month: Number(g('month')), day: Number(g('day')), hours: hh, minutes: mm, weekday: g('weekday'), key: `${g('year')}-${g('month')}-${g('day')}`, min: hh * 60 + mm };
}

const hm = (s, dflt) => { const m = String(s || dflt).match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : hm(dflt, '00:00'); };
const clock = (mins) => { const h = Math.floor(mins / 60); const m = mins % 60; return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
const DAYS = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

/**
 * Where the market stands at a moment. cfg: { preOpen, open, close, holidays: ['YYYY-MM-DD'] }.
 * minutesOverride: a preview time of day (minutes after midnight) on the same date.
 */
export function marketState(at = new Date(), cfg = {}, minutesOverride = null) {
  const pre = hm(cfg.preOpen, '09:00'); const open = hm(cfg.open, '09:15'); const close = hm(cfg.close, '15:30'); const hol = new Set(cfg.holidays || []);
  const t = istParts(at); const min = minutesOverride ?? t.min;
  const trading = (p) => !['Sat', 'Sun'].includes(p.weekday) && !hol.has(p.key);
  const today = trading(t);
  let state = 'closed';
  if (today && min >= pre && min < open) state = 'pre';
  else if (today && min >= open && min < close) state = 'open';
  let next = null;
  for (let i = 0; i < 14 && !next; i += 1) { const p = istParts(new Date(at.getTime() + i * 864e5)); if (trading(p) && (i > 0 || min < open)) next = { key: p.key, weekday: p.weekday, inDays: i }; }
  const opensIn = state === 'pre' || (today && min < pre) ? open - min : null;
  const closesIn = state === 'open' ? close - min : null;
  let label; let line;
  if (state === 'open') { label = 'Market open'; line = closesIn <= 30 ? `The market closes in ${closesIn} min.` : `The market is open till ${clock(close)}.`; }
  else if (state === 'pre') { label = 'Pre-open'; line = `The market opens in ${opensIn} min.`; }
  else if (today && min < pre) { label = 'Market opens later'; line = `The market opens at ${clock(open)}.`; }
  else {
    label = hol.has(t.key) ? 'Market holiday' : today ? 'Market closed' : 'Weekend';
    const when = !next ? '' : next.inDays === 1 ? 'tomorrow' : `on ${DAYS[next.weekday] || next.weekday}`;
    line = `${hol.has(t.key) ? 'An exchange holiday today. ' : today ? 'The market has closed for the day. ' : ''}It opens ${when} at ${clock(open)}.`.trim();
  }
  return { state, label, line, today, opensIn, closesIn, next, open: clock(open), close: clock(close) };
}

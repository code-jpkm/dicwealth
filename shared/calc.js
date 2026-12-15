// Calculators and the goal simulation. Pure functions, used in the browser (instant sliders) and on the server (monthly tracking).
const r12 = (annual) => (1 + annual) ** (1 / 12) - 1;
export const fvSip = (monthly, annual, years, stepUp = 0) => { const r = r12(annual); let v = 0, m = monthly; for (let i = 1; i <= years * 12; i++) { v = (v + m) * (1 + r); if (i % 12 === 0) m *= 1 + stepUp; } return v; };
export const investedSip = (monthly, years, stepUp = 0) => { let t = 0, m = monthly; for (let y = 0; y < years; y++) { t += m * 12; m *= 1 + stepUp; } return t; };
export const fvLumpsum = (amount, annual, years) => amount * (1 + annual) ** years;
export const sipForTarget = (target, annual, years, stepUp = 0) => (target > 0 ? target / fvSip(1, annual, years, stepUp) : 0);
export const emi = (principal, annual, years) => { const r = annual / 12, n = years * 12; return r ? (principal * r * (1 + r) ** n) / ((1 + r) ** n - 1) : principal / n; };
export function swp(corpus, monthly, annual, years) { const r = r12(annual); let v = corpus, lasted = 0; const path = []; for (let i = 1; i <= years * 12; i++) { v = v * (1 + r) - monthly; if (v <= 0) { v = 0; break; } lasted = i; if (i % 12 === 0) path.push(v); } return { balance: v, lastedMonths: lasted, path }; }
export function stp(amount, monthly, fromRate, toRate) { const rf = r12(fromRate), rt = r12(toRate); let a = amount, b = 0, m = 0; while (a > 0 && m < 600) { a *= 1 + rf; const x = Math.min(a, monthly); a -= x; b = (b + x) * (1 + rt); m++; } return { months: m, value: a + b }; }
export function retirement({ age, retireAge, lifeTo = 85, monthlyExpense, inflation = 0.06, preReturn = 0.12, postReturn = 0.07, existing = 0 }) { const yrs = Math.max(0, retireAge - age); const expAtRet = monthlyExpense * (1 + inflation) ** yrs; const real = (1 + postReturn) / (1 + inflation) - 1; const n = Math.max(1, lifeTo - retireAge); const corpus = real ? (expAtRet * 12 * (1 - (1 + real) ** -n)) / real : expAtRet * 12 * n; const gap = Math.max(0, corpus - fvLumpsum(existing, preReturn, yrs)); return { years: yrs, expenseAtRetirement: expAtRet, corpus, gap, sip: sipForTarget(gap, preReturn, yrs) }; }
export const costOfDelay = (monthly, annual, years, delayYears) => ({ now: fvSip(monthly, annual, years), later: fvSip(monthly, annual, Math.max(0, years - delayYears)), lost: fvSip(monthly, annual, years) - fvSip(monthly, annual, Math.max(0, years - delayYears)), sipToCatchUp: sipForTarget(fvSip(monthly, annual, years), annual, Math.max(0.1, years - delayYears)) });
// XIRR by bisection. flows: [{date:'YYYY-MM-DD', amount}] (money out negative, value today positive)
export function xirr(flows) { if (flows.length < 2 || !flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null; const t0 = new Date(flows[0].date); const f = (r) => flows.reduce((s, x) => s + x.amount / (1 + r) ** ((new Date(x.date) - t0) / 31557600000), 0); let lo = -0.95, hi = 5; if (f(lo) * f(hi) > 0) return null; for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (f(lo) * f(mid) <= 0) hi = mid; else lo = mid; } return (lo + hi) / 2; }

// Equity share by years to the goal: equity only for long-term growth, stepping down as the date nears.
export const glide = (yearsLeft, startShare = 1) => startShare * (yearsLeft >= 7 ? 1 : yearsLeft >= 5 ? 0.7 : yearsLeft >= 3 ? 0.5 : yearsLeft >= 1 ? 0.25 : 0);
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gauss = (u) => { let a = 0, b = 0; while (a === 0) a = u(); while (b === 0) b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); };
// Monte Carlo: thousands of market paths drawn from the house expectations. Returns the chance of meeting the goal.
// g: { type, amountToday, startYear, years, lumpsum, existing, monthlySip, stepUp, equityShare, pauseYear, crashYear, crashPct }
export function simulate(g, m = {}, opts = {}) {
  const A = m.assets || { equity: { ret: 0.12, vol: 0.18 }, debt: { ret: 0.07, vol: 0.04 } }; const infl = m.inflation ?? 0.06; const paths = opts.paths || m.paths || 2000; const u = rng(opts.seed || 20261210);
  const start = Math.max(0, Math.round(g.startYear || 0)); const span = g.type === 'Stream of payments' || g.type === 'Repeating cost' ? Math.max(1, Math.round(g.years || 1)) : 1; const horizon = start + span; const need = (y) => (y >= start && y < start + span ? (g.amountToday || 0) * (1 + infl) ** y : 0);
  const eq0 = g.equityShare ?? 1; let ok = 0; const ends = []; const byYear = Array.from({ length: horizon + 1 }, () => []); let shortSum = 0;
  for (let p = 0; p < paths; p++) {
    let v = (g.lumpsum || 0) + (g.existing || 0); let sip = g.monthlySip || 0; let good = true; byYear[0].push(v);
    for (let y = 0; y < horizon; y++) {
      const w = g.type === 'Emergency fund' ? 0 : glide(start - y, eq0); let re = Math.exp(Math.log(1 + A.equity.ret) - (A.equity.vol ** 2) / 2 + A.equity.vol * gauss(u)) - 1; const rd = Math.exp(Math.log(1 + A.debt.ret) - (A.debt.vol ** 2) / 2 + A.debt.vol * gauss(u)) - 1;
      if (g.crashYear && y + 1 === g.crashYear) re = -(g.crashPct || 0.3); const ret = w * re + (1 - w) * rd; const pay = need(y);
      if (pay) { v -= pay; if (v < 0) { good = false; shortSum += -v; v = 0; } }
      const add = y < start && !(g.pauseYear && y + 1 === g.pauseYear) ? sip * 12 : 0; v = v * (1 + ret) + add * (1 + ret / 2); if (y < start) sip *= 1 + (g.stepUp || 0); byYear[y + 1].push(v);
    }
    if (good) ok++; ends.push(v);
  }
  const q = (arr, f) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(f * s.length))]; };
  return { prob: ok / paths, target: (g.amountToday || 0) * (1 + infl) ** start, totalNeed: Array.from({ length: span }, (_, i) => need(start + i)).reduce((a, b) => a + b, 0), median: q(ends, 0.5), band: byYear.map((a, y) => ({ year: y, p10: q(a, 0.1), p50: q(a, 0.5), p90: q(a, 0.9) })), avgShortfall: shortSum / paths, equityNow: g.type === 'Emergency fund' ? 0 : glide(start, eq0) };
}
// Three answers: the corpus needed today, or the monthly SIP, or the SIP beside a given lump sum, each at the chosen confidence.
export function solve(g, m, confidence = 0.85, opts = {}) {
  const find = (mk, hi) => { let lo = 0; let h = hi; for (let i = 0; i < 12 && simulate(mk(h), m, { paths: 600, ...opts }).prob < confidence; i++) h *= 2; for (let i = 0; i < 18; i++) { const mid = (lo + h) / 2; if (simulate(mk(mid), m, { paths: 600, ...opts }).prob >= confidence) h = mid; else lo = mid; } return h; };
  const base = { ...g, existing: g.existing || 0 }; const t = (g.amountToday || 0) * Math.max(1, g.years || 1);
  return { corpusToday: find((x) => ({ ...base, lumpsum: x, monthlySip: 0 }), Math.max(1000, t)), sipOnly: g.startYear > 0 ? find((x) => ({ ...base, lumpsum: 0, monthlySip: x }), Math.max(500, t / Math.max(12, g.startYear * 12))) : null, sipWithLumpsum: g.startYear > 0 ? find((x) => ({ ...base, monthlySip: x }), Math.max(500, t / Math.max(12, g.startYear * 12))) : null };
}
export const confidenceFor = (priority, steadyIncome = true) => ({ 'Must have': steadyIncome ? 0.95 : 0.97, Important: steadyIncome ? 0.85 : 0.9, Wish: 0.7 })[priority] || 0.85;
// Risk questionnaire: stated answers plus observed behaviour.
export const RISK_QUESTIONS = [
  ['How many years before you need most of this money?', [['Under 3 years', 0], ['3 to 5 years', 2], ['5 to 10 years', 4], ['Over 10 years', 6]]],
  ['If your investments fell 20% in a year, you would', [['Sell everything', 0], ['Sell some', 2], ['Wait', 4], ['Invest more', 6]]],
  ['How steady is your income?', [['Irregular', 0], ['Seasonal', 2], ['Steady salary or pension', 4], ['Steady, with a large surplus', 6]]],
  ['How much of your savings is already in shares or equity funds?', [['None', 0], ['Under a quarter', 2], ['About half', 4], ['Most of it', 6]]],
  ['What matters more to you?', [['Not losing money', 0], ['Small, steady growth', 2], ['Balanced growth', 4], ['Highest long-term growth', 6]]],
  ['Do you have an emergency fund of six months of expenses?', [['No', 0], ['Partly', 2], ['Yes', 4], ['Yes, and insurance too', 6]]],
  ['Who depends on your income?', [['Parents, spouse and children', 0], ['Spouse and children', 2], ['Spouse only', 4], ['No one', 6]]],
  ['Your experience with market-linked investments', [['None', 0], ['Under 3 years', 2], ['3 to 10 years', 4], ['Over 10 years', 6]]],
];
export function riskProfile(answers = [], observed = {}) { let score = answers.reduce((s, a, i) => s + (RISK_QUESTIONS[i]?.[1][a]?.[1] || 0), 0); const max = RISK_QUESTIONS.length * 6; let note = ''; if (observed.equityShare != null) { const stated = score / max; if (Math.abs(stated - observed.equityShare) > 0.3) note = observed.equityShare > stated ? 'Holds more equity than the answers suggest' : 'Holds less equity than the answers suggest'; score = Math.round(score * 0.75 + observed.equityShare * max * 0.25); } const p = score / max; return { score, max, profile: p < 0.25 ? 'Conservative' : p < 0.45 ? 'Moderate' : p < 0.62 ? 'Balanced' : p < 0.8 ? 'Growth' : 'Aggressive', observed: note, equityShare: p < 0.25 ? 0.2 : p < 0.45 ? 0.4 : p < 0.62 ? 0.6 : p < 0.8 ? 0.8 : 0.95 }; }
export const haversine = (a, b) => { const R = 6371000, t = Math.PI / 180; const dLat = (b.lat - a.lat) * t, dLng = (b.lng - a.lng) * t; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };

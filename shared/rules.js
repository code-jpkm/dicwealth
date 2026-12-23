// Default rules (version 1). These are the firm's current workbook rules; every value is editable in Settings > Rules
// and each change is stored as a new dated version. Personal rates and salaries are data, never defaults here.
export const DEFAULT_RULES = {
  version: 1,
  effectiveFrom: '2026-01-01',
  incentive: {
    base: 'gross', // 'gross' | 'net' (net of the broker's share)
    slab: [[0, 0], [3, 0.03], [5, 0.04], [10, 0.05], [15, 0.06], [20, 0.07], [25, 0.08], [30, 0.09]], // x lower bound, % on advisory brokerage
    brokerageMeritPer1000: 6,
    selfAcquiredCountsAs: 'acquisition',
    // The acquirer's share. Motilal Oswal: rate / divisor x DIC's own share (gross less the broker's sharing); the personal
    // rate is quoted on gross at a 70% payout, hence 0.7. Bahubali: the file already carries it (the Share column).
    acquirerShare: { method: 'dic-share', divisor: 0.7 }, // method 'gross' = the old workbook way: rate x gross
    cycle: 'half-monthly', // first 15 days, then full month less the first close
    bahubali: { brokerCut: 0.25, ownShare: 0.75, firmCodes: [], inIncentive: false }, // firmCodes: acquirer codes that are the firm itself (set from the data at seed); inIncentive: off until the file layout is confirmed
    saleBase: { monthly: 12, weekly: 52 },
    mfScheme: { // the redemption-protected scheme; off until the owner sets it
      enabled: false, netSales: true, exemptReasons: ['goal reached', 'medical', 'education'], clawbackMonths: 12,
      sipStages: [[1, 0.4], [6, 0.3], [12, 0.3]], trailShare: { 'mutual fund advisor': 0.1, 'equity advisor': 0.05 },
      retention: { maxRedemptionRatio: 0.02, minSipSurvival: 0.9, multiplier: 1.1 }, carryForwardDeficit: true, churnNetDays: 30,
    },
  },
  kra: {
    'equity advisor': { meritTarget: 3.5, incentiveCutoff: 2, brokerageX: 3, newAumX: 100, sipX: 3 },
    'mutual fund advisor': { meritTarget: 3.5, incentiveCutoff: 2, brokerageX: 0, newAumX: 150, sipX: 4 },
    pv: { trail: 0.01, growth: 0.12, discount: 0.10, years: 10, sipStopPerYear: 0.2, attritionPerYear: 0.15, brokerageDecayPerYear: 0.25 },
  },
  tiers: { // score = wRevenue*revenue rank + wPotential*potential rank + wReference*reference rank
    weights: { revenue: 0.5, potential: 0.35, reference: 0.15 },
    cut: [['Platinum', 0.9], ['Gold', 0.7], ['Silver', 0.4], ['Bronze', 0]],
    contactDays: { Platinum: 30, Gold: 60, Silver: 90, Bronze: 180 },
  },
  desk: { clocks: { L1: { firstReplyMin: 15, resolveHours: 4 }, L2: { hours: 24 }, L3: { hours: 48 }, L4: { hours: 8 } }, ownerAfterDays: 3 },
  work: { nudgeAfterDays: 0, headAfterDays: 2, ownerAfterDays: 5, helpSlipEscalateHours: 4, onboardingIdleHours: 48, orderUnallottedDays: 3 },
  engage: {
    quietHours: [20, 9], weeklyCapPerClient: 2, monthlyBudget: 15000, rates: { marketing: 0.8631, utility: 0.115, service: 0.115, sms: 0.2, voicePerMin: 3 },
    languages: ['en', 'hi', 'bn'], dormantMonths: [6, 12, 24], quietClientDays: 45, sipReminderDays: 2, sipRenewalDays: 30, balanceWatchDays: 3,
    redemptionCallAbove: 200000, marketFallPct: 3,
    footer: 'AMFI Registered Mutual Fund Distributor. Mutual fund investments are subject to market risks, read all scheme related documents carefully.',
  },
  hr: { shiftStart: '10:00', shiftEnd: '18:30', graceMin: 15, geofenceMeters: 150, office: { lat: 23.5204, lng: 87.3119, name: 'Head office' }, autoCloseAt: '23:00', trackEveryMin: 5, locationRetentionDays: 90, selfieRequired: false, faceMatch: 'review' },
  staff: { panel: 'dashboard' }, // what everyone except the admin sees: 'dashboard' (the CRM dashboard only) or 'portal' (every module of their role)
  security: { exportRowLimit: 200, revealNeedsReason: true, leaverWatchDays: 90 },
  goals: { paths: 2000, assets: { equity: { ret: 0.12, vol: 0.18 }, debt: { ret: 0.07, vol: 0.04 }, gold: { ret: 0.08, vol: 0.14 } }, inflation: 0.06, core: 0.7, satellite: 0.3 },
  tax: { ltcgExempt: 125000, ltcgRate: 0.125, stcgRate: 0.2 },
  // NSE equity hours and exchange holidays (weekdays only). Add next year's list when NSE publishes it.
  market: { preOpen: '09:00', open: '09:15', close: '15:30', holidays: ['2026-12-25'], index: 'Nifty 50' },
  finance: { gstRate: 0.18, tdsRate: 0.02, tdsThreshold: 20000, gstInvoiceDay: 10, gstDueDay: 15, newInvestorIncentive: { rate: 0.01, cap: 2000, holdMonths: 12 } },
};
export const slabFor = (x, slab = DEFAULT_RULES.incentive.slab) => { let r = 0; for (const [lo, p] of slab) if (x >= lo) r = p; return r; };
export const deepMerge = (a, b) => {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b === undefined ? a : b;
  const o = { ...(a || {}) };
  for (const k of Object.keys(b)) o[k] = deepMerge(a?.[k], b[k]);
  return o;
};

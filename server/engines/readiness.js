// Go-live progress: which features of the blueprint work on THIS installation today, worked out from the connections
// set in .env and the data actually loaded, and what is left to switch the rest on. Nothing here is ticked by hand
// (except the outside security test, which only a person can record): a feature turns to "works" by itself once what
// it needs is there.
import { col, getSetting } from '../db.js';
import { FEATURES } from '../../shared/blueprint.js';
import { channelMode } from './comms.js';

const set = (...k) => k.every((x) => !!process.env[x]);
const CHANNELS = ['email', 'whatsapp', 'sms'];

// What each feature that is not complete in the code alone needs: all of the list.
export const NEEDS = {
  // accounts and connections
  A10: ['channel'], B5: ['channel'], B6: ['channel'], B16: ['channel', 'voice'], B23: ['channel'],
  C7: ['whatsapp', 'https'], C8: ['whatsapp'], C9: ['voice', 'https'], D1: ['email', 'whatsapp', 'https'], D4: ['voice', 'https'],
  E7: ['exchange'], E8: ['exchange'], E22: ['whatsapp', 'https'], F2: ['esign', 'kyc'], F4: ['kyc'], F5: ['exchange'],
  G2: ['channel'], G4: ['channel'], G22: ['channel', 'index'], H10: ['channel'], H11: ['channel'], R16: ['aa', 'https'],
  S1: ['email', 'whatsapp'], S4: ['whatsapp'], T4: ['otp', 'https'],
  // registrar and broker files
  E6: ['rta_sip'], E10: ['rta_tx'], F8: ['rta_tx'], F9: ['rta_tx'], F10: ['rta_sip'], F11: ['rta_tx'], G1: ['rta_tx'], G5: ['rta_tx'],
  G6: ['rta_sip'], G7: ['rta_tx'], G10: ['rta_tx'], G11: ['rta_tx'], G12: ['rta_tx'], G13: ['rta_tx', 'rta_sip'], G14: ['rta_tx', 'ledger'],
  G15: ['rta_holdings'], G16: ['rta_holdings'], G18: ['rta_tx'], G21: ['rta_holdings'], H6: ['brokerage_2m'], H8: ['ledger'], I11: ['rta_tx'],
  P2: ['rta_brok'], P3: ['rta_brok', 'rta_holdings'], R19: ['rta_tx'],
  // a phone, an outside test
  N1: ['android', 'https'], N2: ['android', 'https'], N8: ['android', 'https'], S15: ['pentest'],
};

// Each step: what it is, what kind of thing the firm supplies, how, and the keys it takes in .env.
export const STEPS = {
  https: { label: 'The server on a public https address', kind: 'Hosting', how: 'Run the Docker image or render.yaml on a host in an India region and set APP_URL to its https address. Phones, WhatsApp, the voice line, the OTP phone and the Account Aggregator all call this address.', keys: 'APP_URL' },
  email: { label: 'Email from a firm mailbox', kind: 'Account', how: 'The SMTP details of any firm mailbox (for Google Workspace or Microsoft 365, an app password).', keys: 'SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM' },
  whatsapp: { label: 'WhatsApp Business (Cloud API)', kind: 'Account', how: 'A Meta Business account, a WhatsApp number for the firm and a permanent access token; give Meta the webhook address shown in Settings > Connections.', keys: 'WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN, WA_APP_SECRET, WA_VERIFY_TOKEN, WA_BUSINESS_ACCOUNT_ID' },
  sms: { label: 'SMS (MSG91, Twilio or Exotel)', kind: 'Account', how: 'A provider account, with the firm and every template registered on DLT; put each template\'s DLT id on it in Engage > Templates.', keys: 'MSG91_AUTHKEY, MSG91_SENDER (or the Twilio or Exotel keys)' },
  channel: { label: 'One message channel: email, WhatsApp or SMS', kind: 'Account', how: 'Done as soon as any one of the three is connected.', keys: '' },
  voice: { label: 'Voice line (Exotel or Twilio)', kind: 'Account', how: 'A virtual number, and the provider\'s voice-agent flow pointed at the voice address in Settings > Connections.', keys: 'EXOTEL_* or TWILIO_* (VOICE_PROVIDER when both)' },
  index: { label: 'Index levels for the market-fall trigger', kind: 'Account', how: 'The Motilal Oswal API keys that also run Markets, or any JSON index feed.', keys: 'MOSL_* or INDEX_FEED_URL' },
  exchange: { label: 'Exchange order platform (BSE StAR MF or NSE NMF II)', kind: 'Account and adapter', how: 'The firm\'s API login on the exchange platform, and a small adapter for that platform: the app posts every confirmed order to it.', keys: 'ORDER_RAIL_URL, ORDER_RAIL_KEY, ORDER_RAIL_NAME' },
  kyc: { label: 'KYC check by PAN (a KRA or KYC aggregator)', kind: 'Account and adapter', how: 'An account with a KYC registration agency or an aggregator, and a small adapter for its API.', keys: 'KYC_API_URL, KYC_API_KEY' },
  esign: { label: 'Aadhaar e-sign and video KYC', kind: 'Account and connector', how: 'An agreement with a licensed provider; its connector is added to the app once the provider is chosen.', keys: 'Added with the connector' },
  aa: { label: 'Account Aggregator (Setu)', kind: 'Account', how: 'Register the firm as a Financial Information User with Setu (or a partner with the same calls).', keys: 'AA_URL, AA_CLIENT_ID, AA_CLIENT_SECRET, AA_PRODUCT_ID' },
  otp: { label: 'OTP relay phone', kind: 'Setup', how: 'An SMS-forwarder app on the firm-owned phone posting each OTP to the OTP address in Settings > Connections; done when the first OTP arrives.', keys: 'HOOK_KEY' },
  rta_tx: { label: 'Registrar transaction files (CAMS and KFintech)', kind: 'Files', how: 'The registrars\' transaction mailback reports, through the firm mailbox or Data > Uploader; the WealthElite transaction export works too.', keys: 'IMAP_HOST, IMAP_USER, IMAP_PASS (for the mailbox)' },
  rta_sip: { label: 'Registrar SIP register', kind: 'Files', how: 'The SIP, STP and SWP registration report from CAMS and KFintech, or the WealthElite SIP report.', keys: '' },
  rta_holdings: { label: 'Holdings by scheme', kind: 'Files', how: 'The registrars\' folio balance (valuation) report; holdings are also built from the transaction files.', keys: '' },
  rta_brok: { label: 'Registrar brokerage statements', kind: 'Files', how: 'The trail and upfront brokerage statements from CAMS and KFintech.', keys: '' },
  ledger: { label: 'Broker ledger-balance file', kind: 'Files', how: 'The client ledger-balance report from the Motilal Oswal and Bahubali back offices.', keys: '' },
  brokerage_2m: { label: 'A second month of brokerage files', kind: 'Files', how: 'The next month\'s brokerage files from both brokers, loaded like the first.', keys: '' },
  android: { label: 'The Android staff app on a phone', kind: 'Phone', how: 'Build the APK (mobile folder: npm run build:apk with a free Expo account), install it, check in, lock the phone and move; done when its first point arrives.', keys: '' },
  pentest: { label: 'An outside security test', kind: 'Service', how: 'Commission a penetration test before launch and once a year, and record it on this page.', keys: '' },
};

// What is in place on this installation now.
export async function inPlace() {
  const has = {};
  const url = String(process.env.APP_URL || '');
  has.https = /^https:\/\//i.test(url) && !/\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url);
  has.email = channelMode('Email') === 'live';
  has.whatsapp = set('WA_PHONE_NUMBER_ID', 'WA_ACCESS_TOKEN', 'WA_APP_SECRET', 'WA_VERIFY_TOKEN');
  has.sms = channelMode('SMS') === 'live';
  has.channel = has.email || has.whatsapp || has.sms;
  has.voice = channelMode('Voice') === 'live';
  has.index = set('INDEX_FEED_URL') || set('MARKET_FEED_URL') || set('MOSL_API_KEY', 'MOSL_USER_ID');
  has.exchange = set('ORDER_RAIL_URL');
  has.kyc = set('KYC_API_URL');
  has.esign = false; // a provider's connector is added once the firm chooses one
  has.aa = set('AA_URL', 'AA_CLIENT_ID', 'AA_CLIENT_SECRET');
  has.otp = set('HOOK_KEY') && !!(await col('otps').findOne({}));
  has.rta_tx = !!(await col('transactions').findOne({}));
  has.rta_sip = !!(await col('sips').findOne({ via: 'Registrar' }));
  has.rta_holdings = !!(await col('folio_balances').findOne({})) || !!(await col('holdings').findOne({}));
  has.rta_brok = !!(await col('revenue_lines').findOne({ kind: 'MF trail', via: 'Registrar' }));
  has.ledger = !!(await col('accounts').findOne({ ledgerOn: { $exists: true } }));
  has.brokerage_2m = new Set((await col('brokerage_lines').find({}, { fields: { period: 1 } })).map((r) => r.period).filter(Boolean)).size >= 2;
  has.android = !!(await col('locations').findOne({ via: 'Android app' }));
  const pt = await getSetting('golive_pentest');
  has.pentest = !!pt?.on && Date.now() - new Date(pt.on).getTime() < 366 * 864e5;
  return has;
}

// Every feature with its state here, and every step with what it unlocks.
export async function readiness() {
  const has = await inPlace();
  const ok = (k, extra) => !!has[k] || k === extra || (k === 'channel' && CHANNELS.includes(extra));
  const list = FEATURES.map((f) => {
    if (f.status === 'Built') return { ...f, live: 'Works now', waitingFor: [] };
    if (f.status === 'Later') return { ...f, live: 'Not built', waitingFor: [] };
    const need = NEEDS[f.id] || ['unknown'];
    const miss = need.filter((k) => !ok(k));
    return { ...f, live: miss.length ? 'Waiting' : 'Works now', waitingFor: miss };
  });
  const waiting = list.filter((f) => f.live === 'Waiting');
  const steps = Object.entries(STEPS).filter(([k]) => k !== 'channel').map(([key, s]) => {
    const serves = (n) => n === key || (n === 'channel' && CHANNELS.includes(key));
    const neededBy = list.filter((f) => (NEEDS[f.id] || []).some(serves)).length;
    const unlocks = has[key] ? 0 : waiting.filter((f) => (NEEDS[f.id] || ['unknown']).every((n) => ok(n, key))).length;
    return { key, ...s, done: !!has[key], neededBy, unlocks };
  });
  const working = list.filter((f) => f.live === 'Works now').length;
  return { has, list, steps, working, total: FEATURES.length, pct: Math.round((working / FEATURES.length) * 100) };
}

// The steps still open, the ones that switch on the most first.
export const nextSteps = (r) => r.steps.filter((s) => !s.done).sort((a, b) => b.unlocks - a.unlocks || b.neededBy - a.neededBy);

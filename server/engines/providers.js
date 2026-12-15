// Named connectors for the outside services. Each one is the provider's documented call and nothing more; the
// base address of each can be pointed elsewhere (tests use local stand-ins). Which provider is used follows from
// which keys are present in .env, or SMS_PROVIDER / VOICE_PROVIDER when more than one is filled in.
import crypto from 'node:crypto';
import { col, getSetting, setSetting } from '../db.js';

const env = (k, d = '') => String(process.env[k] ?? d).trim();
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
const intl = (m) => { const d = String(m || '').replace(/\D/g, ''); return d.length === 10 ? `+91${d}` : d.startsWith('91') && d.length === 12 ? `+${d}` : `+${d}`; };
async function call(url, init, what) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) }); const text = await res.text(); let j = {}; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`${what} returned ${res.status}: ${String(j?.message || j?.error?.message || j?.RestException?.Message || j?.raw || '').slice(0, 160)}`);
  return j;
}

// ---------------------------------------------------------------- SMS
export function smsProvider() {
  const p = env('SMS_PROVIDER').toLowerCase(); if (p) return p;
  if (env('MSG91_AUTHKEY')) return 'msg91'; if (env('TWILIO_ACCOUNT_SID') && env('TWILIO_AUTH_TOKEN') && env('TWILIO_FROM')) return 'twilio';
  if (env('EXOTEL_SID') && env('EXOTEL_API_KEY') && env('EXOTEL_SMS_FROM')) return 'exotel'; if (env('SMS_GATEWAY_URL')) return 'gateway'; return '';
}
// The order of a template's variables: as they first appear in its wording.
export const varsOf = (body) => [...new Set([...String(body || '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
export async function sendSms(mobile, text, { tpl, vars } = {}) {
  const p = smsProvider(); const order = tpl?.smsVars?.length ? tpl.smsVars : varsOf(tpl?.body); const values = order.map((k) => String(vars?.[k] ?? ''));
  if (p === 'msg91') { // India: every SMS must match a template registered on DLT; MSG91 sends it by its template id
    const id = tpl?.dltTemplateId || env('MSG91_TEMPLATE_ID'); if (!id) throw new Error('MSG91 needs the template id of a DLT-registered template on this template (field: DLT template id)');
    const r = { mobiles: intl(mobile).slice(1) }; (values.length ? values : [text]).forEach((v, i) => { r[`VAR${i + 1}`] = v; });
    const j = await call(env('MSG91_URL', 'https://control.msg91.com/api/v5/flow'), { method: 'POST', headers: { authkey: env('MSG91_AUTHKEY'), accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ template_id: id, short_url: '0', recipients: [r], ...(env('MSG91_SENDER') ? { sender: env('MSG91_SENDER') } : {}) }) }, 'MSG91');
    if (String(j.type).toLowerCase() === 'error') throw new Error(`MSG91: ${j.message || 'refused'}`); return String(j.message || j.request_id || '');
  }
  if (p === 'twilio') { const sid = env('TWILIO_ACCOUNT_SID'); const j = await call(`${env('TWILIO_API', 'https://api.twilio.com')}/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST', headers: { authorization: basic(sid, env('TWILIO_AUTH_TOKEN')), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: intl(mobile), From: env('TWILIO_FROM'), Body: text }) }, 'Twilio'); return j.sid || ''; }
  if (p === 'exotel') { const sid = env('EXOTEL_SID'); const form = { From: env('EXOTEL_SMS_FROM'), To: intl(mobile), Body: text }; if (env('EXOTEL_DLT_ENTITY_ID')) form.DltEntityId = env('EXOTEL_DLT_ENTITY_ID'); if (tpl?.dltTemplateId) form.DltTemplateId = tpl.dltTemplateId; const j = await call(`https://${env('EXOTEL_HOST', 'api.exotel.com')}/v1/Accounts/${sid}/Sms/send.json`, { method: 'POST', headers: { authorization: basic(env('EXOTEL_API_KEY'), env('EXOTEL_API_TOKEN')), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }, 'Exotel'); return j?.SMSMessage?.Sid || ''; }
  if (p === 'gateway') { const j = await call(env('SMS_GATEWAY_URL'), { method: 'POST', headers: { 'content-type': 'application/json', ...(env('SMS_GATEWAY_KEY') ? { authorization: `Bearer ${env('SMS_GATEWAY_KEY')}` } : {}) }, body: JSON.stringify({ to: mobile, text, template: tpl?.dltTemplateId || '', vars: values }) }, 'SMS gateway'); return j.id || ''; }
  throw new Error('No SMS provider is set');
}

// ---------------------------------------------------------------- voice
export function voiceProvider() {
  const p = env('VOICE_PROVIDER').toLowerCase(); if (p) return p;
  if (env('EXOTEL_SID') && env('EXOTEL_API_KEY') && env('EXOTEL_CALLER_ID')) return 'exotel'; if (env('TWILIO_ACCOUNT_SID') && env('TWILIO_AUTH_TOKEN') && env('TWILIO_FROM')) return 'twilio'; if (env('VOICE_GATEWAY_URL')) return 'gateway'; return '';
}
// Providers post the call's end state to a per-call address, signed so nobody else can post to it.
export const callSig = (id) => crypto.createHmac('sha256', env('HOOK_KEY') || env('JWT_SECRET') || 'x').update(`call:${id}`).digest('base64url').slice(0, 24);
export const callbackUrl = (id) => `${env('APP_URL')}/api/hooks/call-status/${id}/${callSig(id)}`;
// bridge: rings the employee first, then the client (the client sees the firm's number). Otherwise the client is
// put through to the provider's voice agent (a flow or app the firm sets up with the provider).
export async function placeCall({ callId, to, from, bridge, opening, script, lang, purpose }) {
  const p = voiceProvider();
  if (p === 'exotel') {
    const sid = env('EXOTEL_SID'); const form = bridge ? { From: intl(from), To: intl(to), CallerId: env('EXOTEL_CALLER_ID'), Record: 'true', StatusCallback: callbackUrl(callId), CustomField: callId } : { From: intl(to), CallerId: env('EXOTEL_CALLER_ID'), Url: env('EXOTEL_FLOW_URL'), CallType: 'trans', StatusCallback: callbackUrl(callId), CustomField: callId };
    if (!bridge && !env('EXOTEL_FLOW_URL')) throw new Error('An AI call through Exotel needs EXOTEL_FLOW_URL: the voice-agent flow set up in your Exotel account');
    const j = await call(`https://${env('EXOTEL_HOST', 'api.exotel.com')}/v1/Accounts/${sid}/Calls/connect.json`, { method: 'POST', headers: { authorization: basic(env('EXOTEL_API_KEY'), env('EXOTEL_API_TOKEN')), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }, 'Exotel'); return j?.Call?.Sid || '';
  }
  if (p === 'twilio') {
    const sid = env('TWILIO_ACCOUNT_SID'); const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
    const form = bridge ? { To: intl(from), From: env('TWILIO_FROM'), Twiml: `<Response><Dial callerId="${esc(env('TWILIO_FROM'))}" record="record-from-answer">${esc(intl(to))}</Dial></Response>`, StatusCallback: callbackUrl(callId) } : { To: intl(to), From: env('TWILIO_FROM'), Url: env('TWILIO_VOICE_URL'), StatusCallback: callbackUrl(callId) };
    if (!bridge && !env('TWILIO_VOICE_URL')) throw new Error('An AI call through Twilio needs TWILIO_VOICE_URL: the address of your voice agent');
    const j = await call(`${env('TWILIO_API', 'https://api.twilio.com')}/2010-04-01/Accounts/${sid}/Calls.json`, { method: 'POST', headers: { authorization: basic(sid, env('TWILIO_AUTH_TOKEN')), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }, 'Twilio'); return j.sid || '';
  }
  if (p === 'gateway') { const j = await call(env('VOICE_GATEWAY_URL'), { method: 'POST', headers: { 'content-type': 'application/json', ...(env('VOICE_GATEWAY_KEY') ? { authorization: `Bearer ${env('VOICE_GATEWAY_KEY')}` } : {}) }, body: JSON.stringify(bridge ? { callId, bridge: true, from: intl(from), to: intl(to), record: true, callerId: env('VOICE_CALLER_ID'), callbackUrl: callbackUrl(callId) } : { callId, to: intl(to), language: lang || 'en', opening, purpose, script, callerId: env('VOICE_CALLER_ID'), callbackUrl: callbackUrl(callId) }) }, 'Voice gateway'); return j.id || ''; }
  throw new Error('No voice provider is set');
}
// The end state of a call, from whichever provider posted it.
export function readCallStatus(b = {}) {
  const st = String(b.Status || b.CallStatus || b.status || '').toLowerCase(); const dur = Number(b.ConversationDuration || b.DialCallDuration || b.CallDuration || b.Duration || b.durationSec || 0) || 0;
  const status = /complet|answer/.test(st) && dur > 0 ? 'Done' : /no-answer|no answer|busy|cancel/.test(st) || (/complet/.test(st) && !dur) ? 'No answer' : /fail/.test(st) ? 'Failed' : st ? 'Done' : 'Done';
  return { status, durationSec: dur, recordingUrl: b.RecordingUrl || b.RecordingUrl1 || b.recordingUrl || '', providerRef: b.CallSid || b.Sid || '' };
}

// ---------------------------------------------------------------- WhatsApp
export const waVersion = () => env('WA_GRAPH_VERSION', 'v26.0'); // v21.0 is switched off by Meta on 21 Jan 2027
export const waBase = () => `${env('WA_GRAPH_URL', 'https://graph.facebook.com')}/${waVersion()}`;
const waHeaders = () => ({ authorization: `Bearer ${env('WA_ACCESS_TOKEN')}`, 'content-type': 'application/json' });
export async function sendWhatsApp(mobile, body, tpl, vars) {
  const to = intl(mobile).slice(1); const order = tpl?.waVars?.length ? tpl.waVars : varsOf(tpl?.body);
  const payload = tpl?.waName && tpl.waStatus !== 'REJECTED' ? { messaging_product: 'whatsapp', to, type: 'template', template: { name: tpl.waName, language: { code: tpl.waLang || tpl.lang || 'en' }, components: order.length ? [{ type: 'body', parameters: order.map((k) => ({ type: 'text', text: String(vars?.[k] ?? '') })) }] : [] } } : { messaging_product: 'whatsapp', to, type: 'text', text: { body } };
  const j = await call(`${waBase()}/${env('WA_PHONE_NUMBER_ID')}/messages`, { method: 'POST', headers: waHeaders(), body: JSON.stringify(payload) }, 'WhatsApp'); return j?.messages?.[0]?.id || '';
}
const waName = (t) => `${String(t.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 480)}_${t.lang || 'en'}`;
// Submit an approved wording to Meta as a message template. {name} becomes {{1}}, {amount} {{2}}, in the order they appear.
export async function submitTemplate(t) {
  const waba = env('WA_BUSINESS_ACCOUNT_ID'); if (!waba || !env('WA_ACCESS_TOKEN')) throw new Error('Set WA_BUSINESS_ACCOUNT_ID and WA_ACCESS_TOKEN to submit templates to WhatsApp');
  const order = varsOf(t.body); const text = order.reduce((s, k, i) => s.replaceAll(`{${k}}`, `{{${i + 1}}}`), String(t.body)); const sample = { name: 'Asha', firm: 'DIC Wealth', amount: '5,000', date: '15 Jan', scheme: 'a flexi cap fund', link: 'https://example.com', otp: '482913' };
  const body = { name: waName(t), language: t.lang || 'en', category: t.category === 'marketing' ? 'MARKETING' : 'UTILITY', components: [{ type: 'BODY', text, ...(order.length ? { example: { body_text: [order.map((k) => sample[k] || k)] } } : {}) }] };
  const j = await call(`${waBase()}/${waba}/message_templates`, { method: 'POST', headers: waHeaders(), body: JSON.stringify(body) }, 'WhatsApp');
  await col('templates').update(t._id, { waName: body.name, waVars: order, waLang: body.language, waStatus: j.status || 'PENDING', waId: j.id || '' }); return j;
}
// Bring Meta's verdict on each template back: approved, pending, rejected.
export async function syncTemplates() {
  const waba = env('WA_BUSINESS_ACCOUNT_ID'); if (!waba || !env('WA_ACCESS_TOKEN')) throw new Error('Set WA_BUSINESS_ACCOUNT_ID and WA_ACCESS_TOKEN to read templates from WhatsApp');
  let url = `${waBase()}/${waba}/message_templates?fields=name,status,language,category,rejected_reason&limit=200`; const seen = []; for (let i = 0; url && i < 20; i++) { const j = await call(url, { headers: waHeaders() }, 'WhatsApp'); seen.push(...(j.data || [])); url = j.paging?.next || ''; }
  const mine = await col('templates').find({ channel: 'WhatsApp' }); let n = 0;
  for (const t of mine) { const hit = seen.find((x) => x.name === (t.waName || waName(t)) && (x.language || 'en') === (t.waLang || t.lang || 'en')); if (hit && (hit.status !== t.waStatus || t.waName !== hit.name)) { await col('templates').update(t._id, { waName: hit.name, waStatus: hit.status, waReason: hit.rejected_reason || '', ...(t.waVars?.length ? {} : { waVars: varsOf(t.body) }) }); n++; } }
  return { onMeta: seen.length, updated: n };
}

// ---------------------------------------------------------------- language model: use the newest stable Flash model the key can reach
let picked = { name: '', at: 0 };
export async function geminiModel(force = false) {
  if (env('GEMINI_MODEL')) return env('GEMINI_MODEL'); if (!force && picked.name && Date.now() - picked.at < 6 * 3600e3) return picked.name;
  const fallback = 'gemini-3.5-flash';
  try {
    const j = await call(`${env('GEMINI_URL', 'https://generativelanguage.googleapis.com')}/v1beta/models?pageSize=200&key=${env('GEMINI_API_KEY')}`, {}, 'Gemini');
    const ok = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, '')).filter((n) => /^gemini-\d+(\.\d+)?-flash$/.test(n));
    const ver = (n) => Number(n.match(/^gemini-(\d+(?:\.\d+)?)/)[1]); ok.sort((a, b) => ver(b) - ver(a)); picked = { name: ok[0] || fallback, at: Date.now() };
  } catch { picked = { name: picked.name || fallback, at: Date.now() - 5 * 3600e3 }; }
  await setSetting('ai_model', { name: picked.name, at: new Date().toISOString() }).catch(() => {}); return picked.name;
}
export const forgetModel = () => { picked = { name: '', at: 0 }; };
export { getSetting };

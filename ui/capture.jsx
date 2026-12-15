// Things taken from the device itself: a drawn signature, a voice or video recording, a live photo, on-device
// translation, and the outcome of a call made from the person's own phone.
import { useEffect, useRef, useState } from 'react';
import { api, toast, Btn, Icon } from './kit.jsx';

const b64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });

// ---- signature drawn with a finger, a pen or the mouse
export function SignaturePad({ value, onChange, height = 170 }) {
  const cv = useRef(); const drawing = useRef(false); const last = useRef(null); const [empty, setEmpty] = useState(!value);
  useEffect(() => { const c = cv.current; const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1; c.width = r.width * dpr; c.height = height * dpr; const g = c.getContext('2d'); g.scale(dpr, dpr); g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#13204a'; }, [height]);
  const at = (e) => { const r = cv.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e) => { e.preventDefault(); cv.current.setPointerCapture?.(e.pointerId); drawing.current = true; last.current = at(e); };
  const move = (e) => { if (!drawing.current) return; const g = cv.current.getContext('2d'); const p = at(e); g.beginPath(); g.moveTo(...last.current); g.lineTo(...p); g.stroke(); last.current = p; if (empty) setEmpty(false); };
  const up = () => { if (!drawing.current) return; drawing.current = false; const c = cv.current; const out = document.createElement('canvas'); out.width = c.width; out.height = c.height; const g = out.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, out.width, out.height); g.drawImage(c, 0, 0); onChange?.(out.toDataURL('image/png')); };
  const clear = () => { const c = cv.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setEmpty(true); onChange?.(''); };
  return <div className="sigpad"><canvas ref={cv} style={{ width: '100%', height, touchAction: 'none' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Sign here" />{empty ? <span className="sigph">Sign here</span> : null}<button type="button" className="ib sm sigclr" onClick={clear} aria-label="Clear the signature"><Icon n="x" s={13} /></button></div>;
}

// ---- voice or video, recorded on the device and kept as a file of the record
const pickMime = (video) => (video ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']).find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
export function Recorder({ video = false, label, code, onSaved, max = 30 * 60, clientId, place }) {
  const [st, setSt] = useState('idle'); const [secs, setSecs] = useState(0); const rec = useRef(null); const chunks = useRef([]); const stream = useRef(null); const tick = useRef(null); const view = useRef();
  const ok = typeof window !== 'undefined' && !!window.MediaRecorder && !!navigator.mediaDevices?.getUserMedia;
  const stopAll = () => { clearInterval(tick.current); stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; };
  useEffect(() => () => stopAll(), []);
  const start = async () => {
    try { stream.current = await navigator.mediaDevices.getUserMedia(video ? { video: { facingMode: 'user', width: { ideal: 640 } }, audio: true } : { audio: { echoCancellation: true, noiseSuppression: true } }); } catch { return toast(video ? 'Allow the camera and microphone to record' : 'Allow the microphone to record', true); }
    if (video && view.current) { view.current.srcObject = stream.current; view.current.play().catch(() => {}); }
    const mime = pickMime(video); const r = new MediaRecorder(stream.current, mime ? { mimeType: mime, audioBitsPerSecond: 32000, videoBitsPerSecond: 500000 } : {}); chunks.current = [];
    r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); }; r.onstop = save; rec.current = r; r.start(1000); setSecs(0); setSt('rec');
    tick.current = setInterval(() => setSecs((s) => { if (s + 1 >= max) rec.current?.state === 'recording' && rec.current.stop(); return s + 1; }), 1000);
  };
  const save = async () => {
    stopAll(); setSt('saving'); try { const type = rec.current?.mimeType || (video ? 'video/webm' : 'audio/webm'); const blob = new Blob(chunks.current, { type }); if (blob.size < 800) { setSt('idle'); return toast('Nothing was recorded', true); } const ext = /mp4/.test(type) ? 'mp4' : /ogg/.test(type) ? 'ogg' : 'webm';
      const f = await api('/files', { body: { name: `${video ? 'Video' : 'Recording'} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.${ext}`, mime: type.split(';')[0], data: await b64(blob), clientId: clientId || '', meta: { seconds: secs, code: code || '', place: place || '' } } });
      setSt('done'); onSaved?.({ fileId: f.id || f._id, seconds: secs, mime: type.split(';')[0] }); toast('Recording saved');
    } catch (e) { setSt('idle'); toast(e.message, true); }
  };
  if (!ok) return <div className="alert warn" style={{ fontSize: 12.5 }}><Icon n="info" /><div>This browser cannot record. Use Chrome, Edge or Safari on a phone or a computer.</div></div>;
  const mm = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
  return <div className="recorder">{video ? <video ref={view} muted playsInline className={`recview ${st === 'rec' ? '' : 'off'}`} /> : null}{code && st === 'rec' ? <div className="reccode">Read this number aloud: <b>{code}</b></div> : null}
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{st === 'rec' ? <><span className="recdot" /> <b className="num">{mm}</b><Btn kind="risk" sm onClick={() => rec.current?.stop()}>Stop and save</Btn></> : st === 'saving' ? <span>Saving…</span> : st === 'done' ? <span style={{ color: 'var(--good)' }}>Saved ({mm})</span> : <Btn sm icon={video ? 'camera' : 'mic'} onClick={start}>{label || (video ? 'Record a video' : 'Record')}</Btn>}</div></div>;
}

// ---- a live photo from the front camera (gallery pictures are not accepted)
export function Selfie({ onShot, label = 'Take a selfie' }) {
  const v = useRef(); const s = useRef(null); const [on, setOn] = useState(false); const [shot, setShot] = useState('');
  const open = async () => { try { s.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 } }, audio: false }); v.current.srcObject = s.current; await v.current.play(); setOn(true); } catch { toast('Allow the camera to take the selfie', true); } };
  const close = () => { s.current?.getTracks().forEach((t) => t.stop()); s.current = null; setOn(false); };
  useEffect(() => () => close(), []);
  const take = () => { const c = document.createElement('canvas'); const w = v.current.videoWidth || 480; const h = v.current.videoHeight || 640; const k = Math.min(1, 640 / Math.max(w, h)); c.width = w * k; c.height = h * k; c.getContext('2d').drawImage(v.current, 0, 0, c.width, c.height); const url = c.toDataURL('image/jpeg', 0.82); setShot(url); close(); onShot?.({ name: `Selfie ${new Date().toISOString().slice(0, 16)}.jpg`, mime: 'image/jpeg', data: url.split(',')[1], url }); };
  return <div className="selfie"><video ref={v} muted playsInline style={{ display: on ? 'block' : 'none' }} />{shot && !on ? <img src={shot} alt="Selfie taken" /> : null}<div style={{ display: 'flex', gap: 8, marginTop: 8 }}>{on ? <><Btn kind="pri" sm icon="camera" onClick={take}>Take it</Btn><Btn sm onClick={close}>Cancel</Btn></> : <Btn sm icon="camera" onClick={open}>{shot ? 'Take again' : label}</Btn>}</div></div>;
}

// ---- translation on the device (Chrome's built-in translator); null when the browser has none
export async function translateLocal(text, to, from = 'en') {
  try { if (!('Translator' in self)) return null; const src = from === 'auto' ? (/[ঀ-৿]/.test(text) ? 'bn' : /[ऀ-ॿ]/.test(text) ? 'hi' : 'en') : from; if (src === to) return text; const ok = await self.Translator.availability({ sourceLanguage: src, targetLanguage: to }); if (ok === 'unavailable') return null; const t = await self.Translator.create({ sourceLanguage: src, targetLanguage: to }); return await t.translate(text); } catch { return null; }
}

// ---- a call from the person's own phone: when they come back to the app, ask how it went
const KEY = 'ws_call_pending';
export function startOwnCall(info) { try { sessionStorage.setItem(KEY, JSON.stringify({ ...info, at: Date.now() })); } catch { /* private mode */ } }
export function useCallReturn(onAsk) {
  useEffect(() => { const check = () => { if (document.visibilityState !== 'visible') return; let p = null; try { p = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { p = null; } if (!p) return; const secs = Math.round((Date.now() - p.at) / 1000); if (secs < 4) return; sessionStorage.removeItem(KEY); onAsk({ ...p, seconds: secs }); }; document.addEventListener('visibilitychange', check); window.addEventListener('focus', check); return () => { document.removeEventListener('visibilitychange', check); window.removeEventListener('focus', check); }; }, [onAsk]);
}

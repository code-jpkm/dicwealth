'use client';
// Small interface sounds, made in the browser (no sound files): a soft tick on a click, a two-note chime when something
// is saved, a low tone for a problem, a light pop when a panel opens. Off with the speaker button; the choice is kept in
// this browser. Quiet by design: short, low volume, never on page load.
let ctx = null;
const KEY = 'dw_sound';
export const soundOn = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };
export const setSound = (on) => { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* private mode */ } };
function ac() { if (typeof window === 'undefined') return null; if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ctx = new C(); } if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return ctx; }
function tone(freq, start, dur, vol = 0.05, type = 'sine', slideTo) {
  const a = ac(); if (!a) return; const t = a.currentTime + start; const o = a.createOscillator(); const g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t); if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
}
let lastTick = 0;
export function tick() { if (!soundOn()) return; const n = performance.now(); if (n - lastTick < 40) return; lastTick = n; tone(1900, 0, 0.035, 0.035, 'triangle', 1300); }
export function pop() { if (!soundOn()) return; tone(520, 0, 0.09, 0.04, 'sine', 880); }
export function chime() { if (!soundOn()) return; tone(880, 0, 0.16, 0.05); tone(1320, 0.09, 0.22, 0.045); }
export function bonk() { if (!soundOn()) return; tone(220, 0, 0.18, 0.05, 'sine', 160); }

// The field route, recorded by the phone itself while the person is on duty: it keeps going with the screen off
// (Android shows a notice while it runs) and each point says whether it came from a fake-location app.
// Points go to the server with the day's phone key; if the phone is offline they wait here and go later.
import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import * as Battery from 'expo-battery';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const TRAIL = 'dic-wealth-trail';
const KEY = 'trail-key';
const QUEUE = 'trail-queue';
let sending = false;

async function read(key, fallback) { try { const v = await AsyncStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }

export async function sendPoints(points) {
  const cfg = await read(KEY, null); if (!cfg?.token || !cfg?.server) return 'no-key';
  let queue = (await read(QUEUE, [])).concat(points || []).slice(-1500);
  await AsyncStorage.setItem(QUEUE, JSON.stringify(queue));
  if (sending || !queue.length) return 'queued'; sending = true;
  try {
    let battery = null; try { const b = await Battery.getBatteryLevelAsync(); battery = b >= 0 ? Math.round(b * 100) : null; } catch { battery = null; }
    while (queue.length) {
      const batch = queue.slice(0, 400);
      const r = await fetch(`${cfg.server}/api/trail`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-trail-token': cfg.token }, body: JSON.stringify({ points: batch.map((p) => ({ ...p, battery })) }) });
      if (r.status === 401) { await stopTrail(); return 'signed-out'; } // the day's key has expired: the app asks to sign in again
      if (!r.ok) return 'later';
      const j = await r.json().catch(() => ({}));
      queue = (await read(QUEUE, [])).slice(batch.length); await AsyncStorage.setItem(QUEUE, JSON.stringify(queue)); // points that arrived meanwhile stay
      if (j.stop) { await stopTrail(); return 'off-duty'; } // checked out, a holiday, or the tracking policy not signed
    }
    return 'sent';
  } catch { return 'later'; } finally { sending = false; }
}

TaskManager.defineTask(TRAIL, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  await sendPoints(data.locations.map((l) => ({ lat: l.coords.latitude, lng: l.coords.longitude, acc: Math.round(l.coords.accuracy || 0), at: new Date(l.timestamp || Date.now()).toISOString(), mocked: l.mocked === true })));
});

export async function startTrail(server, token, metres = 40) {
  await AsyncStorage.setItem(KEY, JSON.stringify({ server, token }));
  const fg = await Location.requestForegroundPermissionsAsync(); if (fg.status !== 'granted') return 'no-permission';
  if (await Location.hasStartedLocationUpdatesAsync(TRAIL)) return 'on';
  // a foreground service with a notice: Android lets it record with the screen off without "Allow all the time"
  await Location.startLocationUpdatesAsync(TRAIL, {
    accuracy: Location.Accuracy.High, distanceInterval: metres, timeInterval: 60000, pausesUpdatesAutomatically: false,
    foregroundService: { notificationTitle: 'Recording your field route', notificationBody: 'Shared with your head while you are on duty. Check out in the app to stop.', notificationColor: '#2F5BEA', killServiceOnDestroy: false },
  });
  return 'on';
}

export async function stopTrail() {
  try { if (await Location.hasStartedLocationUpdatesAsync(TRAIL)) await Location.stopLocationUpdatesAsync(TRAIL); } catch { /* not running */ }
  await AsyncStorage.removeItem(KEY);
}

export async function trailState() { try { return (await Location.hasStartedLocationUpdatesAsync(TRAIL)) ? 'on' : 'off'; } catch { return 'off'; } }

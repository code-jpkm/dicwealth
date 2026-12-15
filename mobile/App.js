// The DIC Wealth staff app: the firm's own web app, full screen, plus what only a phone app can do. The page asks
// for the route to be recorded when the person checks in (and to stop at check-out); only pages from the firm's own
// server address can ask. Links to anything else (calls, WhatsApp, maps, other sites) open outside the app.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { startTrail, stopTrail, trailState, sendPoints } from './trail';

const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const DEFAULT = clean(Constants.expoConfig?.extra?.appUrl);
const RELEASE = Constants.expoConfig?.extra?.variant === 'production';
const origin = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.host}`; } catch { return ''; } };

export default function App() {
  const [server, setServer] = useState(null); const [editing, setEditing] = useState(false); const [draft, setDraft] = useState(''); const [failed, setFailed] = useState(''); const [key, setKey] = useState(0);
  const web = useRef(null); const canBack = useRef(false);
  useEffect(() => { AsyncStorage.getItem('server').then((s) => { const v = clean(s || DEFAULT); setServer(v); setDraft(v); if (!v) setEditing(true); }); }, []);
  useEffect(() => { const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (canBack.current && web.current) { web.current.goBack(); return true; } return false; }); return () => sub.remove(); }, []);
  // send any points that waited while the phone was offline, each time the app opens
  useEffect(() => { sendPoints([]).catch(() => {}); }, []);

  const tell = useCallback((m) => { web.current?.injectJavaScript(`window.__dicNative && window.__dicNative(${JSON.stringify(JSON.stringify(m))}); true;`); }, []);
  const onMessage = useCallback(async (e) => {
    if (!server || origin(e.nativeEvent.url) !== origin(server)) return; // only the firm's own pages may drive the app
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    try {
      if (m.type === 'trail.start' && typeof m.token === 'string' && m.token.length < 400) tell({ state: await startTrail(origin(server), m.token, Math.max(20, Math.min(200, Number(m.everyMetres) || 40))) });
      else if (m.type === 'trail.stop') { await stopTrail(); tell({ state: 'off' }); }
      else if (m.type === 'trail.state') tell({ state: await trailState() });
    } catch (err) { tell({ state: 'error', message: String(err?.message || err).slice(0, 200) }); }
  }, [server, tell]);

  const save = async () => {
    const v = clean(draft); if (!/^https?:\/\/[^/\s]+/.test(v)) return; if (RELEASE && !v.startsWith('https://')) return;
    await AsyncStorage.setItem('server', v); setServer(v); setEditing(false); setFailed(''); setKey((k) => k + 1);
  };

  if (server === null) return <View style={s.center}><ActivityIndicator /></View>;
  if (editing || !server) return (
    <View style={s.center}><StatusBar style="auto" />
      <Text style={s.title}>DIC Wealth</Text>
      <Text style={s.note}>The address of your firm's DIC Wealth server{RELEASE ? ' (https)' : ', such as https://wealth.yourfirm.in, or http://192.168.1.5:3000 on the office Wi-Fi'}.</Text>
      <TextInput style={s.input} value={draft} onChangeText={setDraft} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://" />
      <Pressable style={s.btn} onPress={save}><Text style={s.btnText}>Open</Text></Pressable>
      {server ? <Pressable onPress={() => setEditing(false)}><Text style={s.link}>Cancel</Text></Pressable> : null}
    </View>
  );
  if (failed) return (
    <View style={s.center}><StatusBar style="auto" />
      <Text style={s.title}>Could not reach the server</Text>
      <Text style={s.note}>{server}{'\n'}{failed}</Text>
      <Pressable style={s.btn} onPress={() => { setFailed(''); setKey((k) => k + 1); }}><Text style={s.btnText}>Try again</Text></Pressable>
      <Pressable onPress={() => setEditing(true)}><Text style={s.link}>Server address</Text></Pressable>
    </View>
  );
  return (
    <View style={s.full}><StatusBar style="auto" />
      <WebView key={key} ref={web} source={{ uri: server }} onMessage={onMessage}
        javaScriptEnabled domStorageEnabled geolocationEnabled sharedCookiesEnabled allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false}
        allowFileAccess={false} setSupportMultipleWindows={false} applicationNameForUserAgent="DICWealthApp/1.0" pullToRefreshEnabled
        originWhitelist={['https://*', 'http://*']}
        onNavigationStateChange={(n) => { canBack.current = n.canGoBack; }}
        onShouldStartLoadWithRequest={(r) => { if (origin(r.url) === origin(server) || r.url.startsWith('about:') || r.url.startsWith('blob:') || r.url.startsWith('data:')) return true; Linking.openURL(r.url).catch(() => {}); return false; }}
        onError={(e) => setFailed(e.nativeEvent.description || 'The page did not open')}
        startInLoadingState renderLoading={() => <View style={s.center}><ActivityIndicator /></View>} />
    </View>
  );
}

const s = StyleSheet.create({
  full: { flex: 1, paddingTop: Constants.statusBarHeight || 0, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#fff' },
  title: { fontSize: 22, fontWeight: '700', marginBottom: 8, color: '#111' },
  note: { fontSize: 14, color: '#555', textAlign: 'center', marginBottom: 16 },
  input: { alignSelf: 'stretch', borderWidth: 1, borderColor: '#ccc', borderRadius: 10, padding: 12, fontSize: 16, marginBottom: 12, color: '#111' },
  btn: { alignSelf: 'stretch', backgroundColor: '#2F5BEA', borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  link: { color: '#2F5BEA', fontSize: 15, padding: 8 },
});

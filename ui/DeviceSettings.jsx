'use client';
// This device: install the app, notifications on this phone or computer. Used by both apps.
import { useEffect, useState } from 'react';
import { toast, Icon, Btn } from './kit.jsx';
import { canInstall, onInstallable, install, installed, pushState, pushOn, pushOff } from './device.js';

// This device: install the app, notifications on this phone or computer.
export function DeviceSettings({ base = '' }) { const [push, setPush] = useState('...'); const [inst, setInst] = useState(false); useEffect(() => { pushState().then(setPush).catch(() => setPush('unsupported')); setInst(canInstall()); return onInstallable(() => setInst(true)); }, []);
  const toggle = async () => { try { if (push === 'on') { await pushOff(base); setPush('off'); toast('Notifications off on this device'); } else { await pushOn(base); setPush('on'); toast('Notifications on for this device'); } } catch (e) { toast(e.message, true); } };
  return <><h3 style={{ fontSize: 13.5, margin: '18px 0 8px' }}>This device</h3><div className="rows">
    <div className="row"><span className="ini b"><Icon n="bell" s={14} /></span><span className="mid"><span className="t">Notifications on this device</span><span className="u">{push === 'on' ? 'On: alerts, approvals and tasks reach this device even when the app is closed' : push === 'blocked' ? 'Blocked in the browser settings for this site' : push === 'unsupported' ? 'Not available in this browser. On an iPhone, add the app to the home screen first.' : 'Off'}</span></span>{['on', 'off'].includes(push) ? <button type="button" className={`sw ${push === 'on' ? 'on' : ''}`} onClick={toggle} aria-label="Notifications on this device" /> : null}</div>
    <div className="row"><span className="ini b"><Icon n="down" s={14} /></span><span className="mid"><span className="t">The app on the home screen</span><span className="u">{installed() ? 'Installed: it opens like an app, without the browser bar' : inst ? 'Install it to open it like an app' : 'Use the browser menu: Install app, or Add to Home Screen'}</span></span>{!installed() && inst ? <Btn sm onClick={async () => { if (await install()) toast('Installed'); }}>Install</Btn> : null}</div>
  </div></>; }

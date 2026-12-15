// Passkeys in the browser: fingerprint, face or screen lock in place of a password or a one-time code.
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const passkeyOk = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && window.isSecureContext;
const nice = (e) => (e?.name === 'NotAllowedError' ? new Error('Cancelled, or the device did not confirm it is you') : e?.name === 'InvalidStateError' ? new Error('This device already has a passkey for this account') : e);
export async function passkeyCreate(api, base) {
  const o = await api(`${base}/passkey/options`, { body: {} }); let cred;
  try { cred = await navigator.credentials.create({ publicKey: { challenge: dec(o.challenge), rp: { name: o.rpName, id: o.rpId }, user: { id: dec(o.user.id), name: o.user.name, displayName: o.user.displayName }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 60000, attestation: 'none' } }); } catch (e) { throw nice(e); }
  const r = cred.response; const pub = r.getPublicKey?.(); if (!pub) throw new Error('This browser cannot hand over the key. Please update the browser.');
  return api(`${base}/passkey/register`, { body: { id: cred.id, clientDataJSON: b64u(r.clientDataJSON), publicKey: b64u(pub), alg: r.getPublicKeyAlgorithm() } });
}
export async function passkeyLogin(api, base) {
  const o = await api(`${base}/passkey/challenge`, { body: {} }); let cred;
  try { cred = await navigator.credentials.get({ publicKey: { challenge: dec(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: 60000 } }); } catch (e) { throw nice(e); }
  const r = cred.response; return api(`${base}/passkey/login`, { body: { id: cred.id, clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature) } });
}

// npm run check: bundles the app for Android the way the cloud build will, without building the APK, so a mistake
// in the app's code shows here in a minute instead of after a cloud build.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', '.check-bundle');
try { execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['expo', 'export', '--platform', 'android', '--output-dir', out], { stdio: 'inherit', cwd: path.join(__dirname, '..') }); console.log('The app bundles for Android.'); }
finally { fs.rmSync(out, { recursive: true, force: true }); }

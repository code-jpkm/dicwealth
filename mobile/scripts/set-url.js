// npm run url -- https://wealth.yourfirm.in   (or http://192.168.1.5:3000 for a test build on the office Wi-Fi)
// Writes the server address into both build profiles in eas.json. Staff can still change it inside the app.
const fs = require('fs');
const path = require('path');
const url = String(process.argv[2] || '').trim().replace(/\/+$/, '');
if (!/^https?:\/\/[^/\s]+$/.test(url)) { console.log('Give the address, for example: npm run url -- https://wealth.yourfirm.in'); process.exit(1); }
const file = path.join(__dirname, '..', 'eas.json'); const eas = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const [name, p] of Object.entries(eas.build)) { if (name === 'production' && !url.startsWith('https://')) { console.log('A release build opens https addresses only: production keeps its old address.'); continue; } p.env = { ...(p.env || {}), APP_URL: url }; }
fs.writeFileSync(file, `${JSON.stringify(eas, null, 2)}\n`); console.log(`The app will open ${url}`);

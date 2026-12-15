# DIC Wealth staff app for Android

The firm's web app, full screen, inside an Android app that can do two things a browser cannot:

- **Record the field route with the screen off.** When someone checks in, the app starts recording; Android shows a
  notice ("Recording your field route") for as long as it runs. Points are sent every minute or so, and kept on the
  phone while there is no signal. At check-out the app stops; it also stops by itself when the server says the person
  is off duty, it is a holiday, or the tracking policy is not signed.
- **Catch fake-location apps.** Android marks every position that comes from a mock-location app. The server tells
  the head once a day ("fake-location app detected") and marks the trail.

Everything else (check-in selfie, voice notes, the camera for documents) is the same web app, with the phone's camera
and microphone allowed.

## Build the APK (in Expo's cloud, no Android Studio needed)

Needs Node 22.13 or newer for this folder, and a free Expo account (the free plan gives 15 Android builds a month, in a
slower queue).

```bash
cd mobile
npm install
npm run url -- https://wealth.yourfirm.in   # the address of your DIC Wealth server
npm run check                               # bundles the app's code here, to catch a mistake before the cloud build
npm run build:apk                           # asks you to sign in to Expo the first time, then builds; prints a download link
```

The first build asks to create the project on Expo: answer yes. Open the link on the phone, download the APK and
install it (Android asks to allow installing from this source once).

## Trying it against the server on your Mac

Phones allow the camera and location only on https pages, so give the phone an https address for your Mac:

```bash
npx cloudflared tunnel --url http://localhost:3000   # prints an https://….trycloudflare.com address
```

Use that address with `npm run url -- https://….trycloudflare.com` before building, or type it in the app: when the
address does not answer, the app shows **Server address** to change it. A test build (`build:apk`) also opens a plain
http address on the office Wi-Fi (such as http://192.168.1.5:3000), but on http Android blocks the camera and location
inside pages, so the check-in selfie will not work there.

On the phone: sign in, check in. Allow location ("While using the app") and notifications. Lock the phone and walk or
drive a little; the trail appears on Field > Live map. To see the fake-location alert, turn on a mock-location app in
the phone's developer options and move; the head gets the alert.

## Release build

`npm run build:release` makes an APK that opens https addresses only. Raise `versionCode` in `app.config.js` before
each new release. To publish on Google Play instead of handing out the APK, change `buildType` to `app-bundle` in
`eas.json`; Play asks for a privacy policy and a declaration for location in a foreground service.

## Limits

- Not tested on a phone here: the code bundles, the Android project generates with the right permissions, and the
  page-to-app messages and the server side are tested, but no APK was built or run in this workspace.
- Phone notifications from the web app do not work inside this app (Android's in-app browser has no web push). Keep the
  browser install for notifications, or add native notifications later (needs a Firebase project).
- Some Android makers (Xiaomi, Oppo, Vivo, Realme, Samsung on battery saver) stop background apps hard. If the trail
  stops with the screen off, set the app's battery use to "Unrestricted" in the phone's settings.
- Downloads of CSV and PDF files open better in the browser than inside the app.

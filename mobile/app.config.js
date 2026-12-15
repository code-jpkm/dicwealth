// Adds to app.json what depends on the build: the server address (APP_URL, set with `npm run url -- https://…`, kept
// in eas.json) and whether a plain http address on the office Wi-Fi may be opened (test builds only). Staff can also
// change the address in the app. EAS writes its project id into app.json on the first build.
//   camera and microphone (app.json): the check-in selfie, voice notes and the in-person verification video
//   location: recorded by a foreground service with a notice on screen, started at check-in; Android does not need
//   "Allow all the time" for that, so the app does not ask for it
module.exports = ({ config }) => {
  const variant = process.env.APP_VARIANT || 'preview';
  return {
    ...config,
    plugins: [
      ['expo-location', { isAndroidBackgroundLocationEnabled: false, isAndroidForegroundServiceEnabled: true, locationWhenInUsePermission: 'DIC Wealth records your route while you are on duty, and your location at check-in.' }],
      ['expo-build-properties', { android: { usesCleartextTraffic: variant !== 'production' } }],
    ],
    extra: { ...(config.extra || {}), appUrl: process.env.APP_URL || '', variant },
  };
};

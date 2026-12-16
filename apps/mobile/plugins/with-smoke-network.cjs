const { withAndroidManifest, withInfoPlist } = require('expo/config-plugins');

// The isolated CI app talks to the runner's loopback API. Normal builds keep
// platform transport protections and the client requires HTTPS outside development.
module.exports = function withSmokeNetwork(config) {
  const smoke = process.env.EXPO_PUBLIC_NATIVE_SMOKE === '1';
  config = withAndroidManifest(config, result => {
    const application = result.modResults.manifest.application?.[0];
    if (!application) throw new Error('The native smoke application manifest is missing.');
    application.$ = application.$ || {};
    // Set both variants explicitly: Expo may reuse files from a prior smoke prebuild.
    application.$['android:usesCleartextTraffic'] = smoke ? 'true' : 'false';
    return result;
  });
  return withInfoPlist(config, result => {
    result.modResults.NSAppTransportSecurity = {
      ...result.modResults.NSAppTransportSecurity,
      NSAllowsArbitraryLoads: smoke,
      // Keep Expo's development loopback/LAN exception; the release client accepts HTTPS only.
      NSAllowsLocalNetworking: true,
    };
    return result;
  });
};

const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const legacy = ['android.permission.BLUETOOTH', 'android.permission.BLUETOOTH_ADMIN', 'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION'];
const modern = ['android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_CONNECT'];
const managed = new Set([...legacy, ...modern]);

/** Keep permission declarations deterministic across repeated native prebuilds. */
function normalizeAdapterPermissions(value) {
  const manifest = value.manifest;
  AndroidConfig.Manifest.ensureToolsAvailable(value);
  for (const tag of ['uses-permission', 'uses-permission-sdk-23']) {
    if (Array.isArray(manifest[tag])) manifest[tag] = manifest[tag].filter(item => !managed.has(item?.$?.['android:name']));
  }
  if (!manifest['uses-permission-sdk-23']?.length) delete manifest['uses-permission-sdk-23'];
  manifest['uses-permission'] = [
    ...(manifest['uses-permission'] ?? []),
    ...legacy.map(name => ({ $: { 'android:name': name, 'android:maxSdkVersion': '30', 'tools:node': 'replace' } })),
    { $: { 'android:name': modern[0], 'android:usesPermissionFlags': 'neverForLocation', 'tools:targetApi': '31', 'tools:node': 'replace' } },
    { $: { 'android:name': modern[1], 'tools:targetApi': '31', 'tools:node': 'replace' } },
  ];
  const features = (manifest['uses-feature'] ?? []).filter(item => item?.$?.['android:name'] !== 'android.hardware.bluetooth_le');
  // Garage records remain usable on devices without a Bluetooth LE radio.
  manifest['uses-feature'] = [...features, { $: { 'android:name': 'android.hardware.bluetooth_le', 'android:required': 'false', 'tools:node': 'replace' } }];
  return value;
}

const withAdapterPermissions = config => withAndroidManifest(config, config => {
  config.modResults = normalizeAdapterPermissions(config.modResults); return config;
});
module.exports = withAdapterPermissions;
module.exports.normalizeAdapterPermissions = normalizeAdapterPermissions;

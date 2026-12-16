import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const smoke = process.env.EXPO_PUBLIC_NATIVE_SMOKE === '1';
  return {
    ...config,
    name: smoke ? 'DAKZO Auto Test' : 'DAKZO Auto',
    slug: 'dakzo-auto',
    scheme: smoke ? 'dakzo-auto-smoke' : 'dakzo-auto',
    ios: { ...config.ios, bundleIdentifier: smoke ? 'com.dakzo.auto.smoke' : 'com.dakzo.auto' },
    android: { ...config.android, package: smoke ? 'com.dakzo.auto.smoke' : 'com.dakzo.auto', allowBackup: false },
  };
};

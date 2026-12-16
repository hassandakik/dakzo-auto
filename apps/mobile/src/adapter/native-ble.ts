import { PermissionsAndroid, Platform } from 'react-native';
import { BleDriver, type NativeBleApi } from './ble-driver.ts';
import { AdapterError, type BleCentral } from './contracts.ts';

let modulePromise: Promise<NativeBleApi> | null = null;
async function loadNativeBle(): Promise<NativeBleApi> {
  // Loading is deferred: opening garage records never starts Bluetooth or a permission prompt.
  if (!modulePromise) modulePromise = import('react-native-ble-manager').then(module => module.default).catch(() => {
    modulePromise = null; throw new AdapterError('bluetooth_unavailable');
  });
  return modulePromise;
}

export function createNativeBleCentral(): BleCentral {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') throw new AdapterError('bluetooth_unsupported');
  return new BleDriver({
    platform: Platform.OS,
    androidApiLevel: Platform.OS === 'android' ? Number(Platform.Version) : 0,
    load: loadNativeBle,
    requestPermissions: async names => PermissionsAndroid.requestMultiple(names as Parameters<typeof PermissionsAndroid.requestMultiple>[0]),
  });
}

/** Integration evidence only: this calls the real native module without starting the radio. */
export async function verifyNativeBleModule(): Promise<string[]> {
  if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1') throw new AdapterError('access_required');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const started = await Promise.race([
      loadNativeBle().then(module => module.isStarted()),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AdapterError('bluetooth_unavailable')), 10_000); }),
    ]);
    if (typeof started !== 'boolean') throw new AdapterError('bluetooth_unavailable');
    return ['Native Bluetooth module bridge responds without requesting radio access'];
  } finally { clearTimeout(timer); }
}

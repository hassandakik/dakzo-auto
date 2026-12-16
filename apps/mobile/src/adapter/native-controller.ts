import type { MobileController } from '../mobile-controller.ts';
import type { DiagnosticAdapterController } from './contracts.ts';
import { AdapterController } from './controller.ts';
import { bindAdapterAccess } from './access.ts';
import { createNativeBleCentral } from './native-ble.ts';

/** Construction registers listeners only. The first explicit scan/connect requests permission. */
export function createNativeAdapterController(mobile: MobileController): DiagnosticAdapterController {
  const adapter = new AdapterController({ central: createNativeBleCentral() });
  const remove = bindAdapterAccess(mobile, adapter);
  const dispose = adapter.dispose.bind(adapter);
  adapter.dispose = async () => { remove(); await dispose(); };
  return adapter;
}

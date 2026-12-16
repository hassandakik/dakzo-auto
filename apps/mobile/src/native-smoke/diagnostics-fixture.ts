import { isObdRequest } from '@dakzo/core';
import type { AdapterSerialPort, BleCentral } from '../adapter/contracts.ts';
import { AdapterController } from '../adapter/controller.ts';
import { bindAdapterAccess } from '../adapter/access.ts';
import type { MobileController } from '../mobile-controller.ts';

const device = { id: 'native-ci-fictional-cx', name: 'Fixture OBDLink CX', rssi: -40 };
function frames(payload: number[]): string[] {
  const line = (bytes: number[]) => '7E8 ' + [...bytes, ...Array(8 - bytes.length).fill(0)].map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  if (payload.length <= 7) return [line([payload.length, ...payload])];
  const result = [line([0x10 | payload.length >>> 8, payload.length & 255, ...payload.slice(0, 6)])];
  for (let offset = 6, sequence = 1; offset < payload.length; offset += 7, sequence = (sequence + 1) & 15) result.push(line([0x20 | sequence, ...payload.slice(offset, offset + 7)]));
  return result;
}
function response(command: string): string[] {
  const payloads: Record<string, number[]> = {
    '0100': [0x41, 0, 0x88, 0x18, 0, 0], // Status, coolant, RPM and speed.
    '0101': [0x41, 1, 0x81, 0, 0, 0],
    '0105': [0x41, 5, 120],
    '010C': [0x41, 12, 0x0C, 0x80],
    '010D': [0x41, 13, 0],
    '03': [0x43, 1, 0x01, 0x71],
    '07': [0x47, 0],
    '0A': [0x4A, 0],
    '0900': [0x49, 0, 0x40, 0, 0, 0],
    '0902': [0x49, 2, 1, ...[...'DAKZ0AUT0TEST0001'].map(value => value.charCodeAt(0))],
    '020000': [0x42, 0, 0, 0x40, 0x10, 0, 0],
    '020200': [0x42, 2, 0, 0x01, 0x71],
    '020C00': [0x42, 12, 0, 0x0D, 0x48],
  };
  if (payloads[command]) return frames(payloads[command]);
  if (command === 'ATZ' || command === 'ATI') return ['ELM327 v1.4b'];
  if (command === 'STI') return ['STN2310 v5.6.19'];
  if (command === 'STDI') return ['OBDLink CX r1.0.0'];
  if (command === 'STPR') return ['33'];
  if (isObdRequest(command)) return ['NO DATA'];
  return ['OK'];
}

/** Only the explicitly enabled native CI entry can construct this synthetic port. */
export function createNativeDiagnosticFixture(mobile: Pick<MobileController, 'getState' | 'subscribe'>) {
  if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1') throw new Error('Native fixture disabled');
  const stats = { vehicleCommands: 0, connections: 0 };
  const central: BleCentral = {
    prepare: async () => 'on', watchState: () => () => {},
    scan: async onDevice => { onDevice(device); return async () => {}; },
    connect: async () => {
      stats.connections++;
      let receive: ((bytes: Uint8Array) => void) | null = null; let closed = false; let buffer = '';
      const port: AdapterSerialPort = {
        identity: { manufacturer: 'OBD Solutions, LLC', model: 'OBDLink CX', firmware: '5.6.19', software: '1.1.3' },
        write: async bytes => {
          if (closed) throw new Error('Fixture port closed');
          buffer += [...bytes].map(byte => String.fromCharCode(byte)).join('');
          if (!buffer.endsWith('\r')) return;
          const command = buffer.trim(); buffer = '';
          if (isObdRequest(command)) stats.vehicleCommands++;
          const raw = response(command).join('\r') + '\r>';
          for (let offset = 0; offset < raw.length; offset += 17) {
            const chunk = raw.slice(offset, offset + 17);
            await Promise.resolve();
            if (!closed) receive?.(Uint8Array.from([...chunk].map(value => value.charCodeAt(0))));
          }
        },
        subscribe: async onBytes => { receive = onBytes; return async () => { receive = null; }; },
        onDisconnected: () => () => {},
        close: async () => { closed = true; receive = null; },
      };
      return port;
    },
    dispose: async () => {},
  };
  const adapter = new AdapterController({ central });
  const remove = bindAdapterAccess(mobile, adapter);
  const dispose = adapter.dispose.bind(adapter);
  adapter.dispose = async () => { remove(); await dispose(); };
  return { adapter, stats, connect: async () => { await adapter.scan(); await adapter.connect(device.id); } };
}

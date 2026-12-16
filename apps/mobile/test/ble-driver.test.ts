import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { BleDriver, CX_GATT, permissionsForBluetooth, type NativeBleApi, type NativeBlePeripheral, type NativeBleServices } from '../src/adapter/ble-driver.ts';
import { AdapterError, type AdapterCandidate } from '../src/adapter/contracts.ts';

type Listener<T> = (value: T) => void;
function event<T>() {
  const listeners = new Set<Listener<T>>();
  return { listen(listener: Listener<T>) { listeners.add(listener); return { remove() { listeners.delete(listener); } }; }, emit(value: T) { for (const listener of [...listeners]) listener(value); }, get count() { return listeners.size; } };
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const bytes = (text: string) => [...text].map(value => value.charCodeAt(0));
const candidate: AdapterCandidate = { id: 'adapter-1', name: 'OBDLink CX', rssi: -55 };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const isCode = (code: string) => (error: unknown) => error instanceof AdapterError && error.code === code;

function fixture(platform: 'android' | 'ios' = 'android', apiLevel = 36) {
  const state = event<{ state: string }>(); const discover = event<NativeBlePeripheral>(); const stopped = event<{ status?: number }>();
  const disconnected = event<{ peripheral: string; status?: number }>(); const value = event<{ peripheral: string; service: string; characteristic: string; value: number[] }>();
  const calls: { method: string; args: unknown[] }[] = []; const permissions: string[][] = [];
  let connected = false; let radio = 'on'; let grants = true; let loadCount = 0;
  const services: NativeBleServices = { characteristics: [
    { service: 'fff0', characteristic: 'fff1', properties: { Notify: 'Notify' } },
    { service: 'fff0', characteristic: 'fff2', properties: { Write: 'Write' } },
    ...['2a24', '2a29', '2a26', '2a28'].map(characteristic => ({ service: '180a', characteristic, properties: { Read: 'Read' } })),
  ] };
  const identity: Record<string, string> = { '2a24': 'OBDLink CX', '2a29': 'OBD Solutions, LLC', '2a26': '1.3.0', '2a28': '5.10.1' };
  const api: NativeBleApi = {
    async start(options) { calls.push({ method: 'start', args: [options] }); },
    async isStarted() { return false; },
    async checkState() { state.emit({ state: radio }); return radio; },
    onDidUpdateState: state.listen, onDiscoverPeripheral: discover.listen, onStopScan: stopped.listen,
    onDisconnectPeripheral: disconnected.listen, onDidUpdateValueForCharacteristic: value.listen,
    async scan(options) { calls.push({ method: 'scan', args: [options] }); },
    async stopScan() { calls.push({ method: 'stopScan', args: [] }); stopped.emit({ status: 0 }); },
    async connect(id, options) { calls.push({ method: 'connect', args: [id, options] }); connected = true; },
    async disconnect(id, force) { calls.push({ method: 'disconnect', args: [id, force] }); connected = false; disconnected.emit({ peripheral: id, ...(platform === 'android' ? { status: 0 } : {}) }); },
    async retrieveServices(id) { calls.push({ method: 'retrieveServices', args: [id] }); return services; },
    async read(id, service, characteristic) { calls.push({ method: 'read', args: [id, service, characteristic] }); return bytes(identity[characteristic.slice(4, 8)] ?? ''); },
    async startNotification(...args) { calls.push({ method: 'startNotification', args }); },
    async stopNotification(...args) { calls.push({ method: 'stopNotification', args }); },
    async write(...args) { calls.push({ method: 'write', args }); },
  };
  const driver = new BleDriver({ platform, androidApiLevel: apiLevel, async load() { loadCount++; return api; }, async requestPermissions(names) { permissions.push([...names]); return Object.fromEntries(names.map(name => [name, grants ? 'granted' : 'denied'])); } }, { operationTimeoutMs: 50, connectTimeoutMs: 50, cleanupTimeoutMs: 50, permissionTimeoutMs: 50 });
  const signal = new AbortController();
  async function ready() { assert.equal(await driver.prepare(signal.signal), 'on'); const stop = await driver.scan(() => {}, () => {}, signal.signal); discover.emit({ ...candidate, rssi: candidate.rssi ?? undefined, advertising: { serviceUUIDs: ['fff0'] } }); await stop(); }
  return { driver, api, state, discover, stopped, disconnected, value, services, identity, calls, permissions, signal, ready, get connected() { return connected; }, get loadCount() { return loadCount; }, deny() { grants = false; }, radio(next: string) { radio = next; state.emit({ state: next }); }, remoteDisconnect(status: number) { connected = false; disconnected.emit({ peripheral: candidate.id, status }); } };
}

test('Bluetooth permissions match Android API boundaries and never request location on modern Android', () => {
  assert.deepEqual(permissionsForBluetooth('ios', 0), []);
  assert.deepEqual(permissionsForBluetooth('android', 30), ['android.permission.ACCESS_FINE_LOCATION']);
  assert.deepEqual(permissionsForBluetooth('android', 31), ['android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_CONNECT']);
});

test('constructing and watching a driver does not load Bluetooth or request permission', async () => {
  const f = fixture(); const states: string[] = []; const remove = f.driver.watchState(state => states.push(state));
  assert.equal(f.loadCount, 0); assert.deepEqual(f.permissions, []); assert.deepEqual(f.calls, []);
  remove(); await f.driver.dispose(); assert.equal(f.loadCount, 0);
});

test('permission denial never initializes or scans the radio', async () => {
  const f = fixture(); f.deny();
  assert.equal(await f.driver.prepare(f.signal.signal), 'unauthorized');
  assert.equal(f.calls.some(call => call.method === 'start'), false);
  await assert.rejects(f.driver.scan(() => {}, () => {}, f.signal.signal), isCode('permission_denied'));
  await f.driver.dispose();
});

test('connect discovers the exact UART and bounded DIS identity before allowing a write', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
  assert.deepEqual(port.identity, { manufacturer: 'OBD Solutions, LLC', model: 'OBDLink CX', firmware: '1.3.0', software: '5.10.1' });
  assert.equal(f.calls.some(call => call.method === 'write'), false);
  assert.deepEqual(f.calls.find(call => call.method === 'connect')?.args, ['adapter-1', { autoconnect: false }]);
  await port.close(); assert.equal(f.connected, false); await f.driver.dispose();
});

test('notifications route only the connected peripheral and UART characteristic', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
  const received: number[][] = []; const errors: unknown[] = [];
  const unsubscribe = await port.subscribe(data => received.push([...data]), error => errors.push(error));
  f.value.emit({ peripheral: 'unrelated', service: 'fff0', characteristic: 'fff1', value: [1] });
  f.value.emit({ peripheral: candidate.id, service: '180a', characteristic: '2a24', value: [2] });
  f.value.emit({ peripheral: candidate.id, service: CX_GATT.uartService.toUpperCase(), characteristic: 'FFF1', value: bytes('OK\r>') });
  assert.deepEqual(received, [bytes('OK\r>')]); assert.deepEqual(errors, []);
  await unsubscribe(); f.value.emit({ peripheral: candidate.id, service: 'fff0', characteristic: 'fff1', value: [3] });
  assert.equal(received.length, 1); await port.close(); await f.driver.dispose();
});

test('each acknowledged write is limited to one nonempty conservative chunk', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
  await port.subscribe(() => {}, () => {});
  await port.write(new Uint8Array(bytes('ATI\r')));
  assert.deepEqual(f.calls.find(call => call.method === 'write')?.args, [candidate.id, CX_GATT.uartService, CX_GATT.uartWrite, bytes('ATI\r'), 20]);
  await assert.rejects(port.write(new Uint8Array(21)), isCode('command_failed'));
  assert.equal(f.calls.filter(call => call.method === 'write').length, 1);
  await port.close(); await f.driver.dispose();
});

test('missing UART write-with-response support closes before any command is sent', async () => {
  const f = fixture(); await f.ready(); f.services.characteristics![1]!.properties = { WriteWithoutResponse: 'WriteWithoutResponse' };
  await assert.rejects(f.driver.connect(candidate, f.signal.signal), isCode('service_missing'));
  assert.equal(f.connected, false); assert.equal(f.calls.some(call => call.method === 'write'), false); await f.driver.dispose();
});

test('an aborted permission request cannot start Bluetooth when the dialog eventually resolves', async () => {
  const pending = deferred<Record<string, string>>(); let starts = 0;
  const f = fixture(); const driver = new BleDriver({ platform: 'android', androidApiLevel: 36, load: async () => f.api, requestPermissions: () => pending.promise }, { operationTimeoutMs: 50, permissionTimeoutMs: 100 });
  f.api.start = async () => { starts++; };
  const signal = new AbortController(); const preparing = driver.prepare(signal.signal); signal.abort();
  await assert.rejects(preparing, isCode('cancelled'));
  pending.resolve({ 'android.permission.BLUETOOTH_SCAN': 'granted', 'android.permission.BLUETOOTH_CONNECT': 'granted' }); await tick();
  assert.equal(starts, 0); await driver.dispose(); await f.driver.dispose();
});

test('a local protocol close invalidates ready listeners immediately and a later native event cannot notify twice', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal); let disconnects = 0;
  port.onDisconnected(() => { disconnects++; });
  const closing = port.close(); assert.equal(disconnects, 1);
  await closing; f.disconnected.emit({ peripheral: candidate.id });
  assert.equal(disconnects, 1); await f.driver.dispose();
});

test('native permission configuration is idempotent, removes duplicate forms and retains unrelated capabilities', () => {
  const require = createRequire(import.meta.url);
  const { normalizeAdapterPermissions } = require('../plugins/with-adapter-permissions.cjs') as { normalizeAdapterPermissions(value: Record<string, unknown>): Record<string, any> };
  const input = { manifest: { $: {}, 'uses-permission': [
    { $: { 'android:name': 'android.permission.INTERNET' } },
    { $: { 'android:name': 'android.permission.BLUETOOTH_SCAN' } },
    { $: { 'android:name': 'android.permission.ACCESS_FINE_LOCATION' } },
  ], 'uses-permission-sdk-23': [{ $: { 'android:name': 'android.permission.ACCESS_FINE_LOCATION' } }], 'uses-feature': [{ $: { 'android:name': 'android.hardware.camera', 'android:required': 'false' } }] } };
  const result = normalizeAdapterPermissions(input); const snapshot = structuredClone(result);
  assert.deepEqual(normalizeAdapterPermissions(result), snapshot);
  const permissions = result.manifest['uses-permission'].map((permission: any) => permission.$);
  assert.equal(new Set(permissions.map((permission: any) => permission['android:name'])).size, 7);
  assert.equal(result.manifest['uses-permission-sdk-23'], undefined);
  for (const name of ['BLUETOOTH', 'BLUETOOTH_ADMIN', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION']) assert.equal(permissions.find((permission: any) => permission['android:name'] === 'android.permission.' + name)['android:maxSdkVersion'], '30');
  assert.equal(permissions.find((permission: any) => permission['android:name'] === 'android.permission.BLUETOOTH_SCAN')['android:usesPermissionFlags'], 'neverForLocation');
  assert.equal(permissions.some((permission: any) => /ADVERTISE|BACKGROUND_LOCATION/.test(permission['android:name'])), false);
  assert.equal(result.manifest['uses-feature'].find((feature: any) => feature.$['android:name'] === 'android.hardware.bluetooth_le').$['android:required'], 'false');
  assert.equal(result.manifest['uses-feature'].some((feature: any) => feature.$['android:name'] === 'android.hardware.camera'), true);
});

test('iOS preparation starts the native manager before checking state and never calls Android permission APIs', async () => {
  const f = fixture('ios');
  f.api.checkState = async () => { assert.equal(f.calls[0]?.method, 'start'); return 'on'; };
  assert.equal(await f.driver.prepare(f.signal.signal), 'on'); assert.deepEqual(f.permissions, []);
  assert.deepEqual(f.calls[0]?.args, [{ showAlert: false, discoverIncludedServices: false, logLevel: 'none' }]);
  await f.driver.dispose();
});

test('native no-radio support and missing native module remain different failure states', async () => {
  const f = fixture(); f.api.start = async () => { throw 'No bluetooth support'; };
  assert.equal(await f.driver.prepare(f.signal.signal), 'unsupported');
  await assert.rejects(f.driver.scan(() => {}, () => {}, f.signal.signal), isCode('bluetooth_unsupported'));
  const missing = new BleDriver({ platform: 'ios', androidApiLevel: 0, load: async () => { throw new Error('BleManagerModule not found'); }, requestPermissions: async () => ({}) });
  await assert.rejects(missing.prepare(f.signal.signal), isCode('bluetooth_unavailable'));
  await missing.dispose(); await f.driver.dispose();
});

test('stopping a scan removes its listeners and stale advertisements cannot become selectable', async () => {
  const f = fixture(); await f.driver.prepare(f.signal.signal); const discovered: AdapterCandidate[] = [];
  const stop = await f.driver.scan(device => discovered.push(device), () => {}, f.signal.signal);
  f.discover.emit({ ...candidate, rssi: candidate.rssi ?? undefined, advertising: { serviceUUIDs: ['FFF0'] } });
  f.discover.emit({ id: 'wrong-service', name: 'OBDLink CX', advertising: { serviceUUIDs: ['180d'] } });
  await stop(); f.discover.emit({ id: 'late-device', name: 'OBDLink CX' });
  assert.equal(discovered.length, 1); assert.equal(f.discover.count, 0); assert.equal(f.stopped.count, 0);
  await assert.rejects(f.driver.connect({ id: 'late-device', name: null, rssi: null }, f.signal.signal), isCode('connect_failed'));
  await f.driver.dispose();
});

test('cancelling during discovery closes the peripheral and prevents subsequent identity reads', async () => {
  const f = fixture(); await f.ready(); const pending = deferred<NativeBleServices>();
  f.api.retrieveServices = () => pending.promise;
  const connecting = f.driver.connect(candidate, f.signal.signal); await tick(); f.signal.abort(); pending.resolve(f.services);
  await assert.rejects(connecting, isCode('cancelled'));
  assert.equal(f.connected, false); assert.equal(f.calls.some(call => call.method === 'read'), false);
  assert.equal(f.disconnected.count, 0); await f.driver.dispose();
});

test('a cancelled pending native connection is disconnected again if it completes late', async () => {
  const f = fixture(); await f.ready(); const pending = deferred<void>();
  f.api.connect = async (...args) => { f.calls.push({ method: 'connect', args }); await pending.promise; };
  const connecting = f.driver.connect(candidate, f.signal.signal); await tick(); f.signal.abort();
  await tick(); pending.resolve(); await assert.rejects(connecting, isCode('cancelled'));
  assert.ok(f.calls.filter(call => call.method === 'disconnect').length >= 2);
  assert.equal(f.calls.some(call => call.method === 'retrieveServices'), false);
  await f.driver.dispose();
});

test('connection deadline cancels the actual peripheral rather than leaving a Promise.race orphan', async () => {
  const f = fixture(); await f.ready(); const pending = deferred<void>();
  f.api.connect = () => pending.promise;
  f.api.disconnect = async id => { f.calls.push({ method: 'disconnect', args: [id] }); pending.reject(new Error('Cancelled native connection')); f.disconnected.emit({ peripheral: id }); };
  await assert.rejects(f.driver.connect(candidate, f.signal.signal), isCode('connect_timeout'));
  assert.equal(f.calls.filter(call => call.method === 'disconnect').length, 1); assert.equal(f.calls.some(call => call.method === 'read'), false);
  await f.driver.dispose();
});

test('unresolved native cleanup prevents a later scan or reconnect from overlapping stale work', async () => {
  const f = fixture(); await f.ready(); const pending = deferred<void>();
  f.api.connect = () => pending.promise;
  const connecting = f.driver.connect(candidate, f.signal.signal); await tick(); f.signal.abort();
  await assert.rejects(connecting, isCode('cleanup_failed'));
  const next = new AbortController(); await assert.rejects(f.driver.prepare(next.signal), isCode('cleanup_failed'));
  pending.resolve(); await tick(); await f.driver.dispose();
});

test('missing optional DIS versions are allowed but control data and oversized identities close the connection', async () => {
  const f = fixture(); await f.ready(); f.services.characteristics = f.services.characteristics!.filter(characteristic => !['2a26', '2a28'].includes(characteristic.characteristic));
  const port = await f.driver.connect(candidate, f.signal.signal); assert.equal(port.identity.firmware, null); assert.equal(port.identity.software, null); await port.close();
  f.identity['2a24'] = 'OBDLink\nCX'; await assert.rejects(f.driver.connect(candidate, f.signal.signal), isCode('identity_invalid'));
  f.identity['2a24'] = 'X'.repeat(129); await assert.rejects(f.driver.connect(candidate, f.signal.signal), isCode('identity_invalid'));
  assert.equal(f.calls.some(call => call.method === 'write'), false); await f.driver.dispose();
});

test('invalid notification byte values close the link instead of silently truncating values', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
  const received: unknown[] = []; const errors: unknown[] = []; let disconnected = 0;
  port.onDisconnected(() => { disconnected++; }); await port.subscribe(value => received.push(value), error => errors.push(error));
  f.value.emit({ peripheral: candidate.id, service: 'fff0', characteristic: 'fff1', value: [256] });
  assert.equal(received.length, 0); assert.equal(errors.length, 1); assert.ok(isCode('invalid_response')(errors[0])); assert.equal(disconnected, 1);
  await port.close(); assert.equal(f.connected, false); await f.driver.dispose();
});

test('a pending acknowledged write cannot be overlapped and its rejection closes the session', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal); await port.subscribe(() => {}, () => {});
  const pending = deferred<void>(); f.api.write = async (...args) => { f.calls.push({ method: 'write', args }); await pending.promise; };
  const writing = port.write(new Uint8Array(bytes('ATI\r'))); await tick();
  await assert.rejects(port.write(new Uint8Array(bytes('STI\r'))), isCode('command_failed'));
  assert.equal(f.calls.filter(call => call.method === 'write').length, 1);
  pending.reject(new Error('Connection failed')); await assert.rejects(writing, isCode('command_failed'));
  assert.equal(f.connected, false); await f.driver.dispose();
});

test('Bluetooth loss closes the current native link and prevents further writes', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal); await port.subscribe(() => {}, () => {});
  f.radio('off'); await port.close();
  await assert.rejects(port.write(new Uint8Array(bytes('ATI\r'))), isCode('connection_lost'));
  assert.equal(f.connected, false); assert.equal(f.value.count, 0); await f.driver.dispose();
});

test('Android local disconnect status257 quarantines the driver even when the native disconnect promise resolves', async () => {
  const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
  // BLE Manager14.1.0 catches a native gatt.disconnect()/gatt.close() exception,
  // emits GATT_FAILURE, and still invokes its successful disconnect callback.
  f.api.disconnect = async id => { f.calls.push({ method: 'disconnect', args: [id] }); f.disconnected.emit({ peripheral: id, status: 257 }); };
  await assert.rejects(port.close(), isCode('cleanup_failed'));
  const next = new AbortController();
  await assert.rejects(f.driver.prepare(next.signal), isCode('cleanup_failed'));
  await assert.rejects(f.driver.scan(() => {}, () => {}, next.signal), isCode('cleanup_failed'));
  await assert.rejects(f.driver.connect(candidate, next.signal), isCode('cleanup_failed'));
  assert.equal(f.calls.filter(call => call.method === 'connect').length, 1);
  await f.driver.dispose();
});

test('Android remote disconnect status permits explicit recovery after the native GATT resource was closed', async () => {
  for (const status of [19, 257]) {
    const f = fixture(); await f.ready(); const port = await f.driver.connect(candidate, f.signal.signal);
    // The SDK remote state-change path closes/clears GATT before emitting status.
    f.remoteDisconnect(status); await port.close();
    assert.equal(f.calls.filter(call => call.method === 'disconnect').length, 0);
    assert.equal(f.calls.filter(call => call.method === 'connect').length, 1);
    assert.equal(await f.driver.prepare(f.signal.signal), 'on');
    const replacement = await f.driver.connect(candidate, f.signal.signal);
    assert.equal(f.calls.filter(call => call.method === 'connect').length, 2);
    await replacement.close(); await f.driver.dispose();
  }
});

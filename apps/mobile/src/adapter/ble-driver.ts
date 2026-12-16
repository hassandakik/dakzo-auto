import { AdapterError, type AdapterCandidate, type AdapterIssue, type AdapterSerialPort, type BleCentral, type BluetoothState, type ReportedAdapterIdentity } from './contracts.ts';

const bluetoothBase = '-0000-1000-8000-00805f9b34fb';
export const CX_GATT = {
  uartService: '0000fff0' + bluetoothBase,
  uartNotify: '0000fff1' + bluetoothBase,
  uartWrite: '0000fff2' + bluetoothBase,
  deviceInformation: '0000180a' + bluetoothBase,
  manufacturer: '00002a29' + bluetoothBase,
  model: '00002a24' + bluetoothBase,
  firmware: '00002a26' + bluetoothBase,
  software: '00002a28' + bluetoothBase,
} as const;

type Subscription = { remove(): void };
export type NativeBlePeripheral = { id: string; name?: string | null; rssi?: number; advertising?: { localName?: string | null; serviceUUIDs?: string[]; isConnectable?: boolean } };
export type NativeBleServices = { characteristics?: { service: string; characteristic: string; properties: Record<string, unknown> }[] };
export interface NativeBleApi {
  start(options: { showAlert: boolean; discoverIncludedServices: boolean; logLevel: 'none' }): Promise<void>;
  isStarted(): Promise<boolean>;
  checkState(): Promise<string>;
  onDidUpdateState(listener: (value: { state: string }) => void): Subscription;
  onDiscoverPeripheral(listener: (value: NativeBlePeripheral) => void): Subscription;
  onStopScan(listener: (value: { status?: number }) => void): Subscription;
  onDisconnectPeripheral(listener: (value: { peripheral: string; status?: number }) => void): Subscription;
  onDidUpdateValueForCharacteristic(listener: (value: { peripheral: string; service: string; characteristic: string; value: number[] }) => void): Subscription;
  scan(options: { serviceUUIDs: string[]; seconds: number; allowDuplicates: boolean }): Promise<void>;
  stopScan(): Promise<void>;
  connect(id: string, options: { autoconnect: false }): Promise<void>;
  disconnect(id: string, force: boolean): Promise<void>;
  retrieveServices(id: string): Promise<NativeBleServices>;
  read(id: string, service: string, characteristic: string): Promise<number[]>;
  startNotification(id: string, service: string, characteristic: string): Promise<void>;
  stopNotification(id: string, service: string, characteristic: string): Promise<void>;
  write(id: string, service: string, characteristic: string, bytes: number[], maxByteSize: number): Promise<void>;
}
export type BleDriverRuntime = {
  platform: 'android' | 'ios'; androidApiLevel: number;
  load(): Promise<NativeBleApi>;
  requestPermissions(names: readonly string[]): Promise<Record<string, string>>;
};
export type BleDriverOptions = { operationTimeoutMs?: number; connectTimeoutMs?: number; cleanupTimeoutMs?: number; permissionTimeoutMs?: number };
type Limits = Required<BleDriverOptions>;
const defaults: Limits = { operationTimeoutMs: 10_000, connectTimeoutMs: 20_000, cleanupTimeoutMs: 5_000, permissionTimeoutMs: 60_000 };

export function permissionsForBluetooth(platform: 'android' | 'ios', apiLevel: number): string[] {
  if (platform === 'ios') return [];
  return apiLevel >= 31
    ? ['android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_CONNECT']
    : ['android.permission.ACCESS_FINE_LOCATION'];
}
function uuid(value: string): string | null {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (/^[0-9a-f]{4}$/.test(text)) return '0000' + text + bluetoothBase;
  if (/^[0-9a-f]{8}$/.test(text)) return text + bluetoothBase;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(text) ? text : null;
}
function bluetoothState(value: string): BluetoothState {
  if (['on', 'off', 'unknown', 'resetting', 'unsupported', 'unauthorized'].includes(value)) return value as BluetoothState;
  return value === 'turning_on' || value === 'turning_off' ? 'resetting' : 'unknown';
}
function validId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 128 && /^[\x21-\x7e]+$/.test(value); }
function failure(error: unknown, code: AdapterIssue): AdapterError { return error instanceof AdapterError ? error : new AdapterError(code); }
function notAborted(signal?: AbortSignal) { if (signal?.aborted) throw new AdapterError('cancelled'); }
function deadline<T>(work: Promise<T>, milliseconds: number, code: AdapterIssue, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (callback: () => void) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); callback(); };
    const abort = () => finish(() => reject(new AdapterError('cancelled')));
    const timer = setTimeout(() => finish(() => reject(new AdapterError(code))), milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
    work.then(value => finish(() => resolve(value)), error => finish(() => reject(failure(error, code))));
    if (signal?.aborted) abort();
  });
}
function identityText(bytes: number[]): string {
  if (!Array.isArray(bytes) || bytes.length === 0 || bytes.length > 128 || bytes.some(value => !Number.isInteger(value) || value < 0 || value > 127)) throw new AdapterError('identity_invalid');
  const text = String.fromCharCode(...bytes).replace(/\0+$/, '').trim();
  if (!text || !/^[\x20-\x7e]+$/.test(text)) throw new AdapterError('identity_invalid');
  return text;
}

/** Library-independent native boundary. A timed-out operation closes its native resource. */
export class BleDriver implements BleCentral {
  private readonly runtime: BleDriverRuntime;
  private readonly limits: Limits;
  private readonly stateListeners = new Set<(state: BluetoothState) => void>();
  private readonly seen = new Map<string, AdapterCandidate>();
  private api: NativeBleApi | null = null;
  private stateSubscription: Subscription | null = null;
  private radio: BluetoothState = 'unknown';
  private started = false;
  private disposed = false;
  private cleanupFailed = false;
  private activeScan: { stop(): Promise<void> } | null = null;
  private activePort: NativeSerialPort | null = null;

  constructor(runtime: BleDriverRuntime, options: BleDriverOptions = {}) { this.runtime = runtime; this.limits = { ...defaults, ...options }; }
  private assertAvailable(signal?: AbortSignal) {
    notAborted(signal);
    if (this.disposed) throw new AdapterError('cancelled');
    if (this.cleanupFailed) throw new AdapterError('cleanup_failed');
  }
  private assertRadio(signal?: AbortSignal) {
    this.assertAvailable(signal);
    if (this.radio === 'unauthorized') throw new AdapterError('permission_denied');
    if (this.radio === 'unsupported') throw new AdapterError('bluetooth_unsupported');
    if (this.radio !== 'on' || !this.api || !this.started) throw new AdapterError('bluetooth_off');
  }
  private updateRadio(state: BluetoothState) {
    this.radio = state;
    for (const listener of [...this.stateListeners]) listener(state);
    if (state !== 'on') {
      void this.activeScan?.stop().catch(() => {});
      void this.activePort?.close().catch(() => {});
    }
  }
  watchState(listener: (state: BluetoothState) => void): () => void {
    if (this.disposed) return () => {};
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }
  async prepare(signal: AbortSignal): Promise<BluetoothState> {
    this.assertAvailable(signal);
    const names = permissionsForBluetooth(this.runtime.platform, this.runtime.androidApiLevel);
    if (names.length) {
      const grants = await deadline(this.runtime.requestPermissions(names), this.limits.permissionTimeoutMs, 'permission_denied', signal);
      this.assertAvailable(signal);
      if (names.some(name => grants[name] !== 'granted')) { this.updateRadio('unauthorized'); return this.radio; }
    }
    if (!this.api) this.api = await deadline(this.runtime.load(), this.limits.operationTimeoutMs, 'bluetooth_unavailable', signal);
    this.assertAvailable(signal);
    if (!this.stateSubscription) this.stateSubscription = this.api.onDidUpdateState(value => { if (!this.disposed) this.updateRadio(bluetoothState(value.state)); });
    if (!this.started) {
      try {
        await deadline(this.api.start({ showAlert: false, discoverIncludedServices: false, logLevel: 'none' }).catch(error => {
          if (this.runtime.platform === 'android' && error === 'No bluetooth support') return 'unsupported' as const;
          throw error;
        }), this.limits.operationTimeoutMs, 'bluetooth_unavailable', signal).then(result => {
          if (result === 'unsupported') this.updateRadio('unsupported'); else this.started = true;
        });
      } catch (error) { throw failure(error, 'bluetooth_unavailable'); }
      this.assertAvailable(signal);
      if (!this.started) return this.radio;
    }
    const value = await deadline(this.api.checkState(), this.limits.operationTimeoutMs, 'bluetooth_unavailable', signal);
    this.assertAvailable(signal); this.updateRadio(bluetoothState(value)); return this.radio;
  }
  async scan(onDevice: (device: AdapterCandidate) => void, onError: (error: unknown) => void, signal: AbortSignal): Promise<() => Promise<void>> {
    this.assertRadio(signal);
    if (this.activePort) throw new AdapterError('connect_failed');
    if (this.activeScan) await this.activeScan.stop();
    this.assertRadio(signal); this.seen.clear();
    const api = this.api!;
    let closed = false; let stopPromise: Promise<void> | null = null; let nativeStart: Promise<void> = Promise.resolve();
    const subscriptions: Subscription[] = [];
    const resource = { stop: (): Promise<void> => {
      if (stopPromise) return stopPromise;
      closed = true; signal.removeEventListener('abort', abort); subscriptions.forEach(subscription => subscription.remove());
      stopPromise = Promise.resolve().then(async () => {
        try {
          await deadline(api.stopScan(), this.limits.cleanupTimeoutMs, 'cleanup_failed');
          await deadline(nativeStart.then(() => {}, () => {}), this.limits.cleanupTimeoutMs, 'cleanup_failed');
        } catch (error) { this.cleanupFailed = true; throw failure(error, 'cleanup_failed'); }
        finally { if (this.activeScan === resource) this.activeScan = null; }
      });
      return stopPromise;
    } };
    const abort = () => { void resource.stop().catch(() => {}); };
    this.activeScan = resource;
    subscriptions.push(api.onDiscoverPeripheral(value => {
      if (closed || signal.aborted || this.disposed || this.radio !== 'on' || !value || !validId(value.id) || value.advertising?.isConnectable === false) return;
      const services = value.advertising?.serviceUUIDs;
      if (Array.isArray(services) && services.length && !services.some(service => uuid(service) === CX_GATT.uartService)) return;
      if (!this.seen.has(value.id) && this.seen.size >= 64) return;
      const rawName = value.name ?? value.advertising?.localName;
      const name = typeof rawName === 'string' ? rawName.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) || null : null;
      const device = { id: value.id, name, rssi: Number.isFinite(value.rssi) ? value.rssi! : null };
      this.seen.set(device.id, device); onDevice(device);
    }));
    subscriptions.push(api.onStopScan(event => {
      if (closed) return;
      if (event.status !== undefined && event.status !== 0 && event.status !== 10) onError(new AdapterError('scan_failed'));
      void resource.stop().catch(error => onError(error));
    }));
    signal.addEventListener('abort', abort, { once: true });
    try {
      this.assertRadio(signal);
      nativeStart = Promise.resolve().then(() => { if (closed) throw new AdapterError('cancelled'); return api.scan({ serviceUUIDs: [CX_GATT.uartService], seconds: 20, allowDuplicates: false }); }).then(async () => { if (closed) await api.stopScan(); });
      await deadline(nativeStart, this.limits.operationTimeoutMs, 'scan_failed', signal);
      this.assertRadio(signal);
      if (closed) throw new AdapterError('cancelled');
      return resource.stop;
    } catch (error) { await resource.stop(); throw failure(error, 'scan_failed'); }
  }
  async connect(candidate: AdapterCandidate, signal: AbortSignal): Promise<AdapterSerialPort> {
    this.assertRadio(signal);
    if (!validId(candidate.id) || !this.seen.has(candidate.id) || this.activePort) throw new AdapterError('connect_failed');
    if (this.activeScan) await this.activeScan.stop();
    this.assertRadio(signal);
    const port = new NativeSerialPort(this.api!, candidate.id, this.runtime.platform, this.limits, () => { this.cleanupFailed = true; }, () => { if (this.activePort === port) this.activePort = null; });
    this.activePort = port;
    try { await port.open(signal); this.assertRadio(signal); return port; }
    catch (error) { await port.close(); throw failure(error, 'connect_failed'); }
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true; this.stateSubscription?.remove(); this.stateSubscription = null; this.stateListeners.clear(); this.seen.clear();
    const results = await Promise.allSettled([this.activeScan?.stop(), this.activePort?.close()]);
    if (results.some(result => result.status === 'rejected')) throw new AdapterError('cleanup_failed');
  }
}

class NativeSerialPort implements AdapterSerialPort {
  identity: ReportedAdapterIdentity = { manufacturer: null, model: null, firmware: null, software: null };
  private readonly api: NativeBleApi; private readonly id: string; private readonly platform: 'android' | 'ios'; private readonly limits: Limits;
  private readonly cleanupFailed: () => void; private readonly onClosed: () => void;
  private readonly lifetime = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly disconnected: Promise<void>; private resolveDisconnected!: () => void;
  private disconnectSubscription: Subscription | null = null;
  private notificationSubscription: Subscription | null = null;
  private removeExternalAbort: (() => void) | null = null;
  private closed = false; private nativeAttempted = false; private nativeConnected = false; private nativeDisconnected = false;
  private localDisconnectRequested = false; private localDisconnectFailed = false;
  private disconnectedNotified = false;
  private notifications = false; private subscribing = false; private writing = false;
  private closePromise: Promise<void> | null = null;

  constructor(api: NativeBleApi, id: string, platform: 'android' | 'ios', limits: Limits, cleanupFailed: () => void, onClosed: () => void) {
    this.api = api; this.id = id; this.platform = platform; this.limits = limits; this.cleanupFailed = cleanupFailed; this.onClosed = onClosed;
    this.disconnected = new Promise(resolve => { this.resolveDisconnected = resolve; });
    this.disconnectSubscription = api.onDisconnectPeripheral(event => {
      if (event.peripheral !== this.id) return;
      // Android BLE Manager14.1.0 resolves disconnect() even when native GATT
      // cleanup throws; its local failure event is the only negative result.
      // A remote event precedes any local request and follows confirmed GATT
      // closure in the SDK, so a remote error status still permits recovery.
      if (this.platform === 'android' && this.localDisconnectRequested && event.status === 257) {
        this.localDisconnectFailed = true; this.cleanupFailed(); this.resolveDisconnected(); return;
      }
      this.nativeDisconnected = true; this.resolveDisconnected();
      if (!this.closed) void this.close().catch(() => {});
    });
  }
  private disconnectNative(): Promise<void> { this.localDisconnectRequested = true; return this.api.disconnect(this.id, true); }
  private assertOpen() { if (this.closed || this.nativeDisconnected) throw new AdapterError('connection_lost'); }
  private async operation<T>(call: () => Promise<T>, code: AdapterIssue, timeout = this.limits.operationTimeoutMs): Promise<T> {
    this.assertOpen();
    const work = Promise.resolve().then(() => { this.assertOpen(); return call(); });
    this.pending.add(work); work.then(() => this.pending.delete(work), () => this.pending.delete(work));
    return deadline(work, timeout, code, this.lifetime.signal);
  }
  async open(signal: AbortSignal): Promise<void> {
    notAborted(signal);
    const abort = () => { void this.close().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true }); this.removeExternalAbort = () => signal.removeEventListener('abort', abort);
    if (signal.aborted) { await this.close(); throw new AdapterError('cancelled'); }
    try {
      await this.operation(async () => {
        this.nativeAttempted = true;
        await this.api.connect(this.id, { autoconnect: false }); this.nativeConnected = true;
        // A cancelled connection can settle late. Close it before its promise is drained.
        if (this.closed) await this.disconnectNative();
      }, 'connect_timeout', this.limits.connectTimeoutMs);
      const info = await this.operation(() => this.api.retrieveServices(this.id), 'connect_failed');
      this.assertOpen();
      const characteristics = info?.characteristics;
      if (!Array.isArray(characteristics) || characteristics.length > 512) throw new AdapterError('service_missing');
      const has = (service: string, characteristic: string, property: string) => characteristics.some(value => uuid(value.service) === service && uuid(value.characteristic) === characteristic && value.properties?.[property] === property);
      if (!has(CX_GATT.uartService, CX_GATT.uartWrite, 'Write') || !has(CX_GATT.uartService, CX_GATT.uartNotify, 'Notify')) throw new AdapterError('service_missing');
      const read = async (characteristic: string, required: boolean) => {
        if (!has(CX_GATT.deviceInformation, characteristic, 'Read')) { if (required) throw new AdapterError('service_missing'); return null; }
        return identityText(await this.operation(() => this.api.read(this.id, CX_GATT.deviceInformation, characteristic), 'connect_failed'));
      };
      const manufacturer = await read(CX_GATT.manufacturer, true); const model = await read(CX_GATT.model, true);
      const firmware = await read(CX_GATT.firmware, false); const software = await read(CX_GATT.software, false);
      this.assertOpen(); notAborted(signal); this.identity = Object.freeze({ manufacturer, model, firmware, software });
    } catch (error) { await this.close(); if (signal.aborted) throw new AdapterError('cancelled'); throw failure(error, 'connect_failed'); }
  }
  onDisconnected(listener: () => void): () => void {
    if (this.closed) { listener(); return () => {}; }
    this.disconnectListeners.add(listener); return () => { this.disconnectListeners.delete(listener); };
  }
  async subscribe(onBytes: (bytes: Uint8Array) => void, onError: (error: unknown) => void): Promise<() => Promise<void>> {
    this.assertOpen(); if (this.subscribing || this.notifications) throw new AdapterError('notification_failed');
    this.subscribing = true; let removed = false;
    this.notificationSubscription = this.api.onDidUpdateValueForCharacteristic(event => {
      if (removed || this.closed || event.peripheral !== this.id || uuid(event.service) !== CX_GATT.uartService || uuid(event.characteristic) !== CX_GATT.uartNotify) return;
      if (!Array.isArray(event.value) || event.value.length > 512 || event.value.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
        onError(new AdapterError('invalid_response')); void this.close().catch(() => {}); return;
      }
      if (event.value.length) onBytes(new Uint8Array(event.value));
    });
    try { await this.operation(() => this.api.startNotification(this.id, CX_GATT.uartService, CX_GATT.uartNotify), 'notification_failed'); this.assertOpen(); this.notifications = true; }
    catch (error) { await this.close(); throw failure(error, 'notification_failed'); }
    finally { this.subscribing = false; }
    return async () => {
      if (removed) return;
      removed = true; this.notificationSubscription?.remove(); this.notificationSubscription = null; this.notifications = false;
      if (!this.closed) try { await this.operation(() => this.api.stopNotification(this.id, CX_GATT.uartService, CX_GATT.uartNotify), 'notification_failed'); }
      catch (error) { await this.close(); throw failure(error, 'notification_failed'); }
    };
  }
  async write(bytes: Uint8Array): Promise<void> {
    this.assertOpen();
    if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 20 || this.writing) throw new AdapterError('command_failed');
    if (!this.notifications) throw new AdapterError('notification_failed');
    const payload = Array.from(bytes); this.writing = true;
    try { await this.operation(() => this.api.write(this.id, CX_GATT.uartService, CX_GATT.uartWrite, payload, 20), 'command_failed'); this.assertOpen(); }
    catch (error) { await this.close(); throw failure(error, 'command_failed'); }
    finally { this.writing = false; }
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = Promise.resolve().then(async () => {
      this.lifetime.abort(); this.removeExternalAbort?.(); this.removeExternalAbort = null;
      this.notificationSubscription?.remove(); this.notificationSubscription = null; this.notifications = false;
      try {
        if (this.nativeAttempted && !this.nativeDisconnected) await deadline(this.disconnectNative(), this.limits.cleanupTimeoutMs, 'cleanup_failed');
        if (this.localDisconnectFailed) throw new AdapterError('cleanup_failed');
        // Do not allow a fresh connection to overlap unresolved native work from this one.
        await deadline(Promise.allSettled([...this.pending]), this.limits.cleanupTimeoutMs, 'cleanup_failed');
        if (this.nativeConnected && !this.nativeDisconnected) await deadline(this.disconnected, this.limits.cleanupTimeoutMs, 'cleanup_failed');
        if (this.localDisconnectFailed) throw new AdapterError('cleanup_failed');
      } catch (error) { this.cleanupFailed(); throw failure(error, 'cleanup_failed'); }
      finally { this.disconnectSubscription?.remove(); this.disconnectSubscription = null; this.disconnectListeners.clear(); this.onClosed(); }
    });
    // A protocol timeout/malformed reply can close locally before any native event.
    // Invalidate the controller's ready state immediately, exactly once.
    if (!this.disconnectedNotified) {
      this.disconnectedNotified = true;
      for (const listener of [...this.disconnectListeners]) listener();
    }
    return this.closePromise;
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { AdapterController } from '../src/adapter/controller.ts';
import { adapterAccessFor, bindAdapterAccess } from '../src/adapter/access.ts';
import { AdapterError } from '../src/adapter/contracts.ts';
import type { AdapterCandidate, AdapterCommand, AdapterIdentity, AdapterReply, AdapterSerialPort, BleCentral, BluetoothState, DiagnosticCommandSession } from '../src/adapter/contracts.ts';
import type { MobileState } from '../src/mobile-controller.ts';

const candidate: AdapterCandidate = { id: 'fictional-cx', name: 'OBDLink CX', rssi: -50 };
const identity: AdapterIdentity = { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.6.19', bluetoothFirmware: '1.1.3', chip: 'STN2310', hardwareRevision: '1.0.0', elmCompatibility: 'ELM327 v1.4b' };
const deferred = <T>() => { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class FakePort implements AdapterSerialPort {
  identity = { manufacturer: 'OBD Solutions, LLC', model: 'OBDLink CX', firmware: '5.6.19', software: '1.1.3' };
  closes = 0; writes = 0; listener: (() => void) | null = null;
  async write() { this.writes++; }
  async subscribe() { return async () => {}; }
  onDisconnected(listener: () => void) { this.listener = listener; return () => { this.listener = null; }; }
  async close() { this.closes++; }
}
class FakeCentral implements BleCentral {
  radio: BluetoothState = 'on'; prepares = 0; scans = 0; stops = 0; connects = 0; disposes = 0;
  stateListener: ((state: BluetoothState) => void) | null = null;
  discovered: ((device: AdapterCandidate) => void) | null = null;
  scanFailure: ((error: unknown) => void) | null = null;
  ports: FakePort[] = [];
  prepareWait: Promise<BluetoothState> | null = null;
  connectWait: Promise<AdapterSerialPort> | null = null;
  async prepare() { this.prepares++; return this.prepareWait ?? this.radio; }
  watchState(listener: (state: BluetoothState) => void) { this.stateListener = listener; return () => { this.stateListener = null; }; }
  async scan(onDevice: (device: AdapterCandidate) => void, onError: (error: unknown) => void) {
    this.scans++; this.discovered = onDevice; this.scanFailure = onError;
    return async () => { this.stops++; };
  }
  async connect() { this.connects++; if (this.connectWait) return this.connectWait; const port = new FakePort(); this.ports.push(port); return port; }
  async dispose() { this.disposes++; }
  change(radio: BluetoothState) { this.radio = radio; this.stateListener?.(radio); }
}
function fixture(overrides: Partial<ConstructorParameters<typeof AdapterController>[0]> = {}) {
  const central = new FakeCentral(); let time = 1_000; let identified = 0;
  const controller = new AdapterController({ central, now: () => time, scanMs: 20_000, operationMs: 1000, identify: async port => { identified++; return { identity, channel: { command: async command => ({ command, raw: 'OK\r>', lines: ['OK'] }), close: () => port.close() } }; }, ...overrides });
  controller.setAccess({ scope: 'fictional-origin/user/garage', expiresAt: 100_000 });
  return { central, controller, setTime: (value: number) => { time = value; }, identifications: () => identified };
}
async function discover(context: ReturnType<typeof fixture>) { await context.controller.scan(); context.central.discovered!(candidate); }

test('adapter construction does not request permission; absent/expired access blocks discovery', async () => {
  const central = new FakeCentral(); const controller = new AdapterController({ central });
  try {
    assert.equal(central.prepares, 0); assert.equal(central.scans, 0);
    await assert.rejects(controller.scan(), { message: 'access_required' });
    controller.setAccess({ scope: 'expired', expiresAt: Date.now() - 1 });
    await assert.rejects(controller.scan(), { message: 'access_required' });
    assert.equal(central.prepares, 0);
  } finally { await controller.dispose(); }
});
test('discovery deduplicates, bounds and sanitizes candidates, then stops at its deadline', async () => {
  const context = fixture({ scanMs: 30 }); const { central, controller } = context;
  try {
    await discover(context); central.discovered!({ ...candidate, rssi: -35, name: 'OBDLink\u0000 CX' });
    assert.equal(controller.getState().candidates.length, 1); assert.equal(controller.getState().candidates[0]?.rssi, -35);
    assert.equal(controller.getState().candidates[0]?.name, 'OBDLink CX');
    for (let i = 0; i < 60; i++) central.discovered!({ ...candidate, id: 'fictional-' + i });
    assert.equal(controller.getState().candidates.length, 40);
    await delay(50); assert.equal(controller.getState().phase, 'idle'); assert.equal(central.stops, 1);
    central.discovered!({ ...candidate, id: 'late-device' });
    assert.equal(controller.getState().candidates.some(value => value.id === 'late-device'), false);
  } finally { await controller.dispose(); }
});
test('permission denial and Bluetooth-off publish actionable errors without scans', async () => {
  for (const [radio, issue] of [['unauthorized', 'permission_denied'], ['off', 'bluetooth_off'], ['unsupported', 'bluetooth_unsupported']] as const) {
    const { central, controller } = fixture(); central.radio = radio;
    try { await assert.rejects(controller.scan(), { message: issue }); assert.equal(controller.getState().issue, issue); assert.equal(central.scans, 0); }
    finally { await controller.dispose(); }
  }
});
test('selection stops discovery and identifies before reporting ready; manual disconnect clears identity', async () => {
  const context = fixture(); const { central, controller } = context;
  try {
    await discover(context); await controller.connect(candidate.id);
    assert.equal(central.stops, 1); assert.equal(context.identifications(), 1);
    assert.equal(controller.getState().phase, 'ready'); assert.deepEqual(controller.getState().identity, identity);
    await controller.disconnect(); assert.equal(controller.getState().identity, null); assert.equal(controller.getState().connectedAt, null);
    assert.equal(central.ports[0]?.closes, 1);
  } finally { await controller.dispose(); }
});
test('lost link never reconnects automatically and explicit reconnect creates a fresh handshake', async () => {
  const context = fixture(); const { central, controller } = context;
  try {
    await discover(context); await controller.connect(candidate.id);
    const oldDisconnect = central.ports[0]!.listener!;
    oldDisconnect(); await settle();
    assert.equal(controller.getState().phase, 'disconnected'); assert.equal(controller.getState().issue, 'connection_lost');
    assert.equal(central.connects, 1); assert.equal(controller.getState().identity, null);
    await controller.reconnect(); assert.equal(central.connects, 2); assert.equal(context.identifications(), 2);
    oldDisconnect(); assert.equal(controller.getState().phase, 'ready');
  } finally { await controller.dispose(); }
});
test('background stops an active connection; foreground return does not replay or reconnect', async () => {
  const context = fixture(); const { central, controller } = context;
  try {
    await discover(context); await controller.connect(candidate.id); controller.setForeground(false); await settle();
    assert.equal(controller.getState().identity, null); assert.equal(controller.getState().issue, 'backgrounded');
    assert.equal(central.ports[0]!.closes, 1);
    controller.setForeground(true); await settle(); assert.equal(central.connects, 1); assert.equal(central.scans, 1);
    await controller.reconnect(); assert.equal(central.connects, 2);
  } finally { await controller.dispose(); }
});
test('account/garage/access changes cancel the link and clear discovered identifiers synchronously', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    await discover(context); await controller.connect(candidate.id);
    controller.setAccess({ scope: 'different-garage', expiresAt: 100_000 });
    assert.equal(controller.getState().identity, null); assert.equal(controller.getState().selected, null); assert.equal(controller.getState().candidates.length, 0);
    await settle(); assert.equal(central.ports[0]!.closes, 1);
    controller.setAccess(null); await assert.rejects(controller.scan(), { message: 'access_required' });
  } finally { await controller.dispose(); }
});
test('known expiry blocks reconnect even before its timer callback', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    await discover(context); await controller.connect(candidate.id); context.setTime(100_001);
    await assert.rejects(controller.reconnect(), { message: 'access_required' });
    assert.equal(controller.getState().identity, null); assert.equal(controller.getState().access, false);
    await settle(); assert.equal(central.ports[0]!.closes, 1);
  } finally { await controller.dispose(); }
});
test('Bluetooth loss during a connection clears ready state without retaining commands', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    await discover(context); await controller.connect(candidate.id); central.change('off'); await settle();
    assert.equal(controller.getState().issue, 'bluetooth_off'); assert.equal(controller.getState().identity, null);
    central.change('on'); assert.equal(central.connects, 1);
  } finally { await controller.dispose(); }
});
test('cancelling a pending permission dialog prevents a late successful result starting a scan', async () => {
  const context = fixture(); const { controller, central } = context; const pending = deferred<BluetoothState>(); central.prepareWait = pending.promise;
  try {
    const scan = controller.scan(); const rejected = assert.rejects(scan, { message: 'cancelled' }); await settle();
    controller.setForeground(false); await rejected;
    pending.resolve('on'); await settle(); assert.equal(central.scans, 0); assert.equal(controller.getState().issue, 'backgrounded');
  } finally { await controller.dispose(); }
});
test('a late native connect after access removal is closed and cannot identify', async () => {
  const context = fixture(); const { controller, central } = context; const pending = deferred<AdapterSerialPort>(); central.connectWait = pending.promise;
  try {
    await discover(context); const connect = controller.connect(candidate.id); const rejected = assert.rejects(connect, { message: 'cancelled' }); await settle();
    controller.setAccess(null); await rejected;
    const port = new FakePort(); pending.resolve(port); await settle();
    assert.equal(port.closes, 1); assert.equal(context.identifications(), 0); assert.equal(controller.getState().selected, null);
  } finally { await controller.dispose(); }
});
test('bounded connect timeout cancels the attempt and closes a late native connection', async () => {
  const context = fixture({ operationMs: 20 }); const { controller, central } = context; const pending = deferred<AdapterSerialPort>(); central.connectWait = pending.promise;
  try {
    await discover(context); await assert.rejects(controller.connect(candidate.id), { message: 'connect_timeout' });
    assert.equal(controller.getState().issue, 'connect_timeout');
    const port = new FakePort(); pending.resolve(port); await settle(); assert.equal(port.closes, 1); assert.equal(context.identifications(), 0);
  } finally { await controller.dispose(); }
});
test('failed identification closes the port and never exposes adapter readiness', async () => {
  const context = fixture({ identify: async () => { throw new AdapterError('unsupported_adapter'); } });
  try { await discover(context); await assert.rejects(context.controller.connect(candidate.id), { message: 'unsupported_adapter' }); assert.equal(context.controller.getState().identity, null); assert.equal(context.central.ports[0]!.closes, 1); }
  finally { await context.controller.dispose(); }
});
test('an unchanged authorization refresh preserves a live connection', async () => {
  const context = fixture();
  try { await discover(context); await context.controller.connect(candidate.id); context.controller.setAccess({ scope: 'fictional-origin/user/garage', expiresAt: 100_000 }); await settle(); assert.equal(context.controller.getState().phase, 'ready'); assert.equal(context.central.ports[0]!.closes, 0); }
  finally { await context.controller.dispose(); }
});
test('cleanup failure prevents a new scan from overlapping an unresolved connection', async () => {
  const context = fixture({ operationMs: 20 }); const { controller, central } = context;
  try {
    await discover(context); await controller.connect(candidate.id);
    const blocked = deferred<void>(); central.ports[0]!.close = () => blocked.promise;
    await controller.disconnect();
    assert.equal(controller.getState().issue, 'cleanup_failed');
    await assert.rejects(controller.scan(), { message: 'cleanup_failed' });
    assert.equal(central.scans, 1); blocked.resolve();
  } finally { await controller.dispose(); }
});
test('a real elapsed lease still expires after the device wall clock moves backwards', async () => {
  const context = fixture(); const { controller } = context;
  try {
    controller.setAccess({ scope: 'short-lease', expiresAt: 1_030 });
    context.setTime(100); // A rollback must not move the already scheduled lease timer.
    controller.setAccess({ scope: 'short-lease', expiresAt: 1_030 });
    await delay(50); assert.equal(controller.getState().access, false);
    await assert.rejects(controller.scan(), { message: 'access_required' });
  } finally { await controller.dispose(); }
});
test('an expired offline grant cannot reopen after a rollback and later account-state publication', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    controller.setAccess({ scope: 'short-lease', expiresAt: 1_030 });
    context.setTime(100); await delay(50);
    controller.setAccess({ scope: 'short-lease', expiresAt: 1_030 });
    assert.equal(controller.getState().access, false);
    await assert.rejects(controller.scan(), { message: 'access_required' });
    controller.setAccess({ scope: 'another-garage-same-expired-session', expiresAt: 1_030 });
    assert.equal(controller.getState().access, false); assert.equal(central.prepares, 0);
    // A genuinely later session deadline can establish a new lease.
    controller.setAccess({ scope: 'reauthenticated-session', expiresAt: 100_000 });
    assert.equal(controller.getState().access, true);
  } finally { await controller.dispose(); }
});
test('switching garages before expiry cannot extend the original elapsed lease after rollback', async () => {
  const context = fixture(); const { controller } = context;
  try {
    controller.setAccess({ scope: 'first-garage', expiresAt: 1_030 });
    context.setTime(100);
    controller.setAccess({ scope: 'second-garage', expiresAt: 1_030 });
    await delay(50); assert.equal(controller.getState().access, false);
    await assert.rejects(controller.scan(), { message: 'access_required' });
  } finally { await controller.dispose(); }
});
test('a replacement attempt waiting for failed cleanup ends in a visible locked error', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    await discover(context); await controller.connect(candidate.id);
    const close = deferred<void>(); central.ports[0]!.close = () => close.promise;
    const disconnected = controller.disconnect();
    const next = controller.scan(); const rejected = assert.rejects(next, { message: 'cleanup_failed' });
    close.reject(new Error('Fictional native cleanup failure')); await disconnected; await rejected; await settle();
    assert.equal(controller.getState().phase, 'error'); assert.equal(controller.getState().issue, 'cleanup_failed');
    assert.equal(controller.getState().identity, null); assert.equal(central.scans, 1);
  } finally { await controller.dispose(); }
});
test('late cleanup failure closes any replacement connection and removes its readiness metadata', async () => {
  const context = fixture(); const { controller, central } = context;
  try {
    await discover(context);
    const previous = deferred<AdapterSerialPort>(); central.connectWait = previous.promise;
    const first = controller.connect(candidate.id); const cancelled = assert.rejects(first, { message: 'cancelled' }); await settle();
    await controller.disconnect(); await cancelled;
    central.connectWait = null; await controller.reconnect(); const replacement = central.ports[0]!;
    const late = new FakePort(); late.close = async () => { throw new Error('Fictional old connection remains open'); };
    previous.resolve(late); await settle(); await settle();
    assert.equal(controller.getState().phase, 'error'); assert.equal(controller.getState().issue, 'cleanup_failed');
    assert.equal(controller.getState().identity, null); assert.equal(controller.getState().connectedAt, null);
    assert.equal(replacement.closes, 1); await assert.rejects(controller.scan(), { message: 'cleanup_failed' });
  } finally { await controller.dispose(); }
});
test('mobile authorization binding accepts valid offline technicians and synchronously drops viewers', async () => {
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const state: MobileState = { phase: 'offline', origin: 'https://fictional.example.test', locale: 'en', session: { registrationEnabled: false, user: { id: 'fictional-user', email: 'fictional@example.test', displayName: 'Fictional Technician', locale: 'en' }, garages: [{ id: 'fictional-garage', name: 'Fictional', currency: 'USD', role: 'technician', permissions: ['diagnostics:run'] }], expiresAt: expiry }, selectedGarageId: 'fictional-garage', snapshot: null, drafts: [], verifiedAt: new Date().toISOString(), busy: null, notice: null };
  assert.ok(adapterAccessFor(state));
  const { controller } = fixture(); let listener: (() => void) | null = null; let removed = false;
  const unbind = bindAdapterAccess({ getState: () => state, subscribe: callback => { listener = callback; return () => { removed = true; }; } }, controller);
  try {
    assert.equal(controller.getState().access, true);
    state.session!.garages[0]!.permissions = ['diagnostics:read']; listener!();
    assert.equal(controller.getState().access, false); assert.equal(adapterAccessFor(state), null);
    state.session!.garages[0]!.permissions = ['diagnostics:run']; state.phase = 'locked'; listener!(); assert.equal(controller.getState().access, false);
  } finally { unbind(); assert.equal(removed, true); await controller.dispose(); }
});

function diagnosticFixture(command?: (value: AdapterCommand, signal?: AbortSignal) => Promise<AdapterReply>) {
  const commands: AdapterCommand[] = [];
  const context = fixture({ identify: async port => ({ identity, channel: {
    command: async (value, options) => { commands.push(value); return command ? command(value, options?.signal) : { command: value, lines: ['OK'], raw: 'OK\r>' }; },
    close: () => port.close(),
  } }) });
  return { ...context, commands };
}

test('diagnostic lease exposes only reviewed commands and expires before a retained session can write', async () => {
  const context = diagnosticFixture(); let session: DiagnosticCommandSession | null = null;
  try {
    await discover(context); await context.controller.connect(candidate.id);
    const result = await context.controller.runDiagnostic(async current => {
      session = current; assert.ok(Object.isFrozen(current)); assert.ok(Object.isFrozen(current.identity));
      await current.command('STP33'); await current.command('0100');
      await assert.rejects(current.command('04' as Parameters<DiagnosticCommandSession['command']>[0]), { message: 'command_failed' });
      return 'finished';
    });
    assert.equal(result, 'finished'); assert.deepEqual(context.commands, ['STP33', '0100']);
    await assert.rejects(session!.command('03'), { message: 'connection_lost' });
    assert.deepEqual(context.commands, ['STP33', '0100']); assert.equal(context.controller.getState().phase, 'ready');
  } finally { await context.controller.dispose(); }
});

test('a synchronous callback returning with an unawaited command closes the lease and fences its late reply', async () => {
  const response = deferred<AdapterReply>(); const context = diagnosticFixture(() => response.promise);
  let outstanding: Promise<AdapterReply> | null = null;
  try {
    await discover(context); await context.controller.connect(candidate.id);
    const callback = ((session: DiagnosticCommandSession) => { outstanding = session.command('0100'); void outstanding.catch(() => {}); return 'returned'; }) as unknown as (session: DiagnosticCommandSession) => Promise<string>;
    await assert.rejects(context.controller.runDiagnostic(callback), { message: 'command_failed' });
    assert.equal(context.controller.getState().identity, null); assert.equal(context.central.ports[0]!.closes, 1); assert.deepEqual(context.commands, ['0100']);
    response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' });
    await assert.rejects(outstanding!, { message: 'connection_lost' });
    await settle(); assert.deepEqual(context.commands, ['0100']);
  } finally { response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await context.controller.dispose(); }
});

test('diagnostic leases and individual commands cannot overlap', async () => {
  const response = deferred<AdapterReply>(); const context = diagnosticFixture(() => response.promise);
  try {
    await discover(context); await context.controller.connect(candidate.id);
    const run = context.controller.runDiagnostic(async session => {
      const first = session.command('0100');
      await assert.rejects(session.command('03'), { message: 'command_failed' });
      return first;
    });
    await settle(); await assert.rejects(context.controller.runDiagnostic(async () => 'second'), { message: 'command_failed' });
    assert.deepEqual(context.commands, ['0100']);
    response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' });
    await run; assert.equal(context.controller.getState().phase, 'ready');
  } finally { response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await context.controller.dispose(); }
});

test('cancellation closes an active diagnostic lease without allowing a late write or retry', async () => {
  const response = deferred<AdapterReply>(); const context = diagnosticFixture(() => response.promise); const abort = new AbortController();
  let retained: DiagnosticCommandSession | null = null;
  try {
    await discover(context); await context.controller.connect(candidate.id);
    const run = context.controller.runDiagnostic(async session => { retained = session; await session.command('0100'); await session.command('03'); }, abort.signal);
    const rejected = assert.rejects(run, { message: 'cancelled' }); await settle(); abort.abort(); await rejected;
    assert.equal(context.controller.getState().identity, null); assert.equal(retained!.signal.aborted, true);
    response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await settle();
    await assert.rejects(retained!.command('07'), { message: 'connection_lost' }); assert.deepEqual(context.commands, ['0100']); assert.equal(context.central.connects, 1);
  } finally { response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await context.controller.dispose(); }
});

test('foreground and current access are rechecked before every diagnostic command', async () => {
  for (const change of ['background', 'scope', 'expiry'] as const) {
    const wait = deferred<void>(); const context = diagnosticFixture(); let retained: DiagnosticCommandSession | null = null;
    try {
      await discover(context); await context.controller.connect(candidate.id);
      const run = context.controller.runDiagnostic(async session => { retained = session; await session.command('0100'); await wait.promise; });
      const rejected = assert.rejects(run, { message: change === 'background' ? 'backgrounded' : change === 'expiry' ? 'access_required' : 'connection_lost' }); await settle();
      if (change === 'background') context.controller.setForeground(false);
      else if (change === 'scope') context.controller.setAccess({ scope: 'other-garage', expiresAt: 100_000 });
      else context.setTime(100_001);
      await assert.rejects(retained!.command('03'), { message: change === 'background' ? 'backgrounded' : change === 'expiry' ? 'access_required' : 'connection_lost' });
      await rejected; wait.resolve(); await settle();
      assert.deepEqual(context.commands, ['0100']); assert.equal(context.controller.getState().identity, null);
      if (change === 'background') { context.controller.setForeground(true); await settle(); assert.equal(context.central.connects, 1); }
    } finally { wait.resolve(); await context.controller.dispose(); }
  }
});

test('radio/link loss aborts the lease and never reconnects or replays queued work', async () => {
  for (const loss of ['radio', 'link'] as const) {
    const response = deferred<AdapterReply>(); const context = diagnosticFixture(() => response.promise);
    try {
      await discover(context); await context.controller.connect(candidate.id);
      const run = context.controller.runDiagnostic(async session => { await session.command('0100'); await session.command('03'); });
      const rejected = assert.rejects(run, { message: loss === 'radio' ? 'bluetooth_off' : 'connection_lost' }); await settle();
      if (loss === 'radio') context.central.change('off'); else context.central.ports[0]!.listener!();
      await rejected; response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await settle();
      assert.deepEqual(context.commands, ['0100']); assert.equal(context.central.connects, 1); assert.equal(context.controller.getState().identity, null);
      if (loss === 'radio') { context.central.change('on'); await settle(); assert.equal(context.central.connects, 1); }
    } finally { response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await context.controller.dispose(); }
  }
});

test('the diagnostic lease deadline reports a timeout and fences a late response', async contextTest => {
  const response = deferred<AdapterReply>(); const context = diagnosticFixture(() => response.promise);
  try {
    await discover(context); await context.controller.connect(candidate.id);
    contextTest.mock.timers.enable({ apis: ['setTimeout'] });
    const run = context.controller.runDiagnostic(async session => { await session.command('0100'); await session.command('03'); });
    const rejected = assert.rejects(run, { message: 'command_timeout' }); await settle();
    contextTest.mock.timers.tick(180_000); await rejected;
    response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await settle();
    assert.equal(context.controller.getState().issue, 'command_timeout'); assert.equal(context.controller.getState().identity, null);
    assert.deepEqual(context.commands, ['0100']); assert.equal(context.central.ports[0]!.closes, 1);
  } finally { contextTest.mock.timers.reset(); response.resolve({ command: '0100', lines: ['NO DATA'], raw: 'NO DATA\r>' }); await context.controller.dispose(); }
});

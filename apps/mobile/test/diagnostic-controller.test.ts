import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isObdRequest, validateObdCapture } from '@dakzo/core';
import type { LocalDiagnostic, ObdCapture, ObdCommand, WorkshopSnapshot } from '@dakzo/core';
import { DiagnosticsController } from '../src/diagnostics/controller.ts';
import type { DiagnosticMobileBridge } from '../src/diagnostics/controller.ts';
import { AdapterError } from '../src/adapter/contracts.ts';
import type { AdapterAccess, AdapterIdentity, AdapterIssue, AdapterReply, AdapterState, DiagnosticAdapterController, DiagnosticCommandSession } from '../src/adapter/contracts.ts';
import type { MobileState } from '../src/mobile-controller.ts';
import { MobileApiError } from '../src/errors.ts';
import { canFrames, capture as savedCapture } from '../../../packages/core/tests/obd-fixtures.ts';

const at = '2026-12-14T08:00:00.000Z';
const now = () => Date.parse(at);
const origin = 'https://controller-fixture.example.test';
const userId = '44444444-4444-4444-8444-444444444444';
const garageId = '33333333-3333-4333-8333-333333333333';
const otherGarageId = '33333333-3333-4333-8333-333333333334';
const vehicleId = '22222222-2222-4222-8222-222222222222';
const otherVehicleId = '22222222-2222-4222-8222-222222222223';
const jobId = '55555555-5555-4555-8555-555555555555';
const otherJobId = '55555555-5555-4555-8555-555555555556';
const permissions = ['diagnostics:read', 'diagnostics:run'];
const identity: AdapterIdentity = { ...savedCapture().adapter };
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function settled(predicate: () => boolean) {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await new Promise<void>(resolve => setImmediate(resolve)); }
  assert.ok(predicate(), 'fixture operation did not settle');
}
function snapshot(garage = garageId): WorkshopSnapshot {
  const base = { version: 1, createdAt: at, updatedAt: at };
  const vehicle = { ...base, customerId: randomUUID(), make: 'Fixture', model: 'Synthetic vehicle', modelYear: 2019, vin: null, registrationNumber: null, notes: '', archivedAt: null };
  const job = { ...base, status: 'inspection' as const, assignedUserId: null, complaint: '', notes: '' };
  return { garageId: garage, role: 'owner', permissions: [...permissions], capturedAt: at, customers: [], vehicles: [
    { ...vehicle, id: garage === garageId ? vehicleId : otherVehicleId },
    ...(garage === garageId ? [{ ...vehicle, id: otherVehicleId }] : []),
    { ...vehicle, id: '22222222-2222-4222-8222-222222222224', archivedAt: at },
  ], jobs: [{ ...job, id: jobId, vehicleId, reference: 'JOB-FIXTURE' }, { ...job, id: otherJobId, vehicleId: otherVehicleId, reference: 'JOB-OTHER' }, { ...job, id: randomUUID(), vehicleId, status: 'closed', reference: 'JOB-CLOSED' }], appointments: [], parts: [], stockMovements: [], assignees: [], finance: null, history: { events: [], nextCursor: null } };
}
function mobileState(): MobileState {
  return { phase: 'online', origin, locale: 'en', selectedGarageId: garageId, session: { user: { id: userId, email: 'fixture@example.test', displayName: 'Fixture operator', locale: 'en' }, garages: [garageId, otherGarageId].map(id => ({ id, name: 'Fixture garage', currency: 'USD', role: 'owner', permissions: [...permissions] })), registrationEnabled: false, expiresAt: '2026-12-14T18:00:00.000Z', csrfToken: 'a'.repeat(64) }, snapshot: snapshot(), drafts: [], verifiedAt: at, busy: null, notice: null };
}

/** Data-only fake bridge. Captures remain explicitly marked fixture throughout these tests. */
class FixtureBridge implements DiagnosticMobileBridge {
  state = mobileState(); records = new Map<string, LocalDiagnostic>(); listeners = new Set<() => void>();
  begins: ObdCapture[] = []; checkpoints: ObdCapture[] = []; uploads: string[] = []; refreshes = 0;
  interruptions: { origin: string; userId: string; garageId: string; id: string }[] = [];
  beforeCheckpoint: ((capture: ObdCapture) => Promise<void>) | null = null;
  listOverride: ((garage: string) => Promise<LocalDiagnostic[]>) | null = null;
  uploadOverride: ((id: string) => Promise<void>) | null = null;
  beforeRefresh: (() => Promise<void>) | null = null;
  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  publish(update: Partial<MobileState>) { this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(); }
  seed(capture = savedCapture(), garage = garageId): LocalDiagnostic {
    const record: LocalDiagnostic = { garageId: garage, capturedBy: userId, capture: structuredClone(capture), operationId: randomUUID(), uploadState: 'local', errorCode: null, serverSession: null };
    this.records.set(capture.id, record); return record;
  }
  async listDiagnostics() {
    const garage = this.state.selectedGarageId!;
    if (this.listOverride) return this.listOverride(garage);
    return structuredClone([...this.records.values()].filter(record => record.garageId === garage));
  }
  async beginDiagnostic(capture: ObdCapture) {
    this.begins.push(structuredClone(capture));
    return this.seed(validateObdCapture(capture, { allowRunning: true }), this.state.selectedGarageId!);
  }
  async checkpointDiagnostic(capture: ObdCapture) {
    await this.beforeCheckpoint?.(capture);
    const record = this.records.get(capture.id)!;
    if (record.garageId !== this.state.selectedGarageId) throw new MobileApiError('request_cancelled');
    this.checkpoints.push(structuredClone(capture)); record.capture = validateObdCapture(capture, { allowRunning: true });
    return structuredClone(record);
  }
  async interruptDiagnostic(address: string, actor: string, garage: string, id: string) {
    this.interruptions.push({ origin: address, userId: actor, garageId: garage, id });
    if (address !== this.state.origin || actor !== this.state.session?.user?.id || !this.state.session.garages.some(item => item.id === garage && item.permissions.includes('diagnostics:read'))) return;
    const record = this.records.get(id);
    if (record?.garageId === garage && record.capture.outcome === 'running') record.capture = validateObdCapture({ ...record.capture, endedAt: record.capture.queries.at(-1)?.capturedAt ?? at, outcome: 'interrupted', issue: 'access_changed' });
  }
  async refreshDiagnostics() { this.refreshes++; await this.beforeRefresh?.(); }
  async uploadDiagnostic(id: string) { this.uploads.push(id); if (this.uploadOverride) return this.uploadOverride(id); const record = this.records.get(id)!; record.uploadState = 'sent'; }
}

/** No native transport is loaded. Every reply below is constructed CAN fixture evidence. */
class FixtureAdapter implements DiagnosticAdapterController {
  state: AdapterState = { phase: 'ready', radio: 'on', candidates: [], selected: { id: 'fixture-adapter', name: 'Fixture CX', rssi: -40 }, identity, issue: null, connectedAt: at, access: true, foreground: true };
  listeners = new Set<() => void>(); commands: ObdCommand[] = []; leases = 0;
  pauseAt: ObdCommand | null = null; failAt: ObdCommand | null = null; failIssue: AdapterIssue = 'command_timeout';
  entered = gate<void>(); private protocol = '33';
  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  publish(update: Partial<AdapterState>) { this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(); }
  setAccess(access: AdapterAccess) { this.publish({ access: !!access, issue: access ? null : 'access_required' }); }
  setForeground(foreground: boolean) { this.publish({ foreground, issue: foreground ? null : 'backgrounded' }); }
  async scan() {} async stopScan() {} async connect(_id: string) {} async reconnect() {} async dispose() {}
  async disconnect() { this.publish({ phase: 'disconnected', identity: null, issue: 'connection_lost' }); }
  async runDiagnostic<T>(work: (session: DiagnosticCommandSession) => Promise<T>, external?: AbortSignal): Promise<T> {
    this.leases++; const abort = new AbortController(); const stop = () => abort.abort();
    external?.addEventListener('abort', stop, { once: true }); if (external?.aborted) stop();
    try {
      return await work({ identity, signal: abort.signal, command: async command => {
        if (abort.signal.aborted) throw new AdapterError('cancelled');
        this.commands.push(command);
        if (this.failAt === command) { this.publish({ phase: 'error', issue: this.failIssue }); throw new AdapterError(this.failIssue); }
        if (this.pauseAt === command) {
          this.entered.resolve();
          await new Promise<never>((_resolve, reject) => { const cancel = () => reject(new AdapterError('cancelled')); if (abort.signal.aborted) cancel(); else abort.signal.addEventListener('abort', cancel, { once: true }); });
        }
        let lines: string[];
        if (command.startsWith('STP') && command !== 'STPR') { this.protocol = command.slice(3); lines = ['OK']; }
        else if (command === 'STPR') lines = [this.protocol];
        else if (command === '0100') lines = canFrames([0x41, 0, 0, 0, 0, 0]);
        else if (command === '03') lines = canFrames([0x43, 0]);
        else if (command === '07') lines = canFrames([0x47, 0]);
        else if (command === '0A') lines = canFrames([0x4a, 0]);
        else if (command === '0900') lines = canFrames([0x49, 0, 0, 0, 0, 0]);
        else if (command === '020000') lines = canFrames([0x42, 0, 0, 0, 0, 0, 0]);
        else if (isObdRequest(command)) throw new AdapterError('command_failed');
        else lines = ['OK'];
        return { command, lines, raw: lines.join('\r') + '\r>' } satisfies AdapterReply;
      } });
    } finally { external?.removeEventListener('abort', stop); }
  }
}

const active: { controller: DiagnosticsController; cleanup: (() => void)[] }[] = [];
async function fixture(bridge = new FixtureBridge(), adapter = new FixtureAdapter()) {
  const controller = new DiagnosticsController({ mobile: bridge, adapter, randomUUID, now, source: 'fixture' });
  const context = { controller, bridge, adapter, cleanup: [] as (() => void)[] }; active.push(context);
  await settled(() => controller.getState().phase !== 'loading'); return context;
}
afterEach(async () => { for (const context of active.splice(0)) { for (const cleanup of context.cleanup) cleanup(); await context.controller.dispose(); } });

test('only an explicit capture of a selected saved vehicle opens a diagnostic lease', async () => {
  const { controller, bridge, adapter } = await fixture();
  assert.equal(controller.getState().vehicleId, null); assert.equal(adapter.leases, 0);
  assert.equal(controller.getState().vehicles.length, 2, 'archived vehicle excluded');
  assert.equal(controller.getState().jobs.length, 2, 'closed job excluded');
  await assert.rejects(controller.capture(), error => error instanceof MobileApiError && error.code === 'capture_unavailable');
  controller.selectVehicle(vehicleId); controller.selectJob(otherJobId);
  assert.equal(controller.getState().jobId, null, 'another vehicle’s job cannot be selected');
  controller.selectJob(jobId); controller.selectProtocol('can11-250');
  await controller.capture();
  assert.equal(adapter.leases, 1); assert.equal(bridge.begins.length, 1);
  const result = controller.getState().records[0]!.capture;
  assert.equal(result.vehicle.id, vehicleId); assert.equal(result.jobId, jobId); assert.equal(result.protocol, 'can11-250');
  assert.equal(result.source, 'fixture'); assert.equal(result.outcome, 'complete');
  assert.ok(adapter.commands.includes('STP35')); assert.equal(result.queries.length, 6);
  bridge.state.snapshot!.vehicles[0]!.model = 'Changed after capture';
  assert.equal(result.vehicle.model, 'Synthetic vehicle', 'saved vehicle snapshot remains unchanged');
});

test('cancel retains the durable prefix and stops further vehicle queries', async () => {
  const adapter = new FixtureAdapter(); adapter.pauseAt = '03';
  const { controller, bridge } = await fixture(undefined, adapter);
  controller.selectVehicle(vehicleId); const running = controller.capture(); await adapter.entered.promise;
  assert.equal(bridge.records.values().next().value!.capture.queries.length, 1);
  await assert.rejects(controller.capture(), error => error instanceof MobileApiError && error.code === 'capture_unavailable');
  await controller.cancel(); await running;
  const result = controller.getState().records[0]!.capture;
  assert.equal(result.outcome, 'interrupted'); assert.equal(result.issue, 'cancelled');
  assert.deepEqual(result.queries.map(query => query.request), ['0100']);
  assert.equal(adapter.commands.includes('07'), false); assert.equal(adapter.leases, 1);
  assert.equal(controller.getState().activeCapture, null);
});

test('cancellation during an already started checkpoint keeps the completed durable write', async () => {
  const bridge = new FixtureBridge(); const entered = gate<void>(); const release = gate<void>();
  bridge.beforeCheckpoint = async capture => { if (capture.outcome === 'running' && capture.queries.length === 1) { entered.resolve(); await release.promise; } };
  const { controller, adapter, cleanup } = await fixture(bridge); cleanup.push(() => release.resolve());
  controller.selectVehicle(vehicleId); const running = controller.capture(); await entered.promise;
  const cancelled = controller.cancel(); release.resolve(); await cancelled; await running;
  const result = controller.getState().records[0]!.capture;
  assert.equal(result.outcome, 'interrupted'); assert.equal(result.issue, 'cancelled');
  assert.equal(result.queries.length, 1); assert.equal(adapter.commands.includes('03'), false);
});

test('a garage change clears visible evidence and interrupts the original scope without reopening it', async () => {
  const adapter = new FixtureAdapter(); adapter.pauseAt = '03';
  const { controller, bridge } = await fixture(undefined, adapter);
  controller.selectVehicle(vehicleId); const running = controller.capture(); await adapter.entered.promise;
  const id = bridge.begins[0]!.id;
  bridge.publish({ selectedGarageId: otherGarageId, snapshot: snapshot(otherGarageId) });
  assert.equal(controller.getState().activeCapture, null); assert.equal(controller.getState().records.length, 0);
  await running;
  assert.deepEqual(bridge.interruptions, [{ origin, userId, garageId, id }]);
  assert.equal(bridge.records.get(id)!.capture.outcome, 'interrupted');
  assert.equal(bridge.records.get(id)!.capture.issue, 'access_changed');
  assert.equal(controller.getState().records.length, 0);
  bridge.publish({ selectedGarageId: garageId, snapshot: snapshot() }); await controller.reload();
  assert.equal(controller.getState().records[0]!.capture.outcome, 'interrupted'); assert.equal(adapter.leases, 1);
});

test('viewer role change automatically exposes terminal read-only history after capture stops', async () => {
  const adapter = new FixtureAdapter(); adapter.pauseAt = '03';
  const { controller, bridge } = await fixture(undefined, adapter);
  controller.selectVehicle(vehicleId); const running = controller.capture(); await adapter.entered.promise;
  const session = structuredClone(bridge.state.session!); session.garages[0]!.role = 'viewer'; session.garages[0]!.permissions = ['diagnostics:read'];
  bridge.publish({ session }); await running;
  assert.equal(controller.getState().readAccess, true); assert.equal(controller.getState().runAccess, false);
  assert.equal(controller.getState().records[0]!.capture.outcome, 'interrupted');
  await assert.rejects(controller.capture(), error => error instanceof MobileApiError && error.code === 'capture_unavailable');
  await controller.upload(bridge.begins[0]!.id); assert.equal(bridge.uploads.length, 0); assert.equal(adapter.leases, 1);
});

test('backgrounding is preserved instead of becoming a generic cancellation', async () => {
  const adapter = new FixtureAdapter(); adapter.pauseAt = '03';
  const { controller } = await fixture(undefined, adapter);
  controller.selectVehicle(vehicleId); const running = controller.capture(); await adapter.entered.promise;
  adapter.setForeground(false); await running;
  const result = controller.getState().records[0]!.capture;
  assert.equal(result.issue, 'backgrounded'); assert.equal(result.outcome, 'interrupted');
  assert.equal(controller.getState().adapterReady, false);
});

test('actual adapter errors survive the adapter error-state notification', async () => {
  for (const issue of ['command_timeout', 'response_overflow', 'invalid_response'] as const) {
    const adapter = new FixtureAdapter(); adapter.failAt = '03'; adapter.failIssue = issue;
    const { controller } = await fixture(undefined, adapter);
    controller.selectVehicle(vehicleId); await controller.capture();
    const result = controller.getState().records[0]!.capture;
    assert.equal(result.issue, issue); assert.equal(result.outcome, 'failed');
    assert.equal(result.queries.length, 1); assert.equal(adapter.commands.includes('07'), false);
  }
});

test('late history loads from a previous scope cannot repopulate the current garage', async () => {
  const bridge = new FixtureBridge(); const old = bridge.seed(); const delayed = gate<LocalDiagnostic[]>();
  bridge.listOverride = async garage => garage === garageId ? delayed.promise : [];
  const adapter = new FixtureAdapter(); const controller = new DiagnosticsController({ mobile: bridge, adapter, randomUUID, now, source: 'fixture' });
  active.push({ controller, cleanup: [() => delayed.resolve([old])] });
  bridge.publish({ selectedGarageId: otherGarageId, snapshot: snapshot(otherGarageId) });
  await settled(() => controller.getState().phase !== 'loading'); delayed.resolve([old]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(controller.getState().records.length, 0); assert.equal(controller.getState().selectedRecordId, null);
  assert.equal(adapter.leases, 0);
});

test('reload, explicit sharing and offline reopen never execute vehicle commands', async () => {
  const bridge = new FixtureBridge(); const saved = bridge.seed(); const adapter = new FixtureAdapter();
  const { controller } = await fixture(bridge, adapter);
  assert.equal(controller.getState().records.length, 1, 'constructor loads scoped history');
  controller.selectRecord(saved.capture.id); await controller.reload(); await controller.refreshShared(); await controller.upload(saved.capture.id);
  assert.deepEqual(bridge.uploads, [saved.capture.id]); assert.equal(bridge.refreshes, 1);
  assert.equal(adapter.leases, 0); assert.deepEqual(adapter.commands, []);
  bridge.publish({ phase: 'offline' }); await controller.reload(); await controller.upload(saved.capture.id);
  assert.equal(bridge.uploads.length, 1);
  const reopened = await fixture(bridge, adapter);
  assert.equal(reopened.controller.getState().records.length, 1); assert.equal(reopened.controller.getState().offline, true);
  assert.equal(adapter.leases, 0); assert.deepEqual(adapter.commands, []);
});

test('overlapping startup and explicit reloads settle the newest history and permit uncertain upload recovery', async () => {
  for (const order of ['startup-first', 'explicit-first'] as const) {
    const bridge = new FixtureBridge(); const saved = bridge.seed(); const adapter = new FixtureAdapter();
    const startup = gate<LocalDiagnostic[]>(); const explicit = gate<LocalDiagnostic[]>(); let reads = 0;
    bridge.listOverride = () => ++reads === 1 ? startup.promise : explicit.promise;
    const controller = new DiagnosticsController({ mobile: bridge, adapter, randomUUID, now, source: 'fixture' });
    active.push({ controller, cleanup: [() => startup.resolve([]), () => explicit.resolve([saved])] });
    const latest = controller.reload();
    assert.equal(reads, 2); assert.equal(controller.getState().phase, 'loading');
    if (order === 'startup-first') {
      startup.resolve([]); await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(controller.getState().phase, 'loading', 'older completion cannot release the latest load');
    }
    explicit.resolve([structuredClone(saved)]); await latest;
    assert.equal(controller.getState().phase, 'idle', order + ': the newest load must release loading');
    assert.equal(controller.getState().selectedRecordId, saved.capture.id);
    if (order === 'explicit-first') { startup.resolve([]); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.equal(controller.getState().records.length, 1, 'stale history must not replace the restored capture');
    bridge.listOverride = null;
    bridge.uploadOverride = async id => {
      const record = bridge.records.get(id)!; record.uploadState = 'uncertain'; record.errorCode = 'network_error';
      throw new MobileApiError('network_error');
    };
    await controller.upload(saved.capture.id);
    assert.deepEqual(bridge.uploads, [saved.capture.id], 'restored capture must reach the explicit data upload');
    assert.equal(controller.getState().records[0]!.uploadState, 'uncertain');
    bridge.uploadOverride = null; await controller.upload(saved.capture.id);
    assert.deepEqual(bridge.uploads, [saved.capture.id, saved.capture.id]);
    assert.equal(controller.getState().records[0]!.uploadState, 'sent');
    assert.equal(adapter.leases, 0); assert.deepEqual(adapter.commands, []);
  }
});

test('failure of the newest overlapping history load releases loading and ignores an older success', async () => {
  const bridge = new FixtureBridge(); const saved = bridge.seed(); const startup = gate<LocalDiagnostic[]>(); const failLatest = gate<void>(); let reads = 0;
  bridge.listOverride = () => ++reads === 1 ? startup.promise : failLatest.promise.then(() => { throw new MobileApiError('storage_failed'); });
  const controller = new DiagnosticsController({ mobile: bridge, adapter: new FixtureAdapter(), randomUUID, now, source: 'fixture' });
  active.push({ controller, cleanup: [() => startup.resolve([saved]), () => failLatest.resolve()] });
  const latest = controller.reload(); failLatest.resolve(); await latest;
  assert.equal(controller.getState().phase, 'error'); assert.equal(controller.getState().issue, 'storage_failed');
  startup.resolve([saved]); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(controller.getState().phase, 'error'); assert.equal(controller.getState().records.length, 0);
  bridge.listOverride = null; await controller.reload();
  assert.equal(controller.getState().phase, 'idle'); assert.equal(controller.getState().records[0]!.capture.id, saved.capture.id);
});

test('overlapping history reads cannot release an active capture phase', async () => {
  const adapter = new FixtureAdapter(); adapter.pauseAt = '03';
  const { controller, bridge, cleanup } = await fixture(undefined, adapter);
  controller.selectVehicle(vehicleId); const capture = controller.capture(); await adapter.entered.promise;
  const first = gate<LocalDiagnostic[]>(); const latest = gate<LocalDiagnostic[]>(); let reads = 0;
  const records = structuredClone([...bridge.records.values()]);
  cleanup.push(() => first.resolve(records), () => latest.resolve(records));
  bridge.listOverride = () => ++reads === 1 ? first.promise : latest.promise;
  const earlierRead = controller.reload(); const newestRead = controller.reload();
  latest.resolve(records); await newestRead; first.resolve([]); await earlierRead;
  assert.equal(controller.getState().phase, 'running'); assert.notEqual(controller.getState().activeCapture, null);
  await controller.upload(records[0]!.capture.id); assert.deepEqual(bridge.uploads, []);
  bridge.listOverride = null; await controller.cancel(); await capture;
  assert.equal(controller.getState().records[0]!.capture.outcome, 'interrupted'); assert.equal(adapter.leases, 1);
});

test('overlapping history reads cannot release an active upload or admit a second upload', async () => {
  const bridge = new FixtureBridge(); const saved = bridge.seed(); const { controller, adapter, cleanup } = await fixture(bridge);
  const finishUpload = gate<void>(); cleanup.push(() => finishUpload.resolve());
  bridge.uploadOverride = async id => { await finishUpload.promise; bridge.records.get(id)!.uploadState = 'sent'; };
  const sending = controller.upload(saved.capture.id); assert.equal(controller.getState().phase, 'uploading');
  const first = gate<LocalDiagnostic[]>(); const latest = gate<LocalDiagnostic[]>(); let reads = 0;
  cleanup.push(() => first.resolve([saved]), () => latest.resolve([saved]));
  bridge.listOverride = () => ++reads === 1 ? first.promise : latest.promise;
  const earlierRead = controller.reload(); const newestRead = controller.reload();
  latest.resolve([structuredClone(saved)]); await newestRead; first.resolve([]); await earlierRead;
  assert.equal(controller.getState().phase, 'uploading');
  await controller.upload(saved.capture.id); assert.deepEqual(bridge.uploads, [saved.capture.id]);
  bridge.listOverride = null; finishUpload.resolve(); await sending;
  assert.equal(controller.getState().phase, 'idle'); assert.equal(controller.getState().records[0]!.uploadState, 'sent');
  assert.equal(adapter.leases, 0); assert.deepEqual(adapter.commands, []);
});

test('history reads preserve a separately running shared refresh until it finishes', async () => {
  const bridge = new FixtureBridge(); const saved = bridge.seed(); const { controller, adapter, cleanup } = await fixture(bridge);
  const shared = gate<void>(); cleanup.push(() => shared.resolve()); bridge.beforeRefresh = () => shared.promise;
  const refreshing = controller.refreshShared(); assert.equal(controller.getState().phase, 'loading');
  await Promise.all([controller.reload(), controller.reload()]);
  assert.equal(controller.getState().phase, 'loading', 'local history cannot release the shared-refresh lock');
  await controller.upload(saved.capture.id); assert.deepEqual(bridge.uploads, []);
  shared.resolve(); await refreshing;
  assert.equal(controller.getState().phase, 'idle'); assert.equal(controller.getState().records[0]!.capture.id, saved.capture.id);
  assert.equal(adapter.leases, 0);
});

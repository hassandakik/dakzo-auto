import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, ObdCapture, WorkshopSnapshot } from '@dakzo/core';
import { LocalStorageError, MobileLocalStore, validateDiagnosticSession } from '../src/storage/index.ts';
import type { CachedAccount, LocalGarage, SqliteDriver, SqlValue } from '../src/storage/index.ts';
import { localMigrations } from '../src/storage/migrations.ts';

const at = '2026-12-14T10:00:00.000Z';
const identity = { origin: 'https://diagnostics.example.test', userId: '10000000-0000-4000-8000-000000000001' };
const garageId = '20000000-0000-4000-8000-000000000001';
const otherGarageId = '20000000-0000-4000-8000-000000000002';
const customerId = '30000000-0000-4000-8000-000000000001';
const vehicleId = '40000000-0000-4000-8000-000000000001';
const jobId = '50000000-0000-4000-8000-000000000001';
const permissions = ['garage:read', 'garage:manage', 'team:manage', 'customers:read', 'customers:write', 'vehicles:read', 'vehicles:write', 'appointments:read', 'appointments:write', 'jobs:read', 'jobs:write', 'diagnostics:read', 'diagnostics:run', 'inventory:read', 'inventory:write', 'invoices:read', 'invoices:write'];
const garage = (id = garageId): LocalGarage => ({ id, name: 'Fictional diagnostic garage', role: 'owner', currency: 'USD', permissions: [...permissions] });
const account = (garages = [garage()]): CachedAccount => ({ user: { id: identity.userId, email: 'fixture@example.test', displayName: 'Fixture technician', locale: 'en' }, garages, expiresAt: '2026-12-14T18:00:00.000Z', verifiedAt: at, selectedGarageId: garages[0]?.id ?? null });
const vehicle = { id: vehicleId, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null };
const record = { version: 1, createdAt: at, updatedAt: at };
function snapshot(id = garageId): WorkshopSnapshot {
  return { garageId: id, role: 'owner', permissions: [...permissions], capturedAt: at,
    customers: [{ ...record, id: customerId, displayName: 'Fictional customer', email: null, phone: null, notes: '', archivedAt: null }],
    vehicles: [{ ...record, ...vehicle, customerId, registrationNumber: null, notes: '', archivedAt: null }],
    jobs: [{ ...record, id: jobId, vehicleId, reference: 'JOB-000001', status: 'inspection', assignedUserId: null, complaint: 'Fictional test', notes: '' }],
    appointments: [], parts: [], stockMovements: [], assignees: [], finance: { estimates: [], invoices: [], payments: [], paymentReversals: [] }, history: { events: [], nextCursor: null } };
}
function capture(): ObdCapture {
  return { schemaVersion: 1, id: randomUUID(), profile: 'obd-can-v1', source: 'fixture', vehicle: { ...vehicle }, jobId,
    adapter: { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', chip: 'STN2310', firmware: '5.10.0', bluetoothFirmware: '2.6.0', hardwareRevision: '1.0', elmCompatibility: 'ELM327 v1.4b' },
    protocol: 'can11-500', startedAt: at, endedAt: null, outcome: 'running', issue: null, queries: [] };
}
function queried(input: ObdCapture): ObdCapture { return { ...input, queries: [{ request: '0100', capturedAt: '2026-12-14T10:00:01.000Z', lines: ['7E8 06 41 00 BE 3E A8 13 00'] }] }; }
function complete(input: ObdCapture): ObdCapture { return { ...queried(input), endedAt: '2026-12-14T10:00:02.000Z', outcome: 'complete' }; }
function session(input: ObdCapture, id = garageId, actor = identity.userId): DiagnosticSession {
  const result = validateObdCapture(input);
  return { id: result.id, garageId: id, vehicleId: result.vehicle.id, jobId: result.jobId, capturedBy: actor, capturedByName: 'Fixture technician', receivedAt: '2026-12-14T10:01:00.000Z', capture: result };
}
function driver(db: DatabaseSync): SqliteDriver {
  return { exec: async sql => { db.exec(sql); }, run: async (sql, params: readonly SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }), all: async <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => db.prepare(sql).all(...params) as T[], close: async () => { db.close(); } };
}
type Context = { directory: string; path: string; db: DatabaseSync; store: MobileLocalStore; clock: { value: Date } };
const contexts: Context[] = [];
async function fixture(legacy = false): Promise<Context> {
  const directory = await mkdtemp(join(tmpdir(), 'dakzo-diagnostic-storage-')); const path = join(directory, 'records.db'); const db = new DatabaseSync(path);
  if (legacy) {
    db.exec('CREATE TABLE local_migrations (version INTEGER PRIMARY KEY, sql TEXT NOT NULL, applied_at TEXT NOT NULL)'); db.exec(localMigrations[0].sql);
    db.prepare('INSERT INTO local_migrations VALUES (?, ?, ?)').run(1, localMigrations[0].sql, at);
    db.prepare('INSERT INTO local_identity VALUES (1, ?, ?, NULL)').run(identity.origin, identity.userId);
  }
  const clock = { value: new Date(at) }; const store = new MobileLocalStore(identity, driver(db), { now: () => clock.value, randomUUID });
  const context = { directory, path, db, store, clock }; contexts.push(context);
  await store.initialize(); await store.saveAccount(account()); await store.saveSnapshot(garageId, snapshot()); return context;
}
async function reopen(context: Context) {
  await context.store.close(); context.db = new DatabaseSync(context.path);
  context.store = new MobileLocalStore(identity, driver(context.db), { now: () => context.clock.value, randomUUID }); await context.store.initialize();
}
afterEach(async () => { for (const context of contexts.splice(0)) { await context.store.close(); await rm(context.directory, { recursive: true, force: true }); } });
const code = (expected: string) => (error: unknown) => error instanceof LocalStorageError && error.code === expected;

test('version 1 SQLite upgrades add capture storage and real reopen interrupts unfinished evidence without replay', async () => {
  const context = await fixture(true); const input = capture();
  assert.equal(context.db.prepare('SELECT count(*) AS n FROM local_migrations').get()!.n, 2);
  const created = await context.store.beginDiagnostic(garageId, input);
  await context.store.checkpointDiagnostic(garageId, queried(input));
  await context.store.initialize(); assert.equal((await context.store.readDiagnostic(garageId, input.id))?.capture.outcome, 'running');
  await reopen(context);
  const recovered = await context.store.readDiagnostic(garageId, input.id);
  assert.equal(recovered?.capture.outcome, 'interrupted'); assert.equal(recovered?.capture.issue, 'process_interrupted');
  assert.deepEqual(recovered?.capture.queries, queried(input).queries); assert.equal(recovered?.operationId, created.operationId);
  assert.equal(recovered?.uploadState, 'local'); assert.equal((await context.store.listDrafts(garageId)).length, 0);
});

test('vehicle selection and job ownership are checked once; checkpoints append evidence and freeze completed snapshots', async () => {
  const { store } = await fixture(); const input = capture();
  await assert.rejects(store.beginDiagnostic(garageId, { ...input, vehicle: { ...vehicle, model: 'Wrong model' } }), code('vehicle_changed'));
  await assert.rejects(store.beginDiagnostic(garageId, { ...input, jobId: randomUUID() }), code('invalid_relationship'));
  await store.beginDiagnostic(garageId, input); const checkpoint = queried(input); await store.checkpointDiagnostic(garageId, checkpoint);
  checkpoint.queries[0]!.lines[0] = 'CHANGED';
  assert.deepEqual((await store.readDiagnostic(garageId, input.id))?.capture.queries, queried(input).queries);
  await assert.rejects(store.checkpointDiagnostic(garageId, input), code('diagnostic_frozen'));
  await assert.rejects(store.checkpointDiagnostic(garageId, checkpoint), code('diagnostic_frozen'));
  const changed = snapshot(); changed.vehicles[0]!.model = 'Edited later'; await store.saveSnapshot(garageId, changed);
  await store.checkpointDiagnostic(garageId, complete(input));
  assert.equal((await store.readDiagnostic(garageId, input.id))?.capture.vehicle.model, 'Golf');
  await assert.rejects(store.checkpointDiagnostic(garageId, { ...complete(input), outcome: 'partial' }), code('diagnostic_frozen'));
  await store.checkpointDiagnostic(garageId, complete(input));
});

test('explicit upload freezes one operation and a lost response survives reopen and rejection with the same receipt identity', async () => {
  const context = await fixture(); const input = capture();
  await context.store.beginDiagnostic(garageId, input);
  await assert.rejects(context.store.prepareDiagnosticUpload(garageId, input.id), code('invalid_diagnostic_transition'));
  await context.store.checkpointDiagnostic(garageId, complete(input)); const upload = await context.store.prepareDiagnosticUpload(garageId, input.id);
  assert.throws(() => { upload.capture.queries[0]!.lines[0] = 'Edited after preparation'; }, TypeError);
  assert.throws(() => { upload.operationId = randomUUID(); }, TypeError);
  await assert.rejects(context.store.prepareDiagnosticUpload(garageId, input.id), code('invalid_diagnostic_transition'));
  await reopen(context); assert.equal((await context.store.readDiagnostic(garageId, input.id))?.uploadState, 'uncertain');
  assert.deepEqual(await context.store.prepareDiagnosticUpload(garageId, input.id), upload);
  await context.store.markDiagnosticRejected(garageId, input.id, 'permission_denied');
  assert.equal((await context.store.readDiagnostic(garageId, input.id))?.uploadState, 'uncertain');
  assert.deepEqual(await context.store.prepareDiagnosticUpload(garageId, input.id), upload);
  await assert.rejects(context.store.markDiagnosticSent(garageId, input.id, session(complete(input), otherGarageId)), code('invalid_diagnostic_session'));
  await context.store.markDiagnosticSent(garageId, input.id, session(complete(input)));
  await reopen(context); assert.equal((await context.store.readDiagnostic(garageId, input.id))?.uploadState, 'sent');
  assert.equal((await context.store.readDiagnostic(garageId, input.id))?.serverSession?.capturedBy, identity.userId);
  assert.equal((await context.store.listDrafts(garageId)).length, 0);
});

test('read-only cache is tenant scoped, does not replace conflicting evidence, and rejects fabricated qualification fields', async () => {
  const { store } = await fixture(); const input = complete(capture()); const saved = session(input, garageId, randomUUID());
  await store.saveAccount(account([garage(), garage(otherGarageId)]));
  await store.cacheDiagnostics(garageId, [saved]);
  assert.equal((await store.listDiagnostics(garageId, vehicleId)).length, 1);
  assert.equal((await store.listDiagnostics(garageId, randomUUID())).length, 0);
  assert.equal(await store.readDiagnostic(otherGarageId, saved.id), null);
  await assert.rejects(store.cacheDiagnostics(otherGarageId, [saved]), code('scope_mismatch'));
  await assert.rejects(store.cacheDiagnostics(garageId, [{ ...saved, capture: { ...saved.capture, vehicle: { ...saved.capture.vehicle, model: 'Changed snapshot' } } }]), code('diagnostic_conflict'));
  assert.throws(() => validateDiagnosticSession({ ...saved, physicallyVerified: true }), code('invalid_diagnostic_session'));
  assert.throws(() => validateDiagnosticSession({ ...saved, capture: { ...saved.capture, referenceToolVerified: true } }), code('invalid_diagnostic_capture'));
  await assert.rejects(store.prepareDiagnosticUpload(garageId, saved.id), code('scope_mismatch'));
  await store.clearGarage(garageId); assert.equal((await store.listDiagnostics(garageId)).length, 0);
});

test('permission changes and expiry protect diagnostics, and revoked membership physically purges captures', async () => {
  const context = await fixture(); const input = capture();
  await context.store.beginDiagnostic(garageId, input); await context.store.checkpointDiagnostic(garageId, complete(input));
  const readOnly = { ...garage(), role: 'viewer' as const, permissions: permissions.filter(permission => !permission.endsWith(':write') && !permission.endsWith(':manage') && permission !== 'diagnostics:run') };
  await context.store.saveAccount(account([readOnly])); assert.equal((await context.store.listDiagnostics(garageId)).length, 1);
  await assert.rejects(context.store.prepareDiagnosticUpload(garageId, input.id), code('permission_denied'));
  context.clock.value = new Date('2026-12-14T18:00:00.000Z');
  await assert.rejects(context.store.listDiagnostics(garageId), code('offline_session_expired'));
  context.clock.value = new Date(at); await context.store.lockAccess(); await assert.rejects(context.store.listDiagnostics(garageId), code('local_sign_in_required'));
  await context.store.saveAccount(account([garage(otherGarageId)]));
  assert.equal(context.db.prepare('SELECT count(*) AS n FROM local_diagnostics').get()!.n, 0);
});

test('diagnostic read removal and sign-out clear stored capture payloads', async () => {
  const context = await fixture(); await context.store.cacheDiagnostics(garageId, [session(complete(capture()))]);
  await context.store.saveAccount(account([{ ...garage(), permissions: permissions.filter(permission => permission !== 'diagnostics:read') }]));
  assert.equal(context.db.prepare('SELECT count(*) AS n FROM local_diagnostics').get()!.n, 0);
  await assert.rejects(context.store.listDiagnostics(garageId), code('permission_denied'));
  await context.store.saveAccount(account()); await context.store.cacheDiagnostics(garageId, [session(complete(capture()))]);
  await context.store.clearAll(); assert.equal(context.db.prepare('SELECT count(*) AS n FROM local_diagnostics').get()!.n, 0);
});

test('same-process scope recovery finalizes only this actor\'s running evidence after run permission is removed', async () => {
  const { store } = await fixture(); const input = capture();
  const started = await store.beginDiagnostic(garageId, input); await store.checkpointDiagnostic(garageId, queried(input));
  const readOnly = { ...garage(), role: 'viewer' as const, permissions: permissions.filter(permission => permission.endsWith(':read')) };
  await store.saveAccount(account([readOnly, garage(otherGarageId)]));
  await assert.rejects(store.checkpointDiagnostic(garageId, complete(input)), code('permission_denied'));
  await store.interruptDiagnostic(garageId, input.id);
  const stopped = await store.readDiagnostic(garageId, input.id);
  assert.equal(stopped?.capture.outcome, 'interrupted'); assert.equal(stopped?.capture.issue, 'access_changed');
  assert.deepEqual(stopped?.capture.queries, queried(input).queries); assert.equal(stopped?.operationId, started.operationId); assert.equal(stopped?.uploadState, 'local');
  await store.interruptDiagnostic(garageId, input.id); assert.deepEqual(await store.readDiagnostic(garageId, input.id), stopped);
  await assert.rejects(store.interruptDiagnostic(otherGarageId, input.id), code('diagnostic_not_found'));
  const otherActor = session(complete(capture()), garageId, randomUUID()); await store.cacheDiagnostics(garageId, [otherActor]);
  await assert.rejects(store.interruptDiagnostic(garageId, otherActor.id), code('scope_mismatch'));
});

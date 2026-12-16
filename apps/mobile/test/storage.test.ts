import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WorkshopSnapshot } from '@dakzo/core';
import { LocalStorageError, MobileLocalStore } from '../src/storage/index.ts';
import type { CachedAccount, LocalGarage, SqliteDriver, SqlValue, StorageIdentity } from '../src/storage/index.ts';

const at = '2026-12-14T10:00:00.000Z';
const expiresAt = '2026-12-14T18:00:00.000Z';
const identity: StorageIdentity = { origin: 'https://garage.example.test', userId: '10000000-0000-4000-8000-000000000001' };
const garageId = '20000000-0000-4000-8000-000000000001';
const secondGarageId = '20000000-0000-4000-8000-000000000002';
const customerId = '30000000-0000-4000-8000-000000000001';
const vehicleId = '40000000-0000-4000-8000-000000000001';
const jobId = '50000000-0000-4000-8000-000000000001';
const invoiceId = '60000000-0000-4000-8000-000000000001';
const lineId = '70000000-0000-4000-8000-000000000001';
const historyId = '80000000-0000-4000-8000-000000000001';
const partId = '90000000-0000-4000-8000-000000000001';
const reads = ['garage:read', 'customers:read', 'vehicles:read', 'appointments:read', 'jobs:read', 'diagnostics:read', 'inventory:read'];
const ownerPermissions = [...reads, 'customers:write', 'vehicles:write', 'appointments:write', 'jobs:write', 'invoices:read', 'invoices:write', 'inventory:write', 'diagnostics:run', 'garage:manage', 'team:manage'];
const garage = (id = garageId, role: LocalGarage['role'] = 'owner'): LocalGarage => ({ id, name: 'Fictional garage', currency: 'USD', role, permissions: role === 'owner' ? [...ownerPermissions] : role === 'technician' ? [...reads, 'jobs:write', 'diagnostics:run'] : [...reads] });
const account = (garages = [garage()]): CachedAccount => ({ user: { id: identity.userId, email: 'owner@example.test', displayName: 'Fictional Owner', locale: 'en' }, garages, verifiedAt: at, expiresAt, selectedGarageId: garages[0]?.id ?? null });
const base = { version: 1, createdAt: at, updatedAt: at };
function snapshot(id = garageId): WorkshopSnapshot {
  return {
    garageId: id, role: 'owner', permissions: [...ownerPermissions], capturedAt: at,
    customers: [{ ...base, id: customerId, displayName: 'Fictional customer', email: 'customer@example.test', phone: null, notes: 'Line one\nسطر ثانٍ', archivedAt: null }],
    vehicles: [{ ...base, id: vehicleId, customerId, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null, registrationNumber: null, notes: '', archivedAt: null }],
    jobs: [{ ...base, id: jobId, vehicleId, reference: 'JOB-000001', status: 'inspection', assignedUserId: null, complaint: 'Fictional concern', notes: '' }],
    appointments: [], parts: [{ ...base, id: partId, sku: 'FICTIONAL-PART', name: 'Fictional filter', unitPriceCents: 2500, minimumQuantity: 1, quantity: 5, currency: 'USD', archivedAt: null }], stockMovements: [],
    assignees: [{ userId: identity.userId, displayName: 'Fictional Owner', role: 'owner' }],
    finance: { estimates: [], invoices: [{ ...base, id: invoiceId, jobId, estimateId: null, reference: 'INV-000001', status: 'issued', currency: 'USD', totalCents: 2500, paidCents: 0, balanceCents: 2500, lines: [{ id: lineId, partId, description: 'Fictional filter', quantity: 1, unitPriceCents: 2500, position: 0 }], customerSnapshot: { id: customerId, displayName: 'Fictional customer', email: 'customer@example.test', phone: null }, vehicleSnapshot: { id: vehicleId, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null, registrationNumber: null }, issuedAt: at, voidedAt: null, voidReason: '' }], payments: [], paymentReversals: [] },
    history: { events: [{ id: historyId, actorUserId: identity.userId, actorName: 'Fictional Owner', action: 'invoice.issued', entityType: 'invoices', entityId: invoiceId, details: { totalCents: 2500 }, createdAt: at }], nextCursor: null },
  };
}
type Fixture = { directory: string; path: string; db: DatabaseSync; driver: SqliteDriver; store: MobileLocalStore; clock: { value: Date }; failSql: { pattern: RegExp | null }; closed: boolean };
const fixtures: Fixture[] = [];
function driverFor(db: DatabaseSync, failSql = { pattern: null as RegExp | null }): SqliteDriver {
  const fail = (sql: string) => { if (failSql.pattern?.test(sql)) throw new Error('Injected SQLite failure'); };
  return {
    exec: async (sql: string) => { fail(sql); db.exec(sql); },
    run: async (sql: string, params: readonly SqlValue[] = []) => { fail(sql); const result = db.prepare(sql).run(...params); return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) }; },
    all: async <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => { fail(sql); return db.prepare(sql).all(...params) as T[]; },
    close: async () => { db.close(); },
  };
}
async function fixture(options: { seed?: boolean } = {}): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), 'dakzo-storage-')); const path = join(directory, 'records.db'); const db = new DatabaseSync(path);
  const clock = { value: new Date(at) }; const failSql = { pattern: null as RegExp | null }; const driver = driverFor(db, failSql);
  const store = new MobileLocalStore(identity, driver, { now: () => clock.value, randomUUID });
  const context = { directory, path, db, driver, store, clock, failSql, closed: false }; fixtures.push(context);
  await store.initialize();
  if (options.seed !== false) { await store.saveAccount(account()); await store.saveSnapshot(garageId, snapshot()); }
  return context;
}
async function reopen(context: Fixture): Promise<void> {
  await context.store.close(); context.db = new DatabaseSync(context.path); context.driver = driverFor(context.db, context.failSql);
  context.store = new MobileLocalStore(identity, context.driver, { now: () => context.clock.value, randomUUID }); await context.store.initialize();
}
afterEach(async () => { for (const context of fixtures.splice(0)) { if (!context.closed) await context.store.close(); await rm(context.directory, { recursive: true, force: true }); } });
const rejectsCode = (code: string) => (error: unknown) => error instanceof LocalStorageError && error.code === code;

test('SQLite migrations and full garage snapshots survive an actual file close and reopen', async () => {
  const context = await fixture();
  await context.store.initialize();
  assert.equal(context.db.prepare('SELECT count(*) AS count FROM local_migrations').get()!.count, 2);
  const before = await context.store.readSnapshot(garageId);
  assert.equal(before?.customers[0]?.notes, 'Line one\nسطر ثانٍ');
  await reopen(context);
  assert.deepEqual(await context.store.readSnapshot(garageId), before);
  assert.deepEqual(await context.store.readAccount(), { ...account(), garages: [{ ...garage(), permissions: [...ownerPermissions].sort() }] });
});

test('the database identity rejects a different user or origin without replacing existing records', async () => {
  const context = await fixture(); await context.store.close();
  for (const changed of [{ ...identity, userId: randomUUID() }, { ...identity, origin: 'https://different.example.test' }]) {
    const db = new DatabaseSync(context.path); const wrong = new MobileLocalStore(changed, driverFor(db), { now: () => new Date(at) });
    await assert.rejects(wrong.initialize(), rejectsCode('scope_mismatch')); await wrong.close();
  }
  context.db = new DatabaseSync(context.path); context.driver = driverFor(context.db, context.failSql); context.store = new MobileLocalStore(identity, context.driver, { now: () => context.clock.value }); await context.store.initialize();
  assert.equal((await context.store.readSnapshot(garageId))?.finance?.invoices[0]?.id, invoiceId);
});

test('cached account metadata excludes credentials and known session expiry is never extended offline', async () => {
  const context = await fixture({ seed: false });
  const input = { ...account(), token: 'secret-bearer-value', password: 'secret-password-value', csrfToken: 'secret-csrf-value', user: { ...account().user, token: 'nested-secret-value' } };
  await context.store.saveAccount(input);
  const raw = String(context.db.prepare('SELECT account_json FROM local_identity').get()!.account_json);
  for (const secret of ['secret-bearer', 'secret-password', 'secret-csrf', 'nested-secret']) assert(!raw.includes(secret));
  await context.store.saveSnapshot(garageId, snapshot());
  context.clock.value = new Date('2026-12-14T18:00:00.000Z');
  await assert.rejects(context.store.readSnapshot(garageId), rejectsCode('offline_session_expired'));
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Must not save' } }), rejectsCode('offline_session_expired'));
  assert.equal((await context.store.readAccount())?.expiresAt, expiresAt);
  await assert.rejects(context.store.saveAccount({ ...account(), expiresAt: '2026-12-16T18:00:00Z' }), rejectsCode('invalid_session_expiry'));
});

test('snapshots remain garage-scoped and reject stale or inconsistent records', async () => {
  const context = await fixture(); await context.store.saveAccount(account([garage(), garage(secondGarageId)]));
  const other = snapshot(secondGarageId); other.customers[0]!.displayName = 'Second fictional customer'; await context.store.saveSnapshot(secondGarageId, other);
  assert.equal((await context.store.readSnapshot(garageId))?.customers[0]?.displayName, 'Fictional customer');
  assert.equal((await context.store.readSnapshot(secondGarageId))?.customers[0]?.displayName, 'Second fictional customer');
  await assert.rejects(context.store.saveSnapshot(secondGarageId, snapshot()), rejectsCode('scope_mismatch'));
  const stale = snapshot(); stale.capturedAt = '2026-12-14T09:59:59Z'; await assert.rejects(context.store.saveSnapshot(garageId, stale), rejectsCode('stale_snapshot'));
  const broken = snapshot(); broken.vehicles[0]!.customerId = randomUUID(); await assert.rejects(context.store.saveSnapshot(garageId, broken), rejectsCode('invalid_relationship'));
  const badMoney = snapshot(); badMoney.finance!.invoices[0]!.balanceCents = 2; await assert.rejects(context.store.saveSnapshot(garageId, badMoney), rejectsCode('invalid_local_data'));
  assert.equal((await context.store.readSnapshot(garageId))?.finance?.invoices[0]?.balanceCents, 2500);
});

test('observed role reduction physically purges financial records and history and blocks unauthorized drafts', async () => {
  const context = await fixture();
  const customer = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Local fictional customer' } });
  await context.store.saveAccount(account([garage(garageId, 'technician')]));
  const cached = await context.store.readSnapshot(garageId);
  assert.equal(cached?.finance, null); assert.equal(cached?.history.events.length, 0); assert.equal(cached?.parts[0]?.unitPriceCents, 2500);
  assert.equal(context.db.prepare("SELECT count(*) AS count FROM local_records WHERE entity IN ('invoices', 'estimates', 'payments', 'payment-reversals')").get()!.count, 0);
  assert.equal((await context.store.readDraft(customer.id))?.accessBlocked, true);
  await assert.rejects(context.store.prepareDraft(customer.id), rejectsCode('permission_denied'));
  await assert.rejects(context.store.saveSnapshot(garageId, snapshot()), rejectsCode('access_changed'));
  await context.store.saveAccount(account());
  assert.equal((await context.store.readSnapshot(garageId))?.finance?.invoices.length, 0);
  assert.equal((await context.store.readDraft(customer.id))?.accessBlocked, false);
});

test('membership removal and sign-out cleanup remove every scoped record, mapping and local draft', async () => {
  const context = await fixture(); await context.store.saveAccount(account([garage(), garage(secondGarageId)])); await context.store.saveSnapshot(secondGarageId, snapshot(secondGarageId));
  const draft = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Local fictional customer' } });
  await context.store.prepareDraft(draft.id); await context.store.markApplied(draft.id, { id: randomUUID(), entity: 'customers', version: 1, replayed: false });
  await context.store.saveAccount(account([garage(secondGarageId)]));
  await assert.rejects(context.store.readSnapshot(garageId), rejectsCode('garage_access_removed'));
  for (const table of ['local_records', 'local_snapshots', 'local_drafts', 'local_mappings']) assert.equal(context.db.prepare(`SELECT count(*) AS count FROM ${table} WHERE garage_id = ?`).get(garageId)!.count, 0);
  assert((await context.store.readSnapshot(secondGarageId))?.customers.length);
  await context.store.clearAll(); assert.equal(await context.store.readAccount(), null);
  assert.equal(context.db.prepare('SELECT count(*) AS count FROM local_records').get()!.count, 0);
});

test('local customer, vehicle, job and appointment links resolve only after explicit parent application', async () => {
  const context = await fixture();
  const customer = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Offline fictional customer' } });
  const vehicle = await context.store.saveDraft({ garageId, entity: 'vehicles', kind: 'create', values: { customerId: customer.localId!, make: 'Mercedes-Benz', model: 'A220', modelYear: 2019 } });
  const job = await context.store.saveDraft({ garageId, entity: 'jobs', kind: 'create', values: { vehicleId: vehicle.localId!, complaint: 'Offline concern', notes: 'Offline note' } });
  const visit = await context.store.saveDraft({ garageId, entity: 'appointments', kind: 'create', values: { vehicleId: vehicle.localId!, jobId: job.localId!, startsAt: '2026-12-15T08:00:00Z', endsAt: '2026-12-15T09:00:00Z' } });
  await reopen(context);
  assert.equal((await context.store.listDrafts(garageId)).length, 4);
  await assert.rejects(context.store.prepareDraft(vehicle.id), rejectsCode('dependency_pending'));
  await assert.rejects(context.store.discardDraft(customer.id), rejectsCode('draft_has_dependents'));
  const parentRequest = await context.store.prepareDraft(customer.id); assert.equal(parentRequest.path, '/customers');
  const serverCustomer = randomUUID(); await context.store.markApplied(customer.id, { id: serverCustomer, entity: 'customers', version: 1, replayed: false });
  const vehicleRequest = await context.store.prepareDraft(vehicle.id); assert.equal(vehicleRequest.body.customerId, serverCustomer);
  const serverVehicle = randomUUID(); await context.store.markApplied(vehicle.id, { id: serverVehicle, entity: 'vehicles', version: 1, replayed: false });
  const jobRequest = await context.store.prepareDraft(job.id); assert.equal(jobRequest.body.vehicleId, serverVehicle);
  const serverJob = randomUUID(); await context.store.markApplied(job.id, { id: serverJob, entity: 'jobs', version: 1, replayed: false });
  const visitRequest = await context.store.prepareDraft(visit.id); assert.equal(visitRequest.body.vehicleId, serverVehicle); assert.equal(visitRequest.body.jobId, serverJob);
  assert.equal(JSON.stringify(visitRequest).includes('local:'), false);
  await reopen(context);
  assert.equal(await context.store.resolveReference(garageId, customer.localId!), serverCustomer);
  assert.equal((await context.store.readDraft(visit.id))?.state, 'uncertain');
  assert.deepEqual(await context.store.prepareDraft(visit.id), visitRequest);
});

test('a submitted local job can link an appointment by its returned server id before snapshot refresh', async () => {
  const context = await fixture();
  const job = await context.store.saveDraft({ garageId, entity: 'jobs', kind: 'create', values: { vehicleId, complaint: 'New fictional job' } });
  const savedJobId = randomUUID();
  await context.store.prepareDraft(job.id);
  await context.store.markApplied(job.id, { id: savedJobId, entity: 'jobs', version: 1, replayed: false });
  await reopen(context);
  const appointment = await context.store.saveDraft({ garageId, entity: 'appointments', kind: 'create', values: { vehicleId, jobId: savedJobId, startsAt: '2026-12-15T09:00:00Z', endsAt: '2026-12-15T10:00:00Z' } });
  assert.equal((await context.store.prepareDraft(appointment.id)).body.jobId, savedJobId);
  const anotherVehicle = await context.store.saveDraft({ garageId, entity: 'vehicles', kind: 'create', values: { customerId, make: 'Nissan', model: 'Micra', modelYear: 2018 } });
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'appointments', kind: 'create', values: { vehicleId: anotherVehicle.localId!, jobId: savedJobId, startsAt: '2026-12-15T09:00:00Z', endsAt: '2026-12-15T10:00:00Z' } }), rejectsCode('invalid_relationship'));
});

test('an interrupted or uncertain save keeps one immutable operation through retries and permission changes', async () => {
  const context = await fixture(); const draft = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Offline fictional customer' } });
  const prepared = await context.store.prepareDraft(draft.id);
  assert.throws(() => { (prepared.body as Record<string, unknown>).displayName = 'Changed after request'; }, TypeError);
  await reopen(context);
  assert.equal((await context.store.readDraft(draft.id))?.state, 'uncertain');
  await assert.rejects(context.store.saveDraft({ ...draft, values: { displayName: 'Changed after interruption' } }), rejectsCode('draft_frozen'));
  await assert.rejects(context.store.discardDraft(draft.id), rejectsCode('draft_frozen'));
  assert.deepEqual(await context.store.prepareDraft(draft.id), prepared);
  await context.store.markUncertain(draft.id, 'network_error');
  await context.store.saveAccount(account([garage(garageId, 'viewer')]));
  assert.equal((await context.store.readDraft(draft.id))?.state, 'uncertain');
  await assert.rejects(context.store.prepareDraft(draft.id), rejectsCode('permission_denied'));
  await context.store.saveAccount(account());
  assert.deepEqual(await context.store.prepareDraft(draft.id), prepared);
  await context.store.markRejected(draft.id, 'authentication_required');
  assert.equal((await context.store.readDraft(draft.id))?.state, 'uncertain');
  assert.deepEqual((await context.store.readDraft(draft.id))?.prepared, prepared);
});

test('changed server versions retain entered values and require an explicit rebase with a new operation id', async () => {
  const context = await fixture(); const draft = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'update', recordId: customerId, baseVersion: 1, values: { notes: 'My offline note' } });
  const latest = snapshot(); latest.capturedAt = '2026-12-14T10:01:00Z'; latest.customers[0]!.version = 2; latest.customers[0]!.notes = 'Another saved note'; await context.store.saveSnapshot(garageId, latest);
  const conflicted = await context.store.readDraft(draft.id); assert.equal(conflicted?.state, 'conflict'); assert.equal(conflicted?.values.notes, 'My offline note');
  await assert.rejects(context.store.prepareDraft(draft.id), rejectsCode('version_conflict'));
  await assert.rejects(context.store.resolveConflict(draft.id, { notes: 'Reviewed note' }, 1), rejectsCode('version_conflict'));
  const reviewed = await context.store.resolveConflict(draft.id, { notes: 'Reviewed note' }, 2);
  assert.notEqual(reviewed.operationId, draft.operationId); assert.equal(reviewed.prepared, null);
  const prepared = await context.store.prepareDraft(draft.id); assert.equal(prepared.body.version, 2); assert.equal(prepared.body.notes, 'Reviewed note');
});

test('local draft validation rejects invented links, invalid calendar dates and financial commands', async () => {
  const context = await fixture();
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'vehicles', kind: 'create', values: { customerId: 'local:' + randomUUID(), make: 'Sample', model: 'Sample', modelYear: 2020 } }), rejectsCode('invalid_dependency'));
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'appointments', kind: 'create', values: { vehicleId, startsAt: '2027-02-30T08:00:00Z', endsAt: '2027-03-01T09:00:00Z' } }), rejectsCode('invalid_date'));
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Sample', password: 'Not a customer field' } }), rejectsCode('invalid_draft'));
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'payments' as 'customers', kind: 'create', values: { amountCents: 10 } }), rejectsCode('invalid_local_data'));
  await context.store.saveAccount(account([garage(garageId, 'technician')]));
  await assert.rejects(context.store.saveDraft({ garageId, entity: 'jobs', kind: 'update', recordId: jobId, baseVersion: 1, values: { vehicleId, notes: 'Cannot change vehicle through technician update' } }), rejectsCode('permission_denied'));
  const note = await context.store.saveDraft({ garageId, entity: 'jobs', kind: 'update', recordId: jobId, baseVersion: 1, values: { notes: 'Allowed technician work note' } });
  assert.equal((await context.store.prepareDraft(note.id)).body.notes, 'Allowed technician work note');
});

test('snapshot replacement and receipt application roll back together when a write fails', async () => {
  const context = await fixture(); const draft = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Local fictional customer' } }); const prepared = await context.store.prepareDraft(draft.id);
  const createdId = randomUUID(); const latest = snapshot(); latest.capturedAt = '2026-12-14T10:02:00Z'; latest.customers.push({ ...base, id: createdId, displayName: 'Local fictional customer', email: null, phone: null, notes: '', archivedAt: null });
  context.failSql.pattern = /INSERT INTO local_records/;
  await assert.rejects(context.store.markApplied(draft.id, { id: createdId, entity: 'customers', version: 1, replayed: false }, latest), /Injected SQLite failure/);
  context.failSql.pattern = null;
  assert.equal((await context.store.readSnapshot(garageId))?.customers.length, 1);
  assert.equal((await context.store.readDraft(draft.id))?.state, 'sending');
  assert.equal(await context.store.resolveReference(garageId, draft.localId!), null);
  await context.store.markUncertain(draft.id, 'storage_error'); assert.deepEqual(await context.store.prepareDraft(draft.id), prepared);
  await context.store.markApplied(draft.id, { id: createdId, entity: 'customers', version: 1, replayed: true }, latest);
  assert.equal((await context.store.readSnapshot(garageId))?.customers.length, 2);
  assert.equal(await context.store.resolveReference(garageId, draft.localId!), createdId);
});

test('failed access reconciliation cannot expose the old cached permissions in the current store', async () => {
  const context = await fixture(); context.failSql.pattern = /UPDATE local_identity SET account_json/;
  await assert.rejects(context.store.saveAccount(account([garage(garageId, 'technician')])), /Injected SQLite failure/);
  context.failSql.pattern = null;
  await assert.rejects(context.store.readSnapshot(garageId), rejectsCode('local_access_unconfirmed'));
  await assert.rejects(context.store.readAccount(), rejectsCode('local_access_unconfirmed'));
  // Native runtime also disables its SecureStore offline lease when this failure occurs.
  await context.store.saveAccount(account([garage(garageId, 'technician')]));
  assert.equal((await context.store.readSnapshot(garageId))?.finance, null);
});

test('revoked authorization stays locked across restart without deleting an uncertain operation', async () => {
  const context = await fixture();
  const draft = await context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Fictional pending customer' } });
  const prepared = await context.store.prepareDraft(draft.id);
  await context.store.markUncertain(draft.id);
  await context.store.lockAccess();
  assert.equal(await context.store.readAccount(), null);
  await assert.rejects(context.store.listDrafts(garageId), rejectsCode('local_sign_in_required'));
  await reopen(context);
  assert.equal(await context.store.readAccount(), null);
  await assert.rejects(context.store.readSnapshot(garageId), rejectsCode('local_sign_in_required'));
  assert.equal(context.db.prepare('SELECT count(*) AS count FROM local_drafts').get()!.count, 1);
  await context.store.saveAccount(account());
  assert.equal((await context.store.readDraft(draft.id))?.state, 'uncertain');
  assert.deepEqual(await context.store.prepareDraft(draft.id), prepared);
});

test('concurrent local writes serialize on one SQLite connection without partial transactions', async () => {
  const context = await fixture();
  const drafts = await Promise.all(Array.from({ length: 12 }, (_, i) => context.store.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Concurrent fictional customer ' + i } })));
  assert.equal(new Set(drafts.map(item => item.operationId)).size, 12);
  assert.equal((await context.store.listDrafts(garageId)).length, 12);
  const first = await Promise.all([context.store.prepareDraft(drafts[0]!.id), context.store.prepareDraft(drafts[0]!.id)]);
  assert.deepEqual(first[0], first[1]);
});

test('an edited or unsupported local migration fails closed and retains the data file', async () => {
  const context = await fixture(); context.db.prepare("UPDATE local_migrations SET sql = sql || ' -- changed'").run(); await context.store.close();
  context.db = new DatabaseSync(context.path); context.driver = driverFor(context.db); context.store = new MobileLocalStore(identity, context.driver, { now: () => context.clock.value });
  await assert.rejects(context.store.initialize(), rejectsCode('unsupported_storage_schema'));
  assert.equal(context.db.prepare("SELECT count(*) AS count FROM local_records WHERE entity = 'customers'").get()!.count, 1);
});

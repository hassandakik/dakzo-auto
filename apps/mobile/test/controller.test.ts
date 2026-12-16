import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WorkshopMutationResult, WorkshopSnapshot } from '@dakzo/core';
import { MobileController } from '../src/mobile-controller.ts';
import type { MobilePreferences, MobileStoreFactory, MobileVault } from '../src/mobile-controller.ts';
import { MobileApi } from '../src/mobile-api.ts';
import type { MobileCredential, MobileFetch, MobileGarage, MobileSession } from '../src/mobile-api.ts';
import { MobileLocalStore } from '../src/storage/index.ts';
import type { SqliteDriver, SqlValue, StorageIdentity } from '../src/storage/index.ts';
import { MobileApiError } from '../src/errors.ts';

const origin = 'https://controller.example.test';
const at = '2026-12-14T10:00:00.000Z';
const userId = '10000000-0000-4000-8000-000000000001';
const garageId = '20000000-0000-4000-8000-000000000001';
const customerId = '30000000-0000-4000-8000-000000000001';
const vehicleId = '40000000-0000-4000-8000-000000000001';
const permissions = ['garage:read', 'customers:read', 'vehicles:read', 'jobs:read', 'appointments:read', 'inventory:read', 'customers:write', 'vehicles:write', 'jobs:write', 'appointments:write', 'invoices:read', 'invoices:write'];
const clock = () => ({ value: Date.parse(at) });
const code = (expected: string) => (error: unknown) => error instanceof MobileApiError && error.code === expected;
const response = (value: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, url: origin + '/api/v1/fixture', json: async () => structuredClone(value) });

class Vault implements MobileVault {
  preferences: MobilePreferences = { origin, locale: 'en' };
  credential: MobileCredential | null = null;
  failSave = false;
  failRemove = false;
  saveGate: (() => Promise<void>) | null = null;
  async readPreferences() { return structuredClone(this.preferences); }
  async savePreferences(value: MobilePreferences) { this.preferences = structuredClone(value); }
  async readCredential(address: string) { return this.credential?.origin === address ? structuredClone(this.credential) : null; }
  async saveCredential(value: MobileCredential) { await this.saveGate?.(); if (this.failSave) throw new Error('Injected secure save failure'); this.credential = structuredClone(value); }
  async removeCredential(_origin: string) { if (this.failRemove) throw new Error('Injected secure delete failure'); this.credential = null; }
}

class Stores implements MobileStoreFactory {
  failSql: RegExp | null = null;
  readonly directory: string;
  readonly time: { value: number };
  constructor(directory: string, time: { value: number }) { this.directory = directory; this.time = time; }
  file(identity: StorageIdentity) { return join(this.directory, createHash('sha256').update(JSON.stringify([identity.origin, identity.userId])).digest('hex') + '.db'); }
  async open(identity: StorageIdentity) {
    const db = new DatabaseSync(this.file(identity));
    const check = (sql: string) => { if (this.failSql?.test(sql)) throw new Error('Injected SQLite failure'); };
    const driver: SqliteDriver = {
      exec: async sql => { check(sql); db.exec(sql); },
      run: async (sql, params: readonly SqlValue[] = []) => { check(sql); const result = db.prepare(sql).run(...params); return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) }; },
      all: async <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => { check(sql); return db.prepare(sql).all(...params) as T[]; },
      close: async () => { db.close(); },
    };
    const store = new MobileLocalStore(identity, driver, { now: () => new Date(this.time.value), randomUUID });
    try { await store.initialize(); return store; } catch (error) { await store.close(); throw error; }
  }
  async forget(identity: StorageIdentity) { for (const suffix of ['', '-wal', '-shm']) await rm(this.file(identity) + suffix, { force: true }); }
  inspect(sql: string, ...params: SqlValue[]) {
    const db = new DatabaseSync(this.file({ origin, userId }));
    try { return db.prepare(sql).get(...params); } finally { db.close(); }
  }
}

class Server {
  readonly credential: MobileCredential;
  role: MobileGarage['role'] = 'owner';
  active = false;
  offline = false;
  failSession = false;
  failSnapshot = false;
  loseNextMutation = false;
  afterMutation: (() => void) | null = null;
  readonly sent: { path: string; body: string }[] = [];
  readonly receipts = new Map<string, { body: string; result: WorkshopMutationResult }>();
  readonly customers: WorkshopSnapshot['customers'];
  readonly time: { value: number };
  constructor(time: { value: number }) {
    this.time = time;
    this.credential = { origin, userId, accessToken: randomBytes(32).toString('base64url'), csrfToken: randomBytes(32).toString('base64url'), expiresAt: new Date(time.value + 8 * 60 * 60_000).toISOString() };
    this.customers = [{ id: customerId, version: 1, displayName: 'Fictional cached customer', email: null, phone: null, notes: 'Existing note', archivedAt: null, createdAt: at, updatedAt: at }];
  }
  garage(): MobileGarage { return { id: garageId, name: 'Fictional garage', currency: 'USD', role: this.role, permissions: this.role === 'owner' ? [...permissions] : permissions.filter(value => value.endsWith(':read') && !value.startsWith('invoices:')).concat(this.role === 'technician' ? ['jobs:write'] : []) }; }
  session(): MobileSession { return { user: { id: userId, email: 'fixture@example.test', displayName: 'Fictional owner', locale: 'en' }, garages: [this.garage()], csrfToken: this.credential.csrfToken, expiresAt: this.credential.expiresAt, registrationEnabled: true }; }
  snapshot(): WorkshopSnapshot {
    const garage = this.garage();
    return { garageId, role: garage.role, permissions: garage.permissions, capturedAt: new Date(this.time.value).toISOString(), customers: structuredClone(this.customers), vehicles: [{ id: vehicleId, customerId, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null, registrationNumber: null, notes: '', archivedAt: null, version: 1, createdAt: at, updatedAt: at }], jobs: [], appointments: [], parts: [], stockMovements: [], assignees: [], finance: this.role === 'owner' ? { invoices: [], estimates: [], payments: [], paymentReversals: [] } : null, history: { events: [], nextCursor: null } };
  }
  fetch: MobileFetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (this.offline) throw new Error('Injected network outage');
    if (path.endsWith('/login') || path.endsWith('/register')) { this.active = true; return response({ ...this.session(), accessToken: this.credential.accessToken, tokenType: 'Bearer' }); }
    const authenticated = this.active && options.headers.Authorization === `Bearer ${this.credential.accessToken}` && Date.parse(this.credential.expiresAt) > this.time.value;
    if (path.endsWith('/session')) {
      if (this.failSession) throw new Error('Injected session outage');
      return response(authenticated ? this.session() : { user: null, garages: [], registrationEnabled: true });
    }
    if (!authenticated) return response({ error: { code: 'authentication_required' } }, 401);
    if (path.endsWith('/logout')) { this.active = false; return response({ ok: true }); }
    if (options.method === 'GET' && path.endsWith('/workshop')) { if (this.failSnapshot) throw new Error('Injected snapshot outage'); return response(this.snapshot()); }
    if (options.method === 'POST' && path.endsWith('/workshop/customers')) {
      const body = JSON.parse(options.body!) as { operationId: string; displayName: string; notes?: string };
      this.sent.push({ path, body: options.body! });
      const previous = this.receipts.get(body.operationId);
      if (previous) return previous.body === options.body ? response({ ...previous.result, replayed: true }) : response({ error: { code: 'idempotency_conflict' } }, 409);
      if (this.role !== 'owner') return response({ error: { code: 'permission_denied' } }, 403);
      const result: WorkshopMutationResult = { id: randomUUID(), entity: 'customers', version: 1, replayed: false };
      this.receipts.set(body.operationId, { body: options.body!, result });
      this.customers.push({ id: result.id, version: 1, displayName: body.displayName, notes: body.notes ?? '', email: null, phone: null, archivedAt: null, createdAt: at, updatedAt: at });
      this.afterMutation?.();
      if (this.loseNextMutation) { this.loseNextMutation = false; throw new Error('Server committed but reply was lost'); }
      return response(result, 201);
    }
    return response({ error: { code: 'not_found' } }, 404);
  };
}

type Context = { directory: string; time: { value: number }; vault: Vault; stores: Stores; server: Server; controller: MobileController; controllers: MobileController[]; createController(): MobileController };
const contexts: Context[] = [];
async function fixture(signIn = true): Promise<Context> {
  const directory = await mkdtemp(join(tmpdir(), 'dakzo-controller-')); const time = clock(); const vault = new Vault(); const stores = new Stores(directory, time); const server = new Server(time); const controllers: MobileController[] = [];
  const createController = () => { const value = new MobileController({ vault, stores, now: () => time.value, apiFactory: address => new MobileApi(address, server.fetch, () => time.value) }); controllers.push(value); return value; };
  const controller = createController(); const context = { directory, time, vault, stores, server, controller, controllers, createController }; contexts.push(context);
  await controller.start(); if (signIn) await controller.login('fixture@example.test', 'Fictional long password');
  return context;
}
afterEach(async () => { for (const context of contexts.splice(0)) { context.stores.failSql = null; for (const controller of context.controllers) await controller.dispose(); await rm(context.directory, { recursive: true, force: true }); } });
const newCustomer = (name = 'Fictional local customer') => ({ garageId, entity: 'customers' as const, kind: 'create' as const, values: { displayName: name, notes: 'Entered on the device' } });
const draftRow = (context: Context, id: string) => context.stores.inspect('SELECT state, operation_id, prepared_json, result_json FROM local_drafts WHERE id = ?', id)!;
function pauseVault(vault: Vault) {
  let entered!: () => void; let release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
  vault.saveGate = async () => { entered(); await gate; };
  return { waiting, release };
}

test('first sign-in persists an origin-bound credential and real SQLite cache without credential fields', async () => {
  const context = await fixture(); const state = context.controller.getState();
  assert.equal(state.phase, 'online'); assert.equal(state.snapshot?.customers[0]?.id, customerId); assert.equal(context.vault.credential?.userId, userId);
  assert.equal(typeof context.vault.credential?.offlineAccess, 'string');
  const cached = String(context.stores.inspect('SELECT account_json FROM local_identity')!.account_json);
  assert(!cached.includes(context.server.credential.accessToken)); assert(!cached.includes(context.server.credential.csrfToken)); assert(!cached.includes('Fictional long password'));
});

test('offline restart restores scoped records and local drafts without sending them automatically', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer());
  await context.controller.workOffline(); await context.controller.dispose(); context.server.offline = true;
  const restored = context.createController(); await restored.start();
  assert.equal(restored.getState().phase, 'offline'); assert.equal(restored.getState().drafts[0]?.id, draft.id); assert.equal(context.server.sent.length, 0);
  context.server.offline = false; await restored.refresh(); assert.equal(restored.getState().phase, 'online'); assert.equal(context.server.sent.length, 0);
});

test('known session expiry locks cached records and prevents local editing', async () => {
  const context = await fixture(); context.time.value = Date.parse(context.server.credential.expiresAt);
  await assert.rejects(context.controller.workOffline(), code('authentication_required'));
  assert.equal(context.controller.getState().phase, 'locked'); assert.equal(context.controller.getState().snapshot, null); assert.deepEqual(context.controller.getState().drafts, []);
  await assert.rejects(context.controller.saveDraft(newCustomer()), code('authentication_required'));
  assert.equal(context.server.sent.length, 0);
});

test('a preflight outage leaves an unprepared draft editable instead of marking its outcome unknown', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer()); context.server.failSession = true;
  assert.equal(await context.controller.sendDraft(draft.id), null);
  const row = draftRow(context, draft.id); assert.equal(row.state, 'local'); assert.equal(row.prepared_json, null); assert.equal(context.server.sent.length, 0);
  assert.notEqual(context.controller.getState().notice?.code, 'save_outcome_unknown');
  await context.controller.saveDraft({ ...newCustomer('Edited without a server attempt'), id: draft.id });
});

test('same-scope preflight keeps the current draft review visible during credential persistence', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer()); const held = pauseVault(context.vault);
  const sending = context.controller.sendDraft(draft.id); await held.waiting;
  try {
    assert.equal(context.controller.getState().drafts.find(row => row.id === draft.id)?.state, 'local');
    assert.equal(context.controller.getState().snapshot?.customers[0]?.id, customerId);
  } finally { held.release(); }
  assert.ok(await sending);
});

test('a changed permission scope clears privileged records before credential persistence finishes', async () => {
  const context = await fixture(); await context.controller.saveDraft(newCustomer()); context.server.role = 'viewer'; const held = pauseVault(context.vault);
  const refreshing = context.controller.refresh(); await held.waiting;
  try {
    assert.equal(context.controller.getState().session?.garages[0]?.role, 'viewer');
    assert.equal(context.controller.getState().snapshot, null); assert.deepEqual(context.controller.getState().drafts, []);
  } finally { held.release(); }
  await refreshing; assert.equal(context.controller.getState().snapshot?.finance, null);
});

test('an unresolved local dependency stays ready and never becomes an uncertain server operation', async () => {
  const context = await fixture(); const parent = await context.controller.saveDraft(newCustomer());
  const child = await context.controller.saveDraft({ garageId, entity: 'vehicles', kind: 'create', values: { customerId: parent.localId!, make: 'Mercedes-Benz', model: 'A220', modelYear: 2019 } });
  assert.equal(await context.controller.sendDraft(child.id), null);
  const row = draftRow(context, child.id); assert.equal(row.state, 'ready'); assert.equal(row.prepared_json, null);
  assert.equal(context.controller.getState().notice?.code, 'dependency_pending'); assert.equal(context.controller.getState().phase, 'online'); assert.equal(context.server.sent.length, 0);
});

test('a committed operation with a lost response retries the identical receipt after process restart', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer()); context.server.loseNextMutation = true;
  assert.equal(await context.controller.sendDraft(draft.id), null);
  const uncertain = draftRow(context, draft.id); assert.equal(uncertain.state, 'uncertain'); assert.equal(context.server.receipts.size, 1);
  await context.controller.dispose(); const restored = context.createController(); await restored.start();
  assert.equal(context.server.sent.length, 1); assert.equal(restored.getState().drafts.find(row => row.id === draft.id)?.state, 'uncertain');
  const result = await restored.sendDraft(draft.id);
  assert.equal(result?.replayed, true); assert.equal(context.server.receipts.size, 1); assert.equal(context.server.customers.length, 2);
  assert.deepEqual(context.server.sent[0], context.server.sent[1]);
  const applied = draftRow(context, draft.id); assert.equal(applied.state, 'applied'); assert.equal(applied.operation_id, uncertain.operation_id); assert.equal(applied.prepared_json, uncertain.prepared_json);
});

test('a confirmed application remains applied when both snapshot refresh and cache reads fail', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer());
  context.server.afterMutation = () => { context.stores.failSql = /INSERT INTO local_records|SELECT entity, payload FROM local_records/; };
  const result = await context.controller.sendDraft(draft.id);
  assert.ok(result); assert.equal(draftRow(context, draft.id).state, 'applied'); assert.equal(context.server.receipts.size, 1);
  assert.equal(context.controller.getState().notice?.code, 'saved_refresh_failed'); assert.equal(context.controller.getState().snapshot, null);
});

test('fresh role reduction purges financial access before exposing saved records again', async () => {
  const context = await fixture(); assert.ok(context.controller.getState().snapshot?.finance);
  context.server.role = 'technician'; await context.controller.refresh();
  assert.equal(context.controller.getState().session?.garages[0]?.role, 'technician'); assert.equal(context.controller.getState().snapshot?.finance, null);
  assert.equal(context.controller.getState().session?.garages[0]?.permissions.includes('customers:write'), false);
  await assert.rejects(context.controller.saveDraft(newCustomer()), code('permission_denied'));
});

test('a failed secure credential write during demotion clears privileged UI and invalidates offline access', async () => {
  const context = await fixture(); context.server.role = 'viewer'; context.vault.failSave = true;
  await assert.rejects(context.controller.refresh(), code('local_access_unavailable'));
  assert.equal(context.controller.getState().session?.user, null); assert.equal(context.controller.getState().snapshot, null); assert.deepEqual(context.controller.getState().drafts, []);
  assert.equal(context.stores.inspect('SELECT account_json FROM local_identity')!.account_json, null); assert.equal(context.vault.credential, null);
});

test('a persisted reduced scope cannot reopen an older owner cache after cache and vault cleanup fail', async () => {
  const context = await fixture(); context.server.role = 'viewer'; context.vault.failRemove = true; context.stores.failSql = /UPDATE local_identity SET account_json/;
  await assert.rejects(context.controller.refresh(), code('local_access_unavailable'));
  assert.equal(context.controller.getState().snapshot, null); assert.equal(context.controller.getState().session?.user, null);
  assert.equal(JSON.parse(String(context.stores.inspect('SELECT account_json FROM local_identity')!.account_json)).garages[0].role, 'owner');
  assert(context.vault.credential?.offlineAccess?.includes('viewer'));
  await context.controller.dispose(); context.stores.failSql = null; context.server.offline = true;
  const restored = context.createController(); await restored.start();
  assert.equal(restored.getState().phase, 'unavailable'); assert.equal(restored.getState().snapshot, null); assert.equal(restored.getState().session, null); assert.deepEqual(restored.getState().drafts, []);
});

test('confirmed revocation clears the UI despite vault deletion failure and retains frozen operation identity', async () => {
  const context = await fixture(); const draft = await context.controller.saveDraft(newCustomer()); context.server.loseNextMutation = true; await context.controller.sendDraft(draft.id);
  const before = draftRow(context, draft.id); context.server.active = false; context.vault.failRemove = true;
  await assert.rejects(context.controller.refresh(), /Injected secure delete failure/);
  assert.equal(context.controller.getState().phase, 'locked'); assert.equal(context.controller.getState().snapshot, null); assert.equal(context.controller.getState().session?.user, null);
  assert.equal(context.stores.inspect('SELECT account_json FROM local_identity')!.account_json, null);
  assert.equal(draftRow(context, draft.id).operation_id, before.operation_id); assert.equal(draftRow(context, draft.id).state, 'uncertain');
});

test('successful server logout clears visible state and account files even when vault deletion fails', async () => {
  const context = await fixture(); await context.controller.saveDraft(newCustomer()); context.vault.failRemove = true;
  await assert.rejects(context.controller.signOut(), /Injected secure delete failure/);
  assert.equal(context.server.active, false); assert.equal(context.controller.getState().phase, 'signed_out'); assert.equal(context.controller.getState().snapshot, null); assert.deepEqual(context.controller.getState().drafts, []);
  context.server.offline = true; const restored = context.createController(); await restored.start();
  assert.equal(restored.getState().phase, 'unavailable'); assert.equal(restored.getState().snapshot, null);
});

test('changing the configured server while signed in requires explicit account removal', async () => {
  const context = await fixture();
  await assert.rejects(context.controller.configure('https://another.example.test'), code('sign_out_first'));
  assert.equal(context.controller.getState().origin, origin); assert.equal(context.vault.credential?.origin, origin); assert.ok(context.controller.getState().snapshot);
});

test('explicit offline customer queue retries the same operation after lost response, leaving other drafts local', async () => {
  const c = await fixture();
  const queued = await c.controller.saveDraft(newCustomer('Queued'));
  const local = await c.controller.saveDraft(newCustomer('Not queued'));
  c.server.offline = true;
  await c.controller.refresh();
  await c.controller.queueAutomaticDraft(queued.id);
  await c.controller.dispose();
  const restored = c.createController();
  await restored.start();
  await restored.syncPendingDraft();
  assert.equal(c.server.sent.length, 0);
  c.server.offline = false;
  c.server.loseNextMutation = true;
  await restored.syncPendingDraft();
  assert.equal(draftRow(c, queued.id).state, 'uncertain');
  await restored.syncPendingDraft();
  assert.equal(draftRow(c, queued.id).state, 'applied');
  assert.equal(draftRow(c, local.id).state, 'local');
  assert.equal(c.server.sent.length, 2);
  assert.equal(c.server.sent[0]?.body, c.server.sent[1]?.body);
  assert.equal(c.server.customers.filter(customer => customer.displayName === 'Queued').length, 1);
});

test('queued edit enters visible conflict without overwriting a newer server version', async () => {
  const c = await fixture();
  const draft = await c.controller.saveDraft({ garageId, entity: 'customers', kind: 'update', recordId: customerId, baseVersion: 1, values: { displayName: 'Offline edit', notes: 'Local revision' } });
  c.server.offline = true;
  await c.controller.refresh();
  await c.controller.queueAutomaticDraft(draft.id);
  c.server.customers[0]!.version = 2;
  c.server.offline = false;
  await c.controller.syncPendingDraft();
  await c.controller.syncPendingDraft();
  assert.equal(draftRow(c, draft.id).state, 'conflict');
  assert.equal(c.controller.getState().drafts.find(item => item.id === draft.id)?.values.displayName, 'Offline edit');
  assert.equal(c.server.sent.length, 0);
});

test('automatic offline queue rejects vehicle identity edits', async () => {
  const c = await fixture();
  const edit = await c.controller.saveDraft({ garageId, entity: 'vehicles', kind: 'update', recordId: vehicleId,
    baseVersion: 1, values: { notes: 'A note', make: 'Different' } });
  await assert.rejects(c.controller.queueAutomaticDraft(edit.id), code('permission_denied'));
  await c.controller.syncPendingDraft();
  assert.equal(draftRow(c, edit.id).state, 'local');
  assert.equal(c.server.sent.length, 0);
});

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, DiagnosticUpload, ObdCapture, WorkshopSnapshot } from '@dakzo/core';
import { MobileApi } from '../src/mobile-api.ts';
import type { MobileCredential, MobileFetch, MobileGarage, MobileSession } from '../src/mobile-api.ts';
import { MobileController } from '../src/mobile-controller.ts';
import type { MobilePreferences, MobileStoreFactory, MobileVault } from '../src/mobile-controller.ts';
import { MobileLocalStore } from '../src/storage/index.ts';
import type { SqliteDriver, SqlValue, StorageIdentity } from '../src/storage/index.ts';
import { MobileApiError } from '../src/errors.ts';

const origin = 'https://diagnostic-client.example.test';
const at = '2026-12-14T10:00:00.000Z';
const userId = '10000000-0000-4000-8000-000000000001';
const garageId = '20000000-0000-4000-8000-000000000001';
const otherGarageId = '20000000-0000-4000-8000-000000000002';
const customerId = '30000000-0000-4000-8000-000000000001';
const vehicleId = '40000000-0000-4000-8000-000000000001';
const permissions = ['garage:read', 'customers:read', 'customers:write', 'vehicles:read', 'vehicles:write', 'jobs:read', 'jobs:write', 'appointments:read', 'appointments:write', 'inventory:read', 'inventory:write', 'invoices:read', 'invoices:write', 'diagnostics:read', 'diagnostics:run'];
const vehicle = { id: vehicleId, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null };
const response = (value: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, url: origin + '/api/v1/fixture', json: async () => structuredClone(value) });
const code = (expected: string) => (error: unknown) => error instanceof MobileApiError && error.code === expected;
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const credential = (): MobileCredential => ({ origin, userId, accessToken: randomBytes(32).toString('base64url'), csrfToken: randomBytes(32).toString('base64url'), expiresAt: '2026-12-14T18:00:00.000Z' });
function capture(): ObdCapture {
  return { schemaVersion: 1, id: randomUUID(), profile: 'obd-can-v1', source: 'fixture', vehicle: { ...vehicle }, jobId: null,
    adapter: { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.10.0', bluetoothFirmware: '2.6.0', chip: 'STN2310', hardwareRevision: '1.0', elmCompatibility: 'ELM327 v1.4b' },
    protocol: 'can11-500', startedAt: at, endedAt: null, outcome: 'running', issue: null, queries: [] };
}
const complete = (value = capture()): ObdCapture => ({ ...value, outcome: 'complete', endedAt: '2026-12-14T10:00:02.000Z', queries: [{ request: '0100', capturedAt: '2026-12-14T10:00:01.000Z', lines: ['7E8 06 41 00 BE 3E A8 13 00'] }] });
function saved(input = complete(), garage = garageId): DiagnosticSession {
  const capture = validateObdCapture(input);
  return { id: capture.id, garageId: garage, vehicleId: capture.vehicle.id, jobId: capture.jobId, capturedBy: userId, capturedByName: 'Fictional technician', receivedAt: '2026-12-14T10:00:03.000Z', capture };
}

test('MobileApi enforces diagnostic page, vehicle and session scope and rejects fabricated qualifications', async () => {
  const key = credential(); const session = saved(); let payload: unknown = { sessions: [session], nextCursor: null };
  const calls: string[] = []; const api = new MobileApi(origin, async url => { calls.push(url); return response(payload); }, () => Date.parse(at)); api.setCredential(key);
  assert.deepEqual((await api.diagnosticSessions(garageId, vehicleId)).sessions, [session]);
  assert.equal(calls[0], origin + '/api/v1/garages/' + garageId + '/diagnostics?vehicleId=' + vehicleId);
  for (const invalid of [
    { sessions: [{ ...session, garageId: otherGarageId }], nextCursor: null },
    { sessions: [session, session], nextCursor: null },
    { sessions: [session], nextCursor: randomUUID() },
    { sessions: [session], nextCursor: null, qualified: true },
    { sessions: [{ ...session, vehicleId: randomUUID() }], nextCursor: null },
    { sessions: [{ ...session, capture: { ...session.capture, physicallyQualified: true } }], nextCursor: null },
    { sessions: Array.from({ length: 51 }, () => saved()), nextCursor: null },
  ]) { payload = invalid; await assert.rejects(api.diagnosticSessions(garageId, vehicleId), code('invalid_response')); }
  payload = { ...session, id: randomUUID() }; await assert.rejects(api.diagnosticSession(garageId, session.id), code('invalid_response'));
  payload = { ...session, garageId: otherGarageId }; await assert.rejects(api.diagnosticSession(garageId, session.id), code('invalid_response'));
  payload = session; assert.deepEqual(await api.diagnosticSession(garageId, session.id), session);
});

test('MobileApi uploads evidence only and requires the returned actor, capture and operation response to match', async () => {
  const key = credential(); const request: DiagnosticUpload = { operationId: randomUUID(), capture: complete() }; const session = saved(request.capture);
  let payload: unknown = { session, replayed: false }; const calls: Parameters<MobileFetch>[1][] = [];
  const api = new MobileApi(origin, async (_url, options) => { calls.push(options); return response(payload); }, () => Date.parse(at)); api.setCredential(key);
  assert.deepEqual(await api.uploadDiagnostic(garageId, request), payload);
  assert.deepEqual(JSON.parse(calls[0]!.body!), request); assert.equal(calls[0]!.headers.Authorization, 'Bearer ' + key.accessToken); assert.equal(calls[0]!.headers['X-CSRF-Token'], key.csrfToken);
  assert.equal(calls[0]!.body!.includes(key.accessToken), false); assert.equal(calls[0]!.credentials, 'omit');
  for (const invalid of [
    { session: { ...session, capturedBy: randomUUID() }, replayed: false },
    { session: { ...session, garageId: otherGarageId }, replayed: false },
    { session: { ...session, capture: { ...session.capture, protocol: 'can29-500' } }, replayed: false },
    { session, replayed: 'yes' }, { session, replayed: false, verified: true },
  ]) { payload = invalid; await assert.rejects(api.uploadDiagnostic(garageId, request), code('invalid_response')); }
  const count = calls.length; api.setCredential({ ...key, expiresAt: at });
  await assert.rejects(api.uploadDiagnostic(garageId, request), code('authentication_required')); assert.equal(calls.length, count);
});

class Vault implements MobileVault {
  preferences: MobilePreferences = { origin, locale: 'en' }; credential: MobileCredential | null = null; saveGate: (() => Promise<void>) | null = null;
  async readPreferences() { return structuredClone(this.preferences); }
  async savePreferences(value: MobilePreferences) { this.preferences = structuredClone(value); }
  async readCredential(address: string) { return this.credential?.origin === address ? structuredClone(this.credential) : null; }
  async saveCredential(value: MobileCredential) { await this.saveGate?.(); this.credential = structuredClone(value); }
  async removeCredential(_origin: string) { this.credential = null; }
}
class Stores implements MobileStoreFactory {
  directory: string; time: { value: number }; batches: number[] = []; opens = 0;
  constructor(directory: string, time: { value: number }) { this.directory = directory; this.time = time; }
  file(identity: StorageIdentity) { return join(this.directory, createHash('sha256').update(identity.origin + identity.userId).digest('hex') + '.db'); }
  async open(identity: StorageIdentity) {
    this.opens++; const db = new DatabaseSync(this.file(identity));
    const driver: SqliteDriver = { exec: async sql => { db.exec(sql); }, run: async (sql, params: readonly SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }), all: async <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => db.prepare(sql).all(...params) as T[], close: async () => { db.close(); } };
    const store = new MobileLocalStore(identity, driver, { now: () => new Date(this.time.value), randomUUID }); await store.initialize();
    const cache = store.cacheDiagnostics.bind(store); store.cacheDiagnostics = async (garage, sessions) => { this.batches.push(sessions.length); await cache(garage, sessions); };
    return store;
  }
  async forget(identity: StorageIdentity) { for (const suffix of ['', '-wal', '-shm']) await rm(this.file(identity) + suffix, { force: true }); }
}
class FixtureServer {
  credential = credential(); active = false; offline = false; role: MobileGarage['role'] = 'owner'; loseNextUpload = false;
  time: { value: number }; records: DiagnosticSession[] = []; uploads: string[] = []; requests: { method: string; path: string }[] = [];
  receipts = new Map<string, { body: string; session: DiagnosticSession }>();
  listGate: (() => Promise<ReturnType<typeof response>>) | null = null;
  constructor(time: { value: number }) { this.time = time; }
  garage(id = garageId): MobileGarage { return { id, name: 'Fictional garage', currency: 'USD', role: this.role, permissions: this.role === 'owner' ? [...permissions] : permissions.filter(value => value.endsWith(':read') && value !== 'invoices:read') }; }
  session(): MobileSession { return { user: { id: userId, email: 'fixture@example.test', displayName: 'Fictional technician', locale: 'en' }, garages: [this.garage(), this.garage(otherGarageId)], csrfToken: this.credential.csrfToken, expiresAt: this.credential.expiresAt, registrationEnabled: true }; }
  snapshot(id: string): WorkshopSnapshot {
    const garage = this.garage(id); const base = { version: 1, createdAt: at, updatedAt: at };
    return { garageId: id, role: garage.role, permissions: garage.permissions, capturedAt: new Date(this.time.value).toISOString(), customers: [{ ...base, id: customerId, displayName: 'Fictional customer', email: null, phone: null, notes: '', archivedAt: null }], vehicles: [{ ...base, ...vehicle, customerId, registrationNumber: null, notes: '', archivedAt: null }], jobs: [], appointments: [], parts: [], stockMovements: [], assignees: [], finance: this.role === 'owner' ? { estimates: [], invoices: [], payments: [], paymentReversals: [] } : null, history: { events: [], nextCursor: null } };
  }
  fetch: MobileFetch = async (url, options) => {
    const address = new URL(url); const path = address.pathname; this.requests.push({ method: options.method, path });
    if (this.offline) throw new Error('Fixture network outage');
    if (path.endsWith('/login')) { this.active = true; return response({ ...this.session(), accessToken: this.credential.accessToken, tokenType: 'Bearer' }); }
    const authenticated = this.active && options.headers.Authorization === 'Bearer ' + this.credential.accessToken && Date.parse(this.credential.expiresAt) > this.time.value;
    if (path.endsWith('/session')) return response(authenticated ? this.session() : { user: null, garages: [], registrationEnabled: true });
    if (!authenticated) return response({ error: { code: 'authentication_required' } }, 401);
    if (path.endsWith('/logout')) { this.active = false; return response({ ok: true }); }
    const garage = /^\/api\/v1\/garages\/([^/]+)/.exec(path)?.[1];
    if (options.method === 'GET' && path.endsWith('/workshop')) return response(this.snapshot(garage!));
    if (options.method === 'GET' && path.endsWith('/diagnostics')) {
      if (this.listGate) return this.listGate();
      const records = this.records.filter(session => session.garageId === garage); const cursor = address.searchParams.get('cursor'); const start = cursor ? records.findIndex(session => session.id === cursor) + 1 : 0;
      const page = records.slice(start, start + 50); return response({ sessions: page, nextCursor: start + 50 < records.length ? page.at(-1)!.id : null });
    }
    if (options.method === 'POST' && path.endsWith('/diagnostics')) {
      this.uploads.push(options.body!); const body = JSON.parse(options.body!) as DiagnosticUpload;
      if (this.role !== 'owner') return response({ error: { code: 'permission_denied' } }, 403);
      const previous = this.receipts.get(body.operationId);
      if (previous) return previous.body === options.body ? response({ session: previous.session, replayed: true }) : response({ error: { code: 'idempotency_conflict' } }, 409);
      const session = saved(body.capture, garage); this.receipts.set(body.operationId, { body: options.body!, session }); this.records.push(session);
      if (this.loseNextUpload) { this.loseNextUpload = false; throw new Error('Fixture commit succeeded but response was lost'); }
      return response({ session, replayed: false }, 201);
    }
    return response({ error: { code: 'not_found' } }, 404);
  };
}
type Context = { directory: string; time: { value: number }; vault: Vault; stores: Stores; server: FixtureServer; controller: MobileController; controllers: MobileController[]; createController(): MobileController };
const contexts: Context[] = [];
async function fixture(): Promise<Context> {
  const directory = await mkdtemp(join(tmpdir(), 'dakzo-diagnostic-client-')); const time = { value: Date.parse(at) }; const vault = new Vault(); const stores = new Stores(directory, time); const server = new FixtureServer(time); const controllers: MobileController[] = [];
  const createController = () => { const controller = new MobileController({ vault, stores, now: () => time.value, apiFactory: address => new MobileApi(address, server.fetch, () => time.value) }); controllers.push(controller); return controller; };
  const controller = createController(); const context = { directory, time, vault, stores, server, controller, controllers, createController }; contexts.push(context);
  await controller.start(); await controller.login('fixture@example.test', 'Fictional password'); return context;
}
afterEach(async () => { for (const context of contexts.splice(0)) { context.vault.saveGate = null; for (const controller of context.controllers) await controller.dispose(); await rm(context.directory, { recursive: true, force: true }); } });
async function captureLocally(controller: MobileController) { const input = capture(); await controller.beginDiagnostic(input); await controller.checkpointDiagnostic(complete(input)); return input.id; }

test('diagnostic bridge keeps committed reply-loss uncertain through real reopen and retries only the original data upload', async () => {
  const context = await fixture(); const id = await captureLocally(context.controller); assert.equal(context.server.uploads.length, 0);
  context.server.loseNextUpload = true; await assert.rejects(context.controller.uploadDiagnostic(id), code('network_error'));
  assert.equal(context.server.records.length, 1); assert.equal((await context.controller.listDiagnostics())[0]!.uploadState, 'uncertain');
  const original = context.server.uploads[0]!; assert.equal(context.server.requests.at(-2)?.path, '/api/v1/mobile/auth/session');
  await context.controller.dispose(); context.server.offline = true; const reopened = context.createController(); await reopened.start();
  assert.equal(reopened.getState().phase, 'offline'); assert.equal((await reopened.listDiagnostics())[0]!.uploadState, 'uncertain'); assert.equal(context.server.uploads.length, 1);
  await assert.rejects(reopened.uploadDiagnostic(id), code('reconnect_before_send'));
  context.server.offline = false; await reopened.refresh(); await reopened.resume(); assert.equal(context.server.uploads.length, 1, 'Reconnection never uploads captures automatically.');
  await reopened.uploadDiagnostic(id); assert.equal(context.server.uploads.length, 2); assert.equal(context.server.uploads[1], original); assert.equal(context.server.records.length, 1);
  const confirmed = (await reopened.listDiagnostics())[0]!; assert.equal(confirmed.uploadState, 'sent'); assert.equal(confirmed.serverSession?.id, id);
  assert(context.server.requests.every(request => !/command|adapter|coding/.test(request.path)), 'HTTP retries contain no vehicle execution route.');
});

test('diagnostic refresh caches more than 100 records in bounded pages and remains read-only', async () => {
  const context = await fixture(); context.server.records = Array.from({ length: 121 }, () => saved());
  await context.controller.refreshDiagnostics(); assert.deepEqual(context.stores.batches, [50, 50, 21]);
  assert.equal((await context.controller.listDiagnostics()).length, 121); assert.equal(context.server.uploads.length, 0);
  await context.controller.workOffline(); assert.equal((await context.controller.listDiagnostics()).length, 121);
  await assert.rejects(context.controller.refreshDiagnostics(), code('reconnect_before_send'));
});

test('a stale forbidden list response cannot revoke the newly selected garage scope', async () => {
  const context = await fixture(); const entered = gate<void>(); const release = gate<ReturnType<typeof response>>();
  context.server.listGate = async () => { entered.resolve(); return release.promise; };
  const refresh = context.controller.refreshDiagnostics(); const rejected = assert.rejects(refresh, code('permission_denied')); await entered.promise;
  await context.controller.selectGarage(otherGarageId); release.resolve(response({ error: { code: 'permission_denied' } }, 403)); await rejected;
  assert.equal(context.controller.getState().phase, 'online'); assert.equal(context.controller.getState().selectedGarageId, otherGarageId); assert.equal(context.vault.credential?.userId, userId);
  assert.deepEqual(await context.controller.listDiagnostics(), []);
});

test('fresh diagnostic permission preflight blocks a downgrade before upload and known expiry prevents network work', async () => {
  const context = await fixture(); const id = await captureLocally(context.controller); context.server.role = 'viewer';
  await assert.rejects(context.controller.uploadDiagnostic(id), code('request_cancelled')); assert.equal(context.server.uploads.length, 0); assert.equal(context.controller.selectedGarage()?.role, 'viewer');
  assert.equal((await context.controller.listDiagnostics())[0]!.uploadState, 'local');
  await assert.rejects(context.controller.beginDiagnostic(capture()), code('permission_denied')); await assert.rejects(context.controller.uploadDiagnostic(id), code('permission_denied'));
  context.time.value = Date.parse(context.server.credential.expiresAt); const count = context.server.requests.length;
  await assert.rejects(context.controller.listDiagnostics(), code('authentication_required')); await assert.rejects(context.controller.uploadDiagnostic(id), code('authentication_required')); assert.equal(context.server.requests.length, count);
});

test('exclusive upload preflight blocks garage changes and disposal cannot reopen old account storage', async () => {
  const context = await fixture(); const id = await captureLocally(context.controller); const entered = gate<void>(); const release = gate<void>();
  context.vault.saveGate = async () => { entered.resolve(); await release.promise; };
  const upload = context.controller.uploadDiagnostic(id); const rejected = assert.rejects(upload, code('request_cancelled')); await entered.promise;
  await assert.rejects(context.controller.selectGarage(otherGarageId), code('request_in_progress'));
  const opened = context.stores.opens; await context.controller.dispose(); release.resolve(); await rejected;
  assert.equal(context.stores.opens, opened); assert.equal(context.server.uploads.length, 0);
});

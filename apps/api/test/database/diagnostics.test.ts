import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import type { DatabaseClient } from '@dakzo/database';
import type { DiagnosticSession, DiagnosticSessionPage, DiagnosticUpload, DiagnosticUploadResult, ObdCapture, WorkshopMutationResult } from '@dakzo/core';
import { createApiServer } from '../../src/server.ts';
import { newToken } from '../../src/security.ts';

const origin = 'http://127.0.0.1:5173';
const runId = randomUUID().replaceAll('-', '');
const password = `Diagnostic fixture only ${newToken()}`;
const email = (label: string) => `${label}.${runId}@example.invalid`;
type Account = { user: { id: string }; garages: { id: string }[]; csrfToken: string };
type ErrorBody = { error?: { code: string; message: string } };
class Client {
  base: string; cookie = ''; csrf = ''; userId = '';
  constructor(base: string) { this.base = base; }
  async call<T = DiagnosticUploadResult>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(this.base + path, { method, headers: { ...(this.cookie ? { Cookie: this.cookie } : {}), ...(method === 'GET' ? {} : { Origin: origin, 'X-CSRF-Token': this.csrf }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json() as T & ErrorBody; const cookie = response.headers.get('set-cookie');
    if (cookie) this.cookie = cookie.split(';')[0]!;
    if ('user' in data) { const account = data as unknown as Account; this.userId = account.user.id; this.csrf = account.csrfToken; }
    return { status: response.status, data };
  }
  at(base: string) { const client = new Client(base); client.cookie = this.cookie; client.csrf = this.csrf; client.userId = this.userId; return client; }
}
class ReceiptFailureDatabase extends Database {
  failReceipt = false;
  override withGarage<Result>(garageId: string, work: (client: DatabaseClient) => Promise<Result>): Promise<Result> {
    return super.withGarage(garageId, client => work(new Proxy(client, { get: (target, key, receiver) => {
      if (key !== 'query') return Reflect.get(target, key, receiver);
      return async (sql: string, values?: unknown[]) => {
        if (this.failReceipt && sql.startsWith('INSERT INTO operation_receipts')) { this.failReceipt = false; throw new Error('Injected diagnostic receipt failure'); }
        return target.query(sql, values);
      };
    } })));
  }
}

describe('append-only diagnostic evidence over HTTP and PostgreSQL', { concurrency: false, timeout: 120000 }, () => {
  let admin: Database; let runtime: Database; let failing: ReceiptFailureDatabase;
  let owner: Client; let technician: Client; let viewer: Client; let outsider: Client;
  let garageId: string; let otherGarageId: string; let vehicleId: string; let secondVehicleId: string; let foreignVehicleId: string; let jobId: string; let otherJobId: string;
  let fixtureBase: string; let failureBase: string;
  const roleName = `dakzo_diagnostics_${runId.slice(0, 10)}`; const servers: Server[] = []; const unexpected: unknown[] = [];
  const path = (garage = garageId) => `/api/v1/garages/${garage}/diagnostics`;
  async function start(database: Database, allowDiagnosticFixtures = false) {
    const server = createApiServer({ database, allowDiagnosticFixtures, allowedOrigins: [origin], registrationEnabled: true, rateLimit: { ipLimit: 200, emailLimit: 100 }, onUnexpectedError: error => unexpected.push(error) }); servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  async function register(base: string, label: string, invitation?: { garageId: string; token: string }) {
    const client = new Client(base); const result = await client.call<Account>('POST', '/api/v1/auth/register', { email: email(label), password, displayName: `Fixture ${label}`, ...(invitation ? { invitation } : { garageName: `Fixture ${label} garage` }) });
    assert.equal(result.status, 201, JSON.stringify(result.data)); return { client, garageId: result.data.garages[0]!.id };
  }
  async function workshop(client: Client, garage: string, collection: string, fields: Record<string, unknown>) {
    const result = await client.call<WorkshopMutationResult>('POST', `/api/v1/garages/${garage}/workshop/${collection}`, { operationId: randomUUID(), ...fields });
    assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data.id;
  }
  function capture(fields: Partial<ObdCapture> = {}): ObdCapture {
    // Synthetic frames exercise the API only and do not qualify physical hardware.
    return { schemaVersion: 1, id: randomUUID(), profile: 'obd-can-v1', source: 'vehicle', vehicle: { id: vehicleId, make: 'Fictional', model: 'Test car', modelYear: 2019, vin: null }, jobId,
      adapter: { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.10.0', bluetoothFirmware: '2.6.0', chip: 'STN2310', hardwareRevision: '1.0', elmCompatibility: 'ELM327 v1.4b' },
      protocol: 'can11-500', startedAt: '2026-12-14T10:00:00.000Z', endedAt: '2026-12-14T10:00:02.000Z', outcome: 'complete', issue: null,
      queries: [{ request: '0100', capturedAt: '2026-12-14T10:00:01.000Z', lines: ['7E8 06 41 00 BE 3E A8 13 00', '7E9 06 41 00 80 00 00 00 00'] }], ...fields };
  }
  const upload = (input = capture()): DiagnosticUpload => ({ operationId: randomUUID(), capture: input });
  before(async () => {
    const connectionString = process.env.TEST_DATABASE_URL;
    if (!connectionString) throw new Error('TEST_DATABASE_URL must name a disposable PostgreSQL test database.');
    admin = new Database(connectionString); await runMigrations(admin); const rolePassword = newToken();
    const creation = await admin.query<{ statement: string }>("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS statement", [roleName, rolePassword]);
    await admin.query(creation.rows[0]!.statement); await grantRuntimePrivileges(admin, roleName);
    const url = new URL(connectionString); url.username = roleName; url.password = rolePassword;
    runtime = new Database(url.toString()); failing = new ReceiptFailureDatabase(url.toString());
    const base = await start(runtime); fixtureBase = await start(runtime, true); failureBase = await start(failing);
    const own = await register(base, 'diagnostic-owner'); owner = own.client; garageId = own.garageId;
    const other = await register(base, 'diagnostic-outsider'); outsider = other.client; otherGarageId = other.garageId;
    for (const label of ['technician', 'viewer'] as const) {
      const invite = await owner.call<{ token: string }>('POST', `/api/v1/garages/${garageId}/invitations`, { email: email(label), role: label }); assert.equal(invite.status, 201);
      const person = await register(base, label, { garageId, token: invite.data.token }); if (label === 'technician') technician = person.client; else viewer = person.client;
    }
    const customerId = await workshop(owner, garageId, 'customers', { displayName: 'Fictional customer' });
    vehicleId = await workshop(owner, garageId, 'vehicles', { customerId, make: 'Fictional', model: 'Test car', modelYear: 2019 });
    secondVehicleId = await workshop(owner, garageId, 'vehicles', { customerId, make: 'Fictional', model: 'Other car', modelYear: 2020 });
    jobId = await workshop(owner, garageId, 'jobs', { vehicleId, complaint: 'Fictional diagnostic test' });
    otherJobId = await workshop(owner, garageId, 'jobs', { vehicleId: secondVehicleId, complaint: 'Fictional other vehicle' });
    const foreignCustomer = await workshop(outsider, otherGarageId, 'customers', { displayName: 'Other fictional customer' });
    foreignVehicleId = await workshop(outsider, otherGarageId, 'vehicles', { customerId: foreignCustomer, make: 'Other', model: 'Garage test', modelYear: 2018 });
  });
  after(async () => {
    for (const server of servers) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (runtime) await runtime.close(); if (failing) await failing.close();
    if (admin) {
      const users = await admin.query<{ id: string }>('SELECT id FROM users WHERE email LIKE $1', [`%.${runId}@example.invalid`]);
      if (users.rows.length) {
        const ids = users.rows.map(row => row.id);
        await admin.query('DELETE FROM garages WHERE id IN (SELECT garage_id FROM garage_memberships WHERE user_id = ANY($1::uuid[]))', [ids]); await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]);
      }
      await admin.transaction(async client => { await client.query('SELECT pg_advisory_xact_lock(21461, 1)'); await client.query(`DROP OWNED BY "${roleName}"`); await client.query(`DROP ROLE "${roleName}"`); }); await admin.close();
    }
  });

  test('text evidence replays once, scopes read and remove to the capture, and keeps a content-free audit', async () => {
    const first = upload();
    const evidenceCustomer = await workshop(owner, garageId, 'customers', { displayName: 'Fictional evidence test customer' });
    const evidenceVehicle = await workshop(owner, garageId, 'vehicles', { customerId: evidenceCustomer, make: 'Fixture', model: 'Evidence test only', modelYear: 2021 });
    const otherCar = upload(capture({ vehicle: { id: evidenceVehicle, make: 'Fixture', model: 'Evidence test only', modelYear: 2021, vin: null }, jobId: null }));
    for (const request of [first, otherCar]) assert.equal((await owner.call('POST', path(), request)).status, 201);
    const collection = path() + '/' + first.capture.id + '/evidence';
    const foreignCarCollection = path() + '/' + otherCar.capture.id + '/evidence';
    const input = { id: randomUUID(), filename: 'test-note.txt', content: 'Synthetic workshop note' };
    assert.equal((await viewer.call('POST', collection, input)).status, 403);
    const replay = await Promise.all([technician.call<{ replayed: boolean }>('POST', collection, input), technician.call<{ replayed: boolean }>('POST', collection, input)]);
    assert.ok(replay.every(result => result.status === 200));
    assert.deepEqual(replay.map(result => result.data.replayed).sort(), [false,true]);
    assert.equal((await outsider.call('GET', collection)).status, 404);
    const preview = await viewer.call<{ items: unknown[] }>('GET', collection);
    assert.equal(preview.data.items.length, 1); assert.ok(!JSON.stringify(preview.data).includes(input.content));
    const item = collection + '/' + input.id;
    assert.equal((await viewer.call<{ content: string }>('GET', item)).data.content, input.content);
    assert.equal((await owner.call('GET', foreignCarCollection + '/' + input.id)).status, 404);
    assert.equal((await technician.call('DELETE', item)).status, 403);
    assert.equal((await owner.call('DELETE', item)).status, 200);
    assert.equal((await owner.call('DELETE', item)).status, 200);
    assert.equal((await viewer.call('GET', item)).status, 404);
    assert.equal((await owner.call('POST', collection, input)).status, 409);
    const saved = await admin.query<{ content: string | null; removed_at: Date }>('SELECT content, removed_at FROM diagnostic_text_evidence WHERE id = $1', [input.id]);
    assert.equal(saved.rows[0]!.content, null); assert.ok(saved.rows[0]!.removed_at);
    const audit = await admin.query<{ action: string; details: unknown }>('SELECT action, details FROM audit_events WHERE entity_id = $1 AND entity_type = $2 ORDER BY action', [input.id, 'diagnostic_text_evidence']);
    assert.deepEqual(audit.rows, ['evidence_added','evidence_removed'].map(action => ({ action, details: { captureId: first.capture.id } })));
  });

  test('concurrent identical uploads commit one capture and receipt; actor and immutable snapshot are authoritative', async () => {
    const request = upload();
    const replies = await Promise.all([owner.call('POST', path(), request), owner.call('POST', path(), request)]);
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 201]);
    assert.deepEqual(replies.map(reply => reply.data.replayed).sort(), [false, true]);
    const saved = replies[0]!.data.session; assert.equal(saved.capturedBy, owner.userId); assert.equal(saved.capturedByName, 'Fixture diagnostic-owner'); assert.deepEqual(saved.capture, request.capture);
    const read = await viewer.call<DiagnosticSession>('GET', path() + '/' + request.capture.id); assert.equal(read.status, 200); assert.deepEqual(read.data, saved);
    const changed = await owner.call('POST', path(), { ...request, capture: { ...request.capture, vehicle: { ...request.capture.vehicle, model: 'Changed snapshot' } } }); assert.equal(changed.status, 409); assert.equal(changed.data.error?.code, 'idempotency_conflict');
    assert.equal((await owner.call('POST', path(), { ...request, operationId: randomUUID() })).data.error?.code, 'diagnostic_exists');
    assert.equal((await owner.call('POST', path(), { ...upload(), capturedBy: outsider.userId })).status, 400);
    const count = await admin.query<{ count: string }>('SELECT count(*) FROM diagnostic_sessions WHERE id = $1', [request.capture.id]); assert.equal(count.rows[0]!.count, '1');
    assert.equal((await runtime.query('SELECT id FROM diagnostic_sessions')).rowCount, 0);
    assert.equal((await runtime.withGarage(otherGarageId, client => client.query('SELECT id FROM diagnostic_sessions WHERE id = $1', [request.capture.id]))).rowCount, 0);
    await assert.rejects(runtime.withGarage(garageId, client => client.query('UPDATE diagnostic_sessions SET result = result WHERE id = $1', [request.capture.id])), (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === '42501');
  });

  test('current membership is required before replay and tenants, roles and same-vehicle job links are enforced', async () => {
    const request = upload(); assert.equal((await technician.call('POST', path(), request)).status, 201);
    assert.equal((await viewer.call('POST', path(), upload())).status, 403);
    assert.equal((await outsider.call('GET', path())).status, 404);
    assert.equal((await outsider.call('GET', path() + '/' + request.capture.id)).status, 404);
    assert.equal((await owner.call('GET', path(otherGarageId))).status, 404);
    assert.equal((await owner.call('POST', path(), upload(capture({ vehicle: { ...capture().vehicle, id: foreignVehicleId } })))).status, 404);
    assert.equal((await owner.call('POST', path(), upload(capture({ jobId: otherJobId })))).status, 400);
    await admin.query("UPDATE garage_memberships SET role = 'viewer' WHERE garage_id = $1 AND user_id = $2", [garageId, technician.userId]);
    assert.equal((await technician.call('POST', path(), request)).status, 403);
    await admin.query('DELETE FROM garage_memberships WHERE garage_id = $1 AND user_id = $2', [garageId, technician.userId]);
    assert.equal((await technician.call('POST', path(), request)).status, 404);
  });

  test('received snapshots survive later vehicle edits and never overwrite the workshop VIN', async () => {
    await admin.query("UPDATE vehicles SET model = 'Corrected after capture' WHERE garage_id = $1 AND id = $2", [garageId, vehicleId]);
    const request = upload(); const result = await owner.call('POST', path(), request); assert.equal(result.status, 201); assert.equal(result.data.session.capture.vehicle.model, 'Test car');
    const vehicle = await admin.query<{ model: string; vin: string | null }>('SELECT model, vin FROM vehicles WHERE garage_id = $1 AND id = $2', [garageId, vehicleId]);
    assert.equal(vehicle.rows[0]!.model, 'Corrected after capture'); assert.equal(vehicle.rows[0]!.vin, null);
  });

  test('capture and receipt share one transaction, so an interrupted commit retries without an orphan capture', async () => {
    const request = upload(); failing.failReceipt = true;
    const first = await owner.at(failureBase).call('POST', path(), request); assert.equal(first.status, 500);
    assert.equal((await admin.query('SELECT id FROM diagnostic_sessions WHERE id = $1', [request.capture.id])).rowCount, 0);
    assert.equal((await admin.query('SELECT operation_id FROM operation_receipts WHERE garage_id = $1 AND operation_id = $2', [garageId, request.operationId])).rowCount, 0);
    assert.equal((await owner.at(failureBase).call('POST', path(), request)).status, 201);
    assert.equal((await owner.at(failureBase).call('POST', path(), request)).data.replayed, true);
    assert.equal(unexpected.length, 1); assert.match(String(unexpected.pop()), /Injected diagnostic receipt failure/);
  });

  test('production refuses fixtures and qualification claims; isolated test option preserves source distinction', async () => {
    const request = upload(capture({ source: 'fixture' }));
    const rejected = await owner.call('POST', path(), request); assert.equal(rejected.status, 400); assert.equal(rejected.data.error?.code, 'fixture_not_allowed');
    const accepted = await owner.at(fixtureBase).call('POST', path(), request); assert.equal(accepted.status, 201); assert.equal(accepted.data.session.capture.source, 'fixture');
    const stored = await admin.query<{ source: string }>('SELECT source FROM diagnostic_sessions WHERE id = $1', [request.capture.id]); assert.equal(stored.rows[0]!.source, 'simulation');
    for (const invalid of [{ ...capture(), physicallyVerified: true }, { ...capture(), adapter: { ...capture().adapter, referenceTool: 'Invented' } }, { ...capture(), outcome: 'running', endedAt: null }, { ...capture(), queries: [] }, ...['NO DATA', 'malformed'].map(line => ({ ...capture(), queries: [{ request: '0100', capturedAt: '2026-12-14T10:00:01.000Z', lines: [line] }] })), { ...capture(), queries: [{ request: '04', capturedAt: '2026-12-14T10:00:01.000Z', lines: ['44'] }] }]) {
      const result = await owner.call('POST', path(), { operationId: randomUUID(), capture: invalid }); assert.equal(result.status, 400); assert.equal(result.data.error?.code, 'invalid_diagnostic_capture');
    }
    assert.equal((await owner.call('POST', path(), upload(), { 'X-CSRF-Token': '' })).status, 403);
    assert.equal((await owner.call('POST', path(), { padding: 'x'.repeat(301 * 1024) })).status, 413);
    assert.equal((await owner.call('POST', '/api/v1/auth/login', { padding: 'x'.repeat(17 * 1024) })).status, 413);
  });

  test('bounded pages filter vehicles and use stable, scoped cursors without claiming physical coverage', async () => {
    const ids = new Set<string>();
    for (let index = 0; index < 51; index++) {
      const item = capture({ vehicle: { ...capture().vehicle, id: secondVehicleId }, jobId: otherJobId }); ids.add(item.id);
      assert.equal((await owner.call('POST', path(), upload(item))).status, 201);
    }
    const first = await viewer.call<DiagnosticSessionPage>('GET', path() + '?vehicleId=' + secondVehicleId); assert.equal(first.status, 200); assert.equal(first.data.sessions.length, 50); assert.equal(first.data.nextCursor, first.data.sessions.at(-1)!.id);
    const second = await viewer.call<DiagnosticSessionPage>('GET', path() + '?vehicleId=' + secondVehicleId + '&cursor=' + first.data.nextCursor); assert.equal(second.status, 200); assert.equal(second.data.sessions.length, 1); assert.equal(second.data.nextCursor, null);
    assert.deepEqual(new Set([...first.data.sessions, ...second.data.sessions].map(row => row.id)), ids);
    assert.equal((await owner.call('GET', path() + '?vehicleId=' + vehicleId + '&cursor=' + first.data.nextCursor)).status, 404);
    assert.equal((await owner.call('GET', path() + '?cursor=' + randomUUID())).status, 404);
    assert.equal((await owner.call('GET', path() + '?vehicleId=' + vehicleId + '&vehicleId=' + vehicleId)).status, 400);
    assert.equal((await owner.call('GET', path() + '?qualified=true')).status, 400);
    const foreign = await owner.call<DiagnosticSessionPage>('GET', path() + '?vehicleId=' + foreignVehicleId); assert.deepEqual(foreign.data.sessions, []);
    const capabilities = await owner.call<{ diagnostics: { physicallyQualifiedConfigurations: unknown[] } }>('GET', '/api/v1/capabilities'); assert.deepEqual(capabilities.data.diagnostics.physicallyQualifiedConfigurations, []);
    assert.deepEqual(unexpected, []);
  });
});

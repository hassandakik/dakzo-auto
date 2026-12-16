import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MobileController } from '../../../mobile/src/mobile-controller.ts';
import { MobileApi } from '../../../mobile/src/mobile-api.ts';
import type { MobileCredential, MobileFetch } from '../../../mobile/src/mobile-api.ts';
import { MobileLocalStore } from '../../../mobile/src/storage/index.ts';
import type { SqliteDriver, SqlValue } from '../../../mobile/src/storage/index.ts';
import { request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WorkshopSnapshot } from '@dakzo/core';
import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import { createApiServer } from '../../src/server.ts';
import type { ApiOptions } from '../../src/server.ts';
import type { GarageSummary } from '../../src/accounts.ts';
import { csrfForSession, newToken, sessionDurationMs, tokenHash } from '../../src/security.ts';

type Payload = {
  user?: { id: string; email: string; displayName: string; locale: string } | null;
  garages?: GarageSummary[]; garage?: GarageSummary; csrfToken?: string; registrationEnabled?: boolean;
  accessToken?: string; tokenType?: string; expiresAt?: string;
  error?: { code: string; message: string }; token?: string; id?: string; version?: number; replayed?: boolean;
  events?: Array<{ action: string; details: Record<string, unknown> }>; ok?: boolean;
};
type Options = { bearer?: string | null; cookie?: string | null; csrf?: string | null; origin?: string | null; headers?: Record<string, string>; remember?: boolean };
const origin = 'http://localhost:5173';
const now = new Date();
const suffix = randomUUID().replaceAll('-', '');
const password = `Native fixture only ${newToken()}`;
const emailFor = (name: string) => `${name}.${suffix}@example.invalid`;

class Client {
  readonly base: string;
  readonly native: boolean;
  token: string | undefined;
  cookie: string | undefined;
  csrf: string | undefined;
  userId: string | undefined;
  constructor(base: string, native = true) { this.base = base; this.native = native; }
  async call(method: string, path: string, body?: unknown, options: Options = {}) {
    const headers: Record<string, string> = {};
    const bearer = options.bearer === null ? undefined : options.bearer ?? (this.native ? this.token : undefined);
    const cookie = options.cookie === null ? undefined : options.cookie ?? (this.native ? undefined : this.cookie);
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (cookie) headers.Cookie = cookie;
    if (options.origin !== null && (options.origin || !this.native && method !== 'GET')) headers.Origin = options.origin ?? origin;
    if (method !== 'GET' && options.csrf !== null && (options.csrf ?? this.csrf)) headers['X-CSRF-Token'] = (options.csrf ?? this.csrf)!;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    Object.assign(headers, options.headers);
    const response = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const payload = await response.json() as Payload;
    if (response.ok && options.remember !== false) {
      const cookieHeader = response.headers.get('set-cookie');
      if (cookieHeader) this.cookie = cookieHeader.split(';')[0];
      if (payload.accessToken) this.token = payload.accessToken;
      if (Object.hasOwn(payload, 'user')) { this.csrf = payload.csrfToken; this.userId = payload.user?.id; }
    }
    return { response, payload };
  }
}

describe('native accounts retain independent protected sessions', { concurrency: false, timeout: 120000 }, () => {
  let admin: Database;
  let runtime: Database;
  let base: string;
  let closedBase: string;
  let owner: Client;
  let web: Client;
  let outsider: Client;
  let staff: Client;
  let garageId: string;
  let vehicleId: string;
  const role = `dakzo_native_${suffix.slice(0, 16)}`;
  const servers: Server[] = [];
  const unexpected: unknown[] = [];
  let roleCreated = false;

  async function start(overrides: ApiOptions = {}) {
    const server = createApiServer({ database: runtime, allowedOrigins: [origin], registrationEnabled: true,
      now: () => now, rateLimit: { ipLimit: 250, emailLimit: 100 }, onUnexpectedError: error => unexpected.push(error), ...overrides });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const route = (name: string) => `/api/v1/mobile/auth/${name}`;
  const workshop = () => `/api/v1/garages/${garageId}/workshop`;
  const registerBody = (name: string) => ({ email: emailFor(name), password, displayName: `Fictional ${name}`, garageName: `Fictional native ${name}`, locale: 'en' });

  before(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url) throw new Error('TEST_DATABASE_URL must identify a disposable PostgreSQL test database.');
    admin = new Database(url);
    await runMigrations(admin);
    const rolePassword = newToken();
    const statement = await admin.query<{ statement: string }>("SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', $1::text, $2::text) AS statement", [role, rolePassword]);
    await admin.query(statement.rows[0]!.statement);
    roleCreated = true;
    await grantRuntimePrivileges(admin, role);
    const runtimeUrl = new URL(url); runtimeUrl.username = role; runtimeUrl.password = rolePassword;
    runtime = new Database(runtimeUrl.href);
    await runtime.assertRuntimeRole();
    base = await start(); closedBase = await start({ registrationEnabled: false });
    owner = new Client(base); web = new Client(base, false); outsider = new Client(base);
  });

  after(async () => {
    for (const server of servers) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await runtime?.close();
    if (admin) {
      try {
        const users = await admin.query<{ id: string }>('SELECT id FROM public.users WHERE email LIKE $1', [`%.${suffix}@example.invalid`]);
        const ids = users.rows.map(row => row.id);
        if (ids.length) {
          await admin.query('DELETE FROM public.garages WHERE id IN (SELECT garage_id FROM public.garage_memberships WHERE user_id = ANY($1::uuid[]))', [ids]);
          await admin.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [ids]);
        }
        if (roleCreated) await admin.transaction(async client => {
          await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
          await client.query(`DROP OWNED BY "${role}"`);
          await client.query(`DROP ROLE "${role}"`);
        });
      } finally { await admin.close(); }
    }
  });

  test('offline customer and vehicle-note drafts replay once and remain garage-scoped', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dakzo-api-offline-'));
    let credential: MobileCredential | null = null;
    let offline = false;
    const requests: string[] = [];
    let loseReceipt = true;
    const fetcher: MobileFetch = async (url, options) => {
      if (offline) throw new Error('Synthetic device disconnected');
      const result = await fetch(url, options);
      const pathname = new URL(url).pathname;
      if ((options.method === 'POST' && pathname.endsWith('/workshop/customers')) ||
        (options.method === 'PATCH' && /\/workshop\/vehicles\/[a-f0-9-]+$/.test(pathname))) {
        requests.push(options.body!);
        if (result.ok && loseReceipt) {
          loseReceipt = false;
          await result.arrayBuffer();
          throw new Error('Synthetic interruption after real commit');
        }
      }
      return result;
    };
    const createController = () => new MobileController({
      allowDevelopmentHttp: true, now: () => now.getTime(),
      apiFactory: address => new MobileApi(address, fetcher, () => now.getTime(), true),
      vault: {
        async readPreferences() { return { origin: base, locale: 'en' }; },
        async savePreferences() {},
        async readCredential() { return credential; },
        async saveCredential(value) { credential = value; },
        async removeCredential() { credential = null; },
      },
      stores: {
        async open(identity) {
          const scope = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
          const sqlite = new DatabaseSync(join(directory, scope + '.db'));
          const driver: SqliteDriver = {
            exec: async sql => { sqlite.exec(sql); },
            run: async (sql, params = []) => {
              const result = sqlite.prepare(sql).run(...params);
              return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
            },
            all: async <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => sqlite.prepare(sql).all(...params) as T[],
            close: async () => { sqlite.close(); },
          };
          const store = new MobileLocalStore(identity, driver, { now: () => now, randomUUID });
          await store.initialize();
          return store;
        },
        async forget() {},
      },
    });
    const controller = createController();
    const resumed = createController();
    const observer = new Client(base);
    const foreign = new Client(base);
    try {
      const registration = registerBody('offline-sync');
      await controller.start();
      await controller.register({ ...registration, locale: 'en' });
      const scopedGarage = controller.getState().selectedGarageId!;
      assert(scopedGarage);
      assert.equal((await observer.call('POST', route('login'), { email: registration.email, password })).response.status, 200);
      const foreignRegistration = await foreign.call('POST', route('register'), registerBody('offline-foreign'));
      assert.equal(foreignRegistration.response.status, 201);
      offline = true;
      await controller.refresh();
      const draft = await controller.saveDraft({ garageId: scopedGarage, entity: 'customers', kind: 'create', values: { displayName: 'Fictional reconnect customer' } });
      await controller.queueAutomaticDraft(draft.id);
      await controller.dispose();
      await resumed.start();
      assert.equal(resumed.getState().phase, 'offline');
      assert.equal(resumed.getState().drafts.find(item => item.id === draft.id)?.state, 'ready');
      offline = false;
      await resumed.syncPendingDraft();
      assert.equal(resumed.getState().drafts.find(item => item.id === draft.id)?.state, 'uncertain');
      const path = `/api/v1/garages/${scopedGarage}/workshop/customers`;
      const denied = await foreign.call('POST', path, JSON.parse(requests[0]!));
      assert([403, 404].includes(denied.response.status), String(denied.response.status));
      await resumed.syncPendingDraft();
      assert.equal(resumed.getState().drafts.find(item => item.id === draft.id)?.state, 'applied');
      assert.equal(resumed.getState().drafts.find(item => item.id === draft.id)?.result?.replayed, true);
      assert.deepEqual(requests, [requests[0], requests[0]]);
      const verified = await observer.call('GET', `/api/v1/garages/${scopedGarage}/workshop`);
      assert.equal(verified.response.status, 200);
      const snapshot = verified.payload as unknown as WorkshopSnapshot;
      assert.equal(snapshot.customers.filter(row => row.displayName === 'Fictional reconnect customer').length, 1);
      assert.equal(snapshot.history.events.filter(event => event.action === 'customers.created').length, 1);
      const vehiclesPath = `/api/v1/garages/${scopedGarage}/workshop/vehicles`;
      const customer = snapshot.customers.find(row => row.displayName === 'Fictional reconnect customer')!;
      const added = await observer.call('POST', vehiclesPath, {
        operationId: randomUUID(), customerId: customer.id, make: 'Synthetic', model: 'Fixture', modelYear: 2020,
      });
      assert.equal(added.response.status, 201);
      await resumed.refresh();
      const vehicle = resumed.getState().snapshot!.vehicles[0]!;
      offline = true;
      await resumed.refresh();
      const note = await resumed.saveDraft({ garageId: scopedGarage, entity: 'vehicles', kind: 'update',
        recordId: vehicle.id, baseVersion: vehicle.version, values: { notes: 'Local note only' } });
      await resumed.queueAutomaticDraft(note.id);
      loseReceipt = true; requests.length = 0; offline = false;
      await resumed.syncPendingDraft();
      assert.equal(resumed.getState().drafts.find(item => item.id === note.id)?.state, 'uncertain');
      const attempted = JSON.parse(requests[0]!);
      assert.deepEqual(Object.keys(attempted).sort(), ['notes', 'operationId', 'version']);
      assert.equal(attempted.version, vehicle.version);
      const deniedNote = await foreign.call('PATCH', `${vehiclesPath}/${vehicle.id}`, attempted);
      assert([403, 404].includes(deniedNote.response.status));
      await resumed.syncPendingDraft();
      assert.equal(resumed.getState().drafts.find(item => item.id === note.id)?.result?.replayed, true);
      assert.equal(requests.length, 2);
      assert.equal(requests[0], requests[1]);
      const updated = resumed.getState().snapshot!.vehicles[0]!;
      assert.equal(updated.notes, 'Local note only');
      assert.equal(updated.version, vehicle.version + 1);
      assert.equal(updated.make, vehicle.make);
      assert.equal(updated.customerId, vehicle.customerId);
      assert.equal(resumed.getState().snapshot!.history.events.filter(event => event.action === 'vehicles.updated').length, 1);
      offline = true; await resumed.refresh();
      const stale = await resumed.saveDraft({ garageId: scopedGarage, entity: 'vehicles', kind: 'update',
        recordId: vehicle.id, baseVersion: updated.version, values: { notes: 'Retain this draft' } });
      await resumed.queueAutomaticDraft(stale.id);
      const edit = await observer.call('PATCH', `${vehiclesPath}/${vehicle.id}`, {
        operationId: randomUUID(), version: updated.version, notes: 'Newer server note',
      });
      assert.equal(edit.response.status, 200);
      offline = false; requests.length = 0;
      await resumed.syncPendingDraft();
      const conflict = resumed.getState().drafts.find(item => item.id === stale.id)!;
      assert.equal(conflict.state, 'conflict');
      assert.equal(conflict.values.notes, 'Retain this draft');
      assert.equal(resumed.getState().snapshot!.vehicles[0]!.notes, 'Newer server note');
      assert.equal(requests.length, 0);

    } finally {
      await controller.dispose();
      await resumed.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('anonymous native discovery exposes registration configuration without issuing credentials', async () => {
    const open = await owner.call('GET', route('session'));
    assert.equal(open.response.status, 200);
    assert.deepEqual(open.payload, { user: null, garages: [], registrationEnabled: true });
    assert.equal(open.response.headers.get('set-cookie'), null);
    assert.equal(open.response.headers.get('access-control-allow-origin'), null);
    const closed = await new Client(closedBase).call('GET', route('session'));
    assert.equal(closed.payload.registrationEnabled, false);
    assert.equal(closed.payload.accessToken, undefined);
  });

  test('native registration persists a hashed bearer session with the unchanged eight-hour expiry', async () => {
    const { response, payload } = await owner.call('POST', route('register'), registerBody('owner'));
    assert.equal(response.status, 201, JSON.stringify(payload));
    assert.equal(response.headers.get('set-cookie'), null);
    assert.match(payload.accessToken!, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(payload.tokenType, 'Bearer');
    assert.equal(payload.csrfToken, csrfForSession(payload.accessToken!));
    assert.equal(payload.expiresAt, new Date(now.getTime() + sessionDurationMs).toISOString());
    garageId = payload.garages![0]!.id;
    assert.equal(payload.garages![0]!.role, 'owner');
    const stored = await admin.query<{ token_hash: string; transport: string }>('SELECT token_hash, transport FROM sessions WHERE user_id = $1', [owner.userId]);
    assert.deepEqual(stored.rows, [{ token_hash: tokenHash(payload.accessToken!), transport: 'native' }]);
    const restored = await owner.call('GET', route('session'));
    assert.equal(restored.response.status, 200);
    assert.equal(restored.payload.user!.id, owner.userId);
    assert.equal(restored.payload.accessToken, undefined);
    assert.equal(restored.payload.tokenType, undefined);
    assert.equal(restored.response.headers.get('set-cookie'), null);
  });

  test('web cookies and native bearer tokens cannot authenticate through each other’s transport', async () => {
    const webLogin = await web.call('POST', '/api/v1/auth/login', { email: emailFor('owner'), password });
    assert.equal(webLogin.response.status, 200);
    assert.equal(webLogin.payload.accessToken, undefined);
    assert.equal(webLogin.payload.tokenType, undefined);
    assert.ok(webLogin.response.headers.get('set-cookie')?.includes('HttpOnly; SameSite=Strict'));
    const nativeAsCookie = await new Client(base, false).call('GET', '/api/v1/auth/session', undefined, { cookie: `dakzo_session=${owner.token}` });
    assert.equal(nativeAsCookie.payload.user, null);
    const cookieProtected = await new Client(base, false).call('GET', '/api/v1/garages', undefined, { cookie: `dakzo_session=${owner.token}` });
    assert.equal(cookieProtected.response.status, 401);
    const webAsBearer = await new Client(base).call('GET', route('session'), undefined, { bearer: web.cookie!.split('=')[1]! });
    assert.equal(webAsBearer.payload.user, null);
    const bearerProtected = await new Client(base).call('GET', '/api/v1/garages', undefined, { bearer: web.cookie!.split('=')[1]! });
    assert.equal(bearerProtected.response.status, 401);
    const wrongEndpoint = await owner.call('GET', '/api/v1/auth/session');
    assert.equal(wrongEndpoint.response.status, 400);
    assert.equal(wrongEndpoint.payload.error?.code, 'invalid_authentication');
    const nativeCookieEndpoint = await new Client(base).call('GET', route('session'), undefined, { cookie: web.cookie });
    assert.equal(nativeCookieEndpoint.response.status, 400);
    assert.equal((await web.call('GET', '/api/v1/auth/session')).payload.user!.id, owner.userId);
  });

  test('native login rotates only the previous native session and preserves the web login', async () => {
    const oldToken = owner.token!, oldCsrf = owner.csrf!;
    const login = await owner.call('POST', route('login'), { email: emailFor('owner'), password });
    assert.equal(login.response.status, 200);
    assert.notEqual(owner.token, oldToken);
    assert.notEqual(owner.csrf, oldCsrf);
    assert.equal(login.response.headers.get('set-cookie'), null);
    const previous = await owner.call('GET', route('session'), undefined, { bearer: oldToken, remember: false });
    assert.equal(previous.payload.user, null);
    assert.equal((await owner.call('GET', '/api/v1/garages', undefined, { bearer: oldToken })).response.status, 401);
    assert.equal((await web.call('GET', '/api/v1/auth/session')).payload.user!.id, owner.userId);
    assert.equal((await admin.query('SELECT 1 FROM sessions WHERE token_hash = $1', [tokenHash(oldToken)])).rowCount, 0);
  });

  test('native writes require bound CSRF and every supplied Origin is checked including reads', async () => {
    const command = { operationId: randomUUID(), displayName: 'Fictional native customer' };
    for (const options of [{ csrf: null }, { csrf: web.csrf }, { origin: 'https://untrusted.example.invalid' }]) {
      const denied = await owner.call('POST', workshop() + '/customers', command, options);
      assert.equal(denied.response.status, 403);
    }
    for (const path of [route('session'), '/api/v1/garages', workshop()]) {
      const denied = await owner.call('GET', path, undefined, { origin: 'https://untrusted.example.invalid', remember: false });
      assert.equal(denied.response.status, 403);
      assert.equal(denied.payload.error?.code, 'origin_not_allowed');
      assert.equal(denied.response.headers.get('access-control-allow-origin'), null);
    }
    const publicDenied = await new Client(base).call('POST', route('register'), registerBody('bad-origin'), { origin: 'null' });
    assert.equal(publicDenied.response.status, 403);
    assert.equal((await admin.query('SELECT 1 FROM users WHERE email = $1', [emailFor('bad-origin')])).rowCount, 0);
    const webMissingOrigin = await new Client(base, false).call('POST', '/api/v1/auth/login', { email: emailFor('owner'), password }, { origin: null });
    assert.equal(webMissingOrigin.response.status, 403);
    const allowedRead = await owner.call('GET', route('session'), undefined, { origin });
    assert.equal(allowedRead.response.status, 200);
    const saved = await owner.call('POST', workshop() + '/customers', command);
    assert.equal(saved.response.status, 201);
    const repeated = await owner.call('POST', workshop() + '/customers', command);
    assert.equal(repeated.payload.id, saved.payload.id);
    assert.equal(repeated.payload.replayed, true);
  });

  test('ambiguous or malformed headers never fall back to a valid cookie or native session', async () => {
    const mixed = await owner.call('GET', '/api/v1/garages', undefined, { cookie: web.cookie });
    assert.equal(mixed.response.status, 400);
    for (const authorization of ['Basic not-a-bearer', 'Bearer short', `Bearer ${owner.token}, Bearer ${owner.token}`]) {
      const result = await owner.call('GET', '/api/v1/garages', undefined, { headers: { Authorization: authorization } });
      assert.equal(result.response.status, 400);
      assert.equal(result.payload.error?.code, 'invalid_authentication');
    }
    const duplicate = await new Promise<{ status: number | undefined; body: Payload }>((resolve, reject) => {
      const outgoing = httpRequest(base + '/api/v1/garages', { headers: ['Host', new URL(base).host, 'Authorization', `Bearer ${owner.token}`, 'Authorization', `Bearer ${owner.token}`] }, incoming => {
        let body = ''; incoming.setEncoding('utf8'); incoming.on('data', chunk => { body += chunk; });
        incoming.on('end', () => {
          try { resolve({ status: incoming.statusCode, body: JSON.parse(body) as Payload }); }
          catch (error) { reject(error); }
        });
        incoming.on('error', reject);
      });
      outgoing.on('error', reject); outgoing.end();
    });
    assert.equal(duplicate.status, 400);
    assert.equal(duplicate.body.error?.code, 'invalid_authentication');
  });

  test('native credentials use the same persistent garage and workshop transactions', async () => {
    const customer = await owner.call('POST', workshop() + '/customers', { operationId: randomUUID(), displayName: 'Fictional linked native customer' });
    const vehicle = await owner.call('POST', workshop() + '/vehicles', { operationId: randomUUID(), customerId: customer.payload.id, make: 'Demonstration', model: 'Fixture', modelYear: 2019 });
    assert.equal(vehicle.response.status, 201);
    vehicleId = vehicle.payload.id!;
    const job = await owner.call('POST', workshop() + '/jobs', { operationId: randomUUID(), vehicleId, notes: 'Created by native bearer' });
    assert.equal(job.response.status, 201);
    const document = await owner.call('POST', workshop() + '/invoices', { operationId: randomUUID(), jobId: job.payload.id, lines: [{ description: 'Fictional native service', quantity: 1, unitPriceCents: 2500 }] });
    assert.equal(document.response.status, 201);
    assert.equal((await owner.call('POST', workshop() + `/invoices/${document.payload.id}/issue`, { operationId: randomUUID(), version: document.payload.version })).response.status, 200);
    const payment = { operationId: randomUUID(), amountCents: 1000, method: 'cash' };
    const paid = await owner.call('POST', workshop() + `/invoices/${document.payload.id}/payments`, payment);
    const replay = await owner.call('POST', workshop() + `/invoices/${document.payload.id}/payments`, payment);
    assert.equal(paid.response.status, 200); assert.equal(replay.payload.id, paid.payload.id); assert.equal(replay.payload.replayed, true);
    const nativeRead = await owner.call('GET', workshop());
    const nativeSnapshot = nativeRead.payload as unknown as WorkshopSnapshot;
    assert.equal(nativeRead.response.status, 200);
    assert.equal(nativeSnapshot.finance!.invoices[0]!.paidCents, 1000);
    assert.equal(nativeSnapshot.finance!.invoices[0]!.balanceCents, 1500);
    assert.equal(nativeSnapshot.finance!.payments.length, 1);
    const webRead = await web.call('GET', workshop());
    assert.equal((webRead.payload as unknown as WorkshopSnapshot).jobs.find(row => row.id === job.payload.id)?.notes, 'Created by native bearer');
  });

  test('a native owner cannot read or mutate a different garage', async () => {
    const result = await outsider.call('POST', route('register'), registerBody('outsider'));
    assert.equal(result.response.status, 201);
    const otherId = result.payload.garages![0]!.id;
    assert.equal((await outsider.call('GET', workshop())).response.status, 404);
    const denied = await outsider.call('POST', workshop() + '/customers', { operationId: randomUUID(), displayName: 'Denied fictional record' });
    assert.equal(denied.response.status, 404);
    const same = await outsider.call('GET', `/api/v1/garages/${otherId}/workshop`);
    assert.equal(same.response.status, 200);
    assert.deepEqual((same.payload as unknown as WorkshopSnapshot).customers, []);
  });

  test('native invited registration works with public signup closed and invitation scope remains bound', async () => {
    const closed = new Client(closedBase);
    assert.equal((await closed.call('POST', route('register'), registerBody('closed'))).response.status, 403);
    const invite = await owner.call('POST', `/api/v1/garages/${garageId}/invitations`, { email: emailFor('staff'), role: 'technician' });
    assert.equal(invite.response.status, 201);
    staff = new Client(closedBase);
    const invitation = { garageId, token: invite.payload.token };
    const mismatch = await closed.call('POST', route('register'), { email: emailFor('other-staff'), password, displayName: 'Rejected fixture', invitation });
    assert.equal(mismatch.response.status, 403);
    assert.equal(mismatch.payload.error?.code, 'invitation_email_mismatch');
    assert.equal((await admin.query('SELECT id FROM users WHERE email = $1', [emailFor('other-staff')])).rowCount, 0);
    const joined = await staff.call('POST', route('register'), { email: emailFor('staff'), password, displayName: 'Fictional native technician', locale: 'ar', invitation });
    assert.equal(joined.response.status, 201);
    assert.equal(joined.payload.garages!.length, 1);
    assert.equal(joined.payload.garages![0]!.id, garageId);
    assert.equal(joined.payload.garages![0]!.role, 'technician');
    assert.equal(joined.payload.user!.locale, 'ar');
    assert.equal(joined.response.headers.get('set-cookie'), null);
    const reused = await closed.call('POST', route('register'), { email: emailFor('other-staff'), password, displayName: 'Rejected fixture', invitation });
    assert.equal(reused.response.status, 409);
    assert.equal(reused.payload.error?.code, 'invitation_used');
  });

  test('native session and workshop requests observe role changes and deny old operation replays', async () => {
    const initial = await staff.call('GET', workshop());
    assert.equal(initial.response.status, 200);
    assert.equal((initial.payload as unknown as WorkshopSnapshot).finance, null);
    const command = { operationId: randomUUID(), vehicleId, notes: 'Fictional technician work' };
    assert.equal((await staff.call('POST', workshop() + '/jobs', command)).response.status, 201);
    assert.equal((await owner.call('PATCH', `/api/v1/garages/${garageId}/members/${staff.userId}`, { role: 'viewer' })).response.status, 200);
    const refreshed = await staff.call('GET', route('session'));
    assert.equal(refreshed.payload.garages![0]!.role, 'viewer');
    assert.ok(!refreshed.payload.garages![0]!.permissions.includes('jobs:write'));
    assert.equal((await staff.call('POST', workshop() + '/jobs', command)).response.status, 403);
    assert.equal((await owner.call('DELETE', `/api/v1/garages/${garageId}/members/${staff.userId}`, {})).response.status, 200);
    assert.deepEqual((await staff.call('GET', route('session'))).payload.garages, []);
    assert.equal((await staff.call('GET', workshop())).response.status, 404);
  });

  test('existing native accounts can accept an invitation without cookie authentication', async () => {
    const invite = await owner.call('POST', `/api/v1/garages/${garageId}/invitations`, { email: emailFor('outsider'), role: 'viewer' });
    assert.equal(invite.response.status, 201);
    const accepted = await outsider.call('POST', '/api/v1/auth/accept-invitation', { garageId, token: invite.payload.token });
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.payload.garage!.role, 'viewer');
    const refreshed = await outsider.call('GET', route('session'));
    assert.equal(refreshed.payload.garages!.length, 2);
    assert.equal((await outsider.call('GET', workshop())).response.status, 200);
  });

  test('expired and revoked native sessions lose access without clearing an independent web session', async () => {
    const old = outsider.token!;
    await admin.query('UPDATE sessions SET expires_at = $1 WHERE token_hash = $2', [new Date(now.getTime() - 1), tokenHash(old)]);
    const expired = await outsider.call('GET', route('session'));
    assert.equal(expired.payload.user, null);
    assert.equal(expired.response.headers.get('set-cookie'), null);
    assert.equal((await outsider.call('GET', '/api/v1/garages')).response.status, 401);
    assert.equal((await outsider.call('POST', route('login'), { email: emailFor('outsider'), password })).response.status, 200);
    assert.equal((await outsider.call('POST', route('logout'), {}, { csrf: null })).response.status, 403);
    const fresh = outsider.token!;
    const loggedOut = await outsider.call('POST', route('logout'), {});
    assert.equal(loggedOut.response.status, 200);
    assert.deepEqual(loggedOut.payload, { ok: true });
    assert.equal(loggedOut.response.headers.get('set-cookie'), null);
    assert.equal((await outsider.call('GET', route('session'))).payload.user, null);
    assert.equal((await admin.query('SELECT 1 FROM sessions WHERE token_hash = $1', [tokenHash(fresh)])).rowCount, 0);
    assert.equal((await web.call('GET', '/api/v1/auth/session')).payload.user!.id, owner.userId);
  });

  test('web and native password routes share throttling and retain bounded account validation', async () => {
    const limited = await start({ rateLimit: { ipLimit: 2, emailLimit: 100 } });
    const native = new Client(limited), browser = new Client(limited, false);
    assert.equal((await native.call('POST', route('login'), { email: emailFor('missing-native'), password })).response.status, 401);
    assert.equal((await browser.call('POST', '/api/v1/auth/login', { email: emailFor('missing-web'), password })).response.status, 401);
    const third = await native.call('POST', route('login'), { email: emailFor('missing-third'), password }, { headers: { 'X-Forwarded-For': '192.0.2.22' } });
    assert.equal(third.response.status, 429);
    assert.equal(third.payload.error?.code, 'rate_limited');
    assert.ok(Number(third.response.headers.get('retry-after')) > 0);
    const badField = await new Client(base).call('POST', route('register'), { ...registerBody('injected-transport'), transport: 'web' });
    assert.equal(badField.response.status, 400);
    const tooLarge = await new Client(base).call('POST', route('login'), { email: emailFor('oversized'), password: 'x'.repeat(17 * 1024) });
    assert.equal(tooLarge.response.status, 413);
  });

  test('session discovery and retained audit never reveal bearer credentials or hashes', async () => {
    const identity = await owner.call('GET', route('session'));
    assert.equal(identity.payload.accessToken, undefined);
    assert.equal(identity.payload.tokenType, undefined);
    const audit = await owner.call('GET', `/api/v1/garages/${garageId}/audit`);
    assert.equal(audit.response.status, 200);
    const serialized = JSON.stringify(audit.payload.events);
    for (const secret of [owner.token!, owner.csrf!, web.cookie!.split('=')[1]!, password]) assert.ok(!serialized.includes(secret));
    assert.equal(/password_hash|token_hash|accessToken|csrfToken/.test(serialized), false);
    assert.deepEqual(unexpected, []);
  });
});

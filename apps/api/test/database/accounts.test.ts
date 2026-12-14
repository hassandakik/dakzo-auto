import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import { createApiServer } from '../../src/server.ts';
import type { ApiOptions } from '../../src/server.ts';
import type { GarageSummary } from '../../src/accounts.ts';
import { newToken, tokenHash } from '../../src/security.ts';

type Payload = {
  user?: { id: string; email: string; displayName: string; locale: string } | null;
  garages?: GarageSummary[]; garage?: GarageSummary; csrfToken?: string; registrationEnabled?: boolean;
  error?: { code: string; message: string }; token?: string; invitation?: { id: string; email: string; role: string; expiresAt: string };
  members?: Array<{ userId: string; email: string; displayName: string; role: string; joinedAt: string }>;
  events?: Array<{ action: string; details: Record<string, unknown> }>; ok?: boolean;
};
type RequestOptions = { origin?: string | null; csrf?: string | null; cookie?: string | null; headers?: Record<string, string> };
const origin = 'http://localhost:5173';
const runId = randomUUID().replaceAll('-', '');
const password = `Testing only ${newToken()}`;
const emailFor = (label: string) => `${label}.${runId}@example.invalid`;

class ApiClient {
  readonly base: string;
  cookie: string | undefined;
  csrf: string | undefined;
  userId: string | undefined;
  email: string | undefined;

  constructor(base: string) { this.base = base; }

  async call(method: string, path: string, body?: unknown, options: RequestOptions = {}) {
    const headers: Record<string, string> = { ...options.headers };
    if (method !== 'GET') {
      if (options.origin !== null) headers.Origin = options.origin ?? origin;
      if (options.csrf !== null && (options.csrf ?? this.csrf)) headers['X-CSRF-Token'] = (options.csrf ?? this.csrf)!;
    }
    const cookie = options.cookie === null ? undefined : options.cookie ?? this.cookie;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const payload = await response.json() as Payload;
    const nextCookie = response.headers.get('set-cookie');
    if (nextCookie) this.cookie = nextCookie.split(';')[0];
    if (Object.hasOwn(payload, 'user')) {
      this.csrf = payload.csrfToken;
      this.userId = payload.user?.id;
      this.email = payload.user?.email;
    }
    return { response, payload };
  }
}

describe('garage accounts with a real restricted PostgreSQL connection', { concurrency: false, timeout: 120000 }, () => {
  let admin: Database;
  let runtime: Database;
  let base: string;
  let closedBase: string;
  let owner: ApiClient;
  let outsider: ApiClient;
  let staff: ApiClient;
  let garageId: string;
  let outsiderGarageId: string;
  const roleName = `dakzo_api_${runId.slice(0, 16)}`;
  const servers: Server[] = [];
  const errors: unknown[] = [];

  async function start(overrides: ApiOptions = {}) {
    const server = createApiServer({
      database: runtime, allowedOrigins: [origin], registrationEnabled: true,
      rateLimit: { ipLimit: 200, emailLimit: 100 }, onUnexpectedError: error => errors.push(error), ...overrides,
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function createOwner(label: string) {
    const client = new ApiClient(base);
    const result = await client.call('POST', '/api/v1/auth/register', { email: emailFor(label), password, displayName: `Fixture ${label}`, garageName: `Fixture garage ${label}`, locale: 'en' });
    assert.equal(result.response.status, 201, JSON.stringify(result.payload));
    return { client, result };
  }

  async function invite(email: string, role = 'technician', targetGarage = garageId) {
    const result = await owner.call('POST', `/api/v1/garages/${targetGarage}/invitations`, { email, role });
    assert.equal(result.response.status, 201, JSON.stringify(result.payload));
    return { garageId: targetGarage, token: result.payload.token! };
  }

  before(async () => {
    const connectionString = process.env.TEST_DATABASE_URL;
    if (!connectionString) throw new Error('TEST_DATABASE_URL must point to an explicit disposable PostgreSQL test database.');
    admin = new Database(connectionString);
    await runMigrations(admin);
    const rolePassword = newToken();
    const sql = await admin.query<{ statement: string }>("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS statement", [roleName, rolePassword]);
    await admin.query(sql.rows[0]!.statement);
    await grantRuntimePrivileges(admin, roleName);
    const url = new URL(connectionString);
    url.username = roleName;
    url.password = rolePassword;
    runtime = new Database(url.toString());
    await runtime.assertRuntimeRole();
    base = await start();
    closedBase = await start({ registrationEnabled: false });
  });

  after(async () => {
    for (const server of servers) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (runtime) await runtime.close();
    if (admin) {
      const users = await admin.query<{ id: string }>('SELECT id FROM users WHERE email LIKE $1', [`%.${runId}@example.invalid`]);
      const ids = users.rows.map(row => row.id);
      if (ids.length) {
        await admin.query('DELETE FROM garages WHERE id IN (SELECT garage_id FROM garage_memberships WHERE user_id = ANY($1::uuid[]))', [ids]);
        await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]);
      }
      await admin.transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
        await client.query(`DROP OWNED BY "${roleName}"`);
        await client.query(`DROP ROLE "${roleName}"`);
      });
      await admin.close();
    }
  });

  test('registration persists the user, owner membership and hashed session atomically', async () => {
    const created = await createOwner('owner');
    owner = created.client;
    const { response, payload } = created.result;
    garageId = payload.garages![0]!.id;
    assert.equal(payload.garages!.length, 1);
    assert.equal(payload.garages![0]!.role, 'owner');
    assert.equal(payload.garages![0]!.currency, 'USD');
    assert.ok(payload.garages![0]!.permissions.includes('team:manage'));
    assert.equal(payload.user!.email, emailFor('owner'));
    assert.equal(payload.registrationEnabled, true);
    assert.ok(response.headers.get('set-cookie')?.includes('HttpOnly; SameSite=Strict'));
    assert.ok(owner.csrf);
    const user = await admin.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [owner.userId]);
    assert.match(user.rows[0]!.password_hash, /^scrypt\$131072\$8\$1\$/);
    assert.ok(!user.rows[0]!.password_hash.includes(password));
    const session = await admin.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE user_id = $1', [owner.userId]);
    assert.equal(session.rows[0]!.token_hash, tokenHash(owner.cookie!.split('=')[1]!));
    assert.notEqual(payload.csrfToken, owner.cookie!.split('=')[1]);
    assert.equal(Object.hasOwn(payload, 'token'), false);
    const reopened = await owner.call('GET', '/api/v1/auth/session');
    assert.equal(reopened.payload.user!.id, owner.userId);
    assert.equal(reopened.payload.garages![0]!.id, garageId);
  });

  test('duplicate registration rolls back and does not create a second garage', async () => {
    const attemptedName = `Uncreated fixture garage ${runId}`;
    const before = await admin.query<{ count: number }>('SELECT count(*)::int AS count FROM garages WHERE id = $1 OR name = $2', [garageId, attemptedName]);
    const duplicate = new ApiClient(base);
    const result = await duplicate.call('POST', '/api/v1/auth/register', { email: emailFor('owner').toUpperCase(), password, displayName: 'Duplicate fixture', garageName: attemptedName });
    assert.equal(result.response.status, 409);
    assert.equal(result.payload.error?.code, 'email_in_use');
    assert.equal(result.response.headers.get('set-cookie'), null);
    const after = await admin.query<{ count: number }>('SELECT count(*)::int AS count FROM garages WHERE id = $1 OR name = $2', [garageId, attemptedName]);
    assert.equal(after.rows[0]!.count, before.rows[0]!.count);
  });

  test('login rotates sessions and unknown email has the same failure as a wrong password', async () => {
    const wrong = new ApiClient(base);
    const known = await wrong.call('POST', '/api/v1/auth/login', { email: emailFor('owner'), password: 'Incorrect long fixture password' });
    const unknown = await wrong.call('POST', '/api/v1/auth/login', { email: emailFor('not-a-user'), password: 'Incorrect long fixture password' });
    assert.equal(known.response.status, 401);
    assert.deepEqual(known.payload, unknown.payload);
    const previousCookie = owner.cookie;
    const previousCsrf = owner.csrf;
    const loggedIn = await owner.call('POST', '/api/v1/auth/login', { email: emailFor('owner'), password });
    assert.equal(loggedIn.response.status, 200);
    assert.notEqual(owner.cookie, previousCookie);
    assert.notEqual(owner.csrf, previousCsrf);
    const oldClient = new ApiClient(base);
    const rejected = await oldClient.call('GET', '/api/v1/garages', undefined, { cookie: previousCookie });
    assert.equal(rejected.response.status, 401);
    const unrelated = await new ApiClient(base).call('GET', '/api/v1/auth/session', undefined, { cookie: 'unrelated_lax_preference=1' });
    assert.equal(unrelated.payload.user, null);
    assert.equal(unrelated.response.headers.get('set-cookie'), null);
  });

  test('public authentication validates origin and authenticated mutations require a bound CSRF token', async () => {
    const guest = new ApiClient(base);
    for (const badOrigin of [null, 'null', 'https://attacker.invalid', `${origin}.attacker.invalid`]) {
      const result = await guest.call('POST', '/api/v1/auth/login', { email: emailFor('owner'), password }, { origin: badOrigin });
      assert.equal(result.response.status, 403);
      assert.equal(result.payload.error?.code, 'origin_not_allowed');
    }
    const path = `/api/v1/garages/${garageId}`;
    for (const csrf of [null, 'bad', newToken()]) {
      const result = await owner.call('PATCH', path, { name: 'Rejected fixture change' }, { csrf });
      assert.equal(result.response.status, 403);
      assert.equal(result.payload.error?.code, 'csrf_invalid');
    }
    const crossSite = await owner.call('PATCH', path, { name: 'Rejected fixture change' }, { origin: 'https://attacker.invalid' });
    assert.equal(crossSite.payload.error?.code, 'origin_not_allowed');
    const noOriginNoCsrf = await owner.call('PATCH', path, { name: 'Rejected fixture change' }, { origin: null, csrf: null });
    assert.equal(noOriginNoCsrf.response.status, 403);
    const safeNativeClient = await owner.call('PATCH', path, { name: "Fixture O'Brien workshop" }, { origin: null });
    assert.equal(safeNativeClient.response.status, 200);
    assert.equal(safeNativeClient.payload.garage!.name, "Fixture O'Brien workshop");
  });

  test('another garage cannot enumerate or mutate this garage or its team', async () => {
    const created = await createOwner('outsider');
    outsider = created.client;
    outsiderGarageId = created.result.payload.garages![0]!.id;
    for (const [method, path, body] of [
      ['GET', `/api/v1/garages/${garageId}`, undefined],
      ['GET', `/api/v1/garages/${garageId}/members`, undefined],
      ['PATCH', `/api/v1/garages/${garageId}`, { name: 'Wrong garage' }],
      ['PATCH', `/api/v1/garages/${garageId}/members/${owner.userId}`, { role: 'viewer' }],
      ['POST', `/api/v1/garages/${garageId}/invitations`, { email: emailFor('foreign-target'), role: 'owner' }],
    ] as const) {
      const result = await outsider.call(method, path, body);
      assert.equal(result.response.status, 404);
    }
    const own = await outsider.call('GET', '/api/v1/garages');
    assert.deepEqual(own.payload.garages!.map(garage => garage.id), [outsiderGarageId]);
    assert.equal((await new ApiClient(base).call('GET', `/api/v1/garages/${garageId}`)).response.status, 401);
  });

  test('an owner invitation creates staff directly with public registration closed and enforces email binding', async () => {
    const guest = new ApiClient(closedBase);
    const state = await guest.call('GET', '/api/v1/auth/session');
    assert.equal(state.payload.registrationEnabled, false);
    const blocked = await guest.call('POST', '/api/v1/auth/register', { email: emailFor('closed'), password, displayName: 'Closed fixture', garageName: 'Closed garage' });
    assert.equal(blocked.payload.error?.code, 'registration_disabled');
    const invitation = await invite(emailFor('staff'));
    const mismatch = await guest.call('POST', '/api/v1/auth/register', { email: emailFor('wrong-staff'), password, displayName: 'Wrong fixture', invitation });
    assert.equal(mismatch.response.status, 403);
    assert.equal(mismatch.payload.error?.code, 'invitation_email_mismatch');
    assert.equal((await admin.query('SELECT id FROM users WHERE email = $1', [emailFor('wrong-staff')])).rowCount, 0);
    staff = new ApiClient(closedBase);
    const joined = await staff.call('POST', '/api/v1/auth/register', { email: emailFor('staff'), password, displayName: 'Fixture technician', locale: 'ar', invitation });
    assert.equal(joined.response.status, 201, JSON.stringify(joined.payload));
    assert.equal(joined.payload.garages!.length, 1);
    assert.equal(joined.payload.garages![0]!.id, garageId);
    assert.equal(joined.payload.garages![0]!.role, 'technician');
    assert.equal(joined.payload.user!.locale, 'ar');
    const replay = await staff.call('POST', '/api/v1/auth/accept-invitation', invitation);
    assert.equal(replay.response.status, 409);
    assert.equal(replay.payload.error?.code, 'invitation_used');
    const stored = await admin.query<{ token_hash: string }>('SELECT token_hash FROM garage_invitations WHERE garage_id = $1 AND email = $2', [garageId, emailFor('staff')]);
    assert.equal(stored.rows[0]!.token_hash, tokenHash(invitation.token));
  });

  test('staff restrictions are enforced by the API and role changes affect the next request', async () => {
    const attempts = [
      ['GET', `/api/v1/garages/${garageId}/members`, undefined],
      ['PATCH', `/api/v1/garages/${garageId}`, { name: 'Staff edit' }],
      ['POST', `/api/v1/garages/${garageId}/invitations`, { email: emailFor('staff-target'), role: 'owner' }],
      ['PATCH', `/api/v1/garages/${garageId}/members/${staff.userId}`, { role: 'owner' }],
    ] as const;
    for (const [method, path, body] of attempts) {
      const result = await staff.call(method, path, body);
      assert.equal(result.response.status, 403);
      assert.equal(result.payload.error?.code, 'permission_denied');
    }
    const changed = await owner.call('PATCH', `/api/v1/garages/${garageId}/members/${staff.userId}`, { role: 'manager' });
    assert.equal(changed.response.status, 200);
    const manager = await staff.call('GET', '/api/v1/auth/session');
    assert.equal(manager.payload.garages![0]!.role, 'manager');
    assert.ok(manager.payload.garages![0]!.permissions.includes('invoices:write'));
    assert.equal(manager.payload.garages![0]!.permissions.includes('team:manage'), false);
    const invalid = await owner.call('PATCH', `/api/v1/garages/${garageId}/members/${staff.userId}`, { role: 'superuser' });
    assert.equal(invalid.response.status, 400);
  });

  test('the final owner cannot be removed or demoted', async () => {
    const path = `/api/v1/garages/${garageId}/members/${owner.userId}`;
    for (const [method, body] of [['DELETE', undefined], ['PATCH', { role: 'manager' }]] as const) {
      const result = await owner.call(method, path, body);
      assert.equal(result.response.status, 409);
      assert.equal(result.payload.error?.code, 'last_owner');
    }
    const members = await owner.call('GET', `/api/v1/garages/${garageId}/members`);
    assert.equal(members.payload.members!.filter(member => member.role === 'owner').length, 1);
  });

  test('existing accounts accept invitations once and removed membership loses access immediately', async () => {
    const invitation = await invite(emailFor('outsider'), 'viewer');
    const accepted = await outsider.call('POST', '/api/v1/auth/accept-invitation', invitation);
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.payload.garage!.role, 'viewer');
    assert.equal((await outsider.call('POST', '/api/v1/auth/accept-invitation', invitation)).payload.error?.code, 'invitation_used');
    assert.equal((await owner.call('DELETE', `/api/v1/garages/${garageId}/members/${outsider.userId}`)).response.status, 200);
    assert.equal((await outsider.call('GET', `/api/v1/garages/${garageId}`)).response.status, 404);
    assert.equal((await outsider.call('GET', `/api/v1/garages/${outsiderGarageId}`)).response.status, 200);
  });

  test('concurrent owner demotions cannot leave a garage without an owner', async () => {
    const created = await owner.call('POST', '/api/v1/garages', { name: 'Concurrent owner fixture' });
    const id = created.payload.garage!.id;
    const invitation = await invite(emailFor('outsider'), 'owner', id);
    assert.equal((await outsider.call('POST', '/api/v1/auth/accept-invitation', invitation)).response.status, 200);
    const results = await Promise.all([
      owner.call('PATCH', `/api/v1/garages/${id}/members/${owner.userId}`, { role: 'viewer' }),
      outsider.call('PATCH', `/api/v1/garages/${id}/members/${outsider.userId}`, { role: 'viewer' }),
    ]);
    assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
    const remaining = await admin.query<{ count: number }>("SELECT count(*)::int AS count FROM garage_memberships WHERE garage_id = $1 AND role = 'owner'", [id]);
    assert.equal(remaining.rows[0]!.count, 1);
  });

  test('expired and replaced invitations cannot grant membership', async () => {
    for (const target of [garageId, randomUUID()]) {
      const invalid = await outsider.call('POST', '/api/v1/auth/accept-invitation', { garageId: target, token: newToken() });
      assert.equal(invalid.response.status, 400);
      assert.equal(invalid.payload.error?.code, 'invalid_invitation');
    }
    const expired = await invite(emailFor('outsider'), 'viewer');
    await admin.query("UPDATE garage_invitations SET expires_at = clock_timestamp() - interval '1 minute' WHERE token_hash = $1", [tokenHash(expired.token)]);
    const rejected = await outsider.call('POST', '/api/v1/auth/accept-invitation', expired);
    assert.equal(rejected.response.status, 410);
    assert.equal(rejected.payload.error?.code, 'invitation_expired');
    const first = await invite(emailFor('outsider'), 'viewer');
    const replacement = await invite(emailFor('outsider'), 'technician');
    assert.equal((await outsider.call('POST', '/api/v1/auth/accept-invitation', first)).payload.error?.code, 'invalid_invitation');
    const accepted = await outsider.call('POST', '/api/v1/auth/accept-invitation', replacement);
    assert.equal(accepted.payload.garage!.role, 'technician');
  });

  test('logout and session expiry invalidate server-side access', async () => {
    const oldCookie = outsider.cookie;
    assert.equal((await outsider.call('POST', '/api/v1/auth/logout')).response.status, 200);
    assert.equal((await outsider.call('GET', '/api/v1/garages', undefined, { cookie: oldCookie })).response.status, 401);
    const loggedIn = await outsider.call('POST', '/api/v1/auth/login', { email: emailFor('outsider'), password });
    assert.equal(loggedIn.response.status, 200);
    await admin.query("UPDATE sessions SET expires_at = clock_timestamp() - interval '1 minute' WHERE token_hash = $1", [tokenHash(outsider.cookie!.split('=')[1]!)]);
    const expired = await outsider.call('GET', '/api/v1/auth/session');
    assert.equal(expired.payload.user, null);
    assert.equal(expired.payload.csrfToken, undefined);
    assert.ok(expired.response.headers.get('set-cookie')?.includes('Max-Age=0'));
  });

  test('JSON requests are bounded and invalid payloads produce controlled errors', async () => {
    const request = async (content: string, contentType: string) => {
      const response = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': contentType }, body: content });
      return { response, payload: await response.json() as Payload };
    };
    assert.equal((await request('{}', 'text/plain')).response.status, 415);
    assert.equal((await request('{broken', 'application/json')).payload.error?.code, 'invalid_json');
    assert.equal((await request('[]', 'application/json')).payload.error?.code, 'invalid_input');
    assert.equal((await request(JSON.stringify({ email: emailFor('owner'), password, role: 'owner' }), 'application/json')).payload.error?.code, 'invalid_input');
    const large = await request(JSON.stringify({ value: 'x'.repeat(17000) }), 'application/json');
    assert.equal(large.response.status, 413);
    assert.equal(large.payload.error?.code, 'body_too_large');
  });

  test('auth throttling uses the socket address rather than a spoofed forwarding header', async () => {
    const limited = new ApiClient(await start({ rateLimit: { ipLimit: 2, emailLimit: 100 } }));
    for (let index = 0; index < 2; index += 1) {
      const result = await limited.call('POST', '/api/v1/auth/login', { email: emailFor(`rate-${index}`), password }, { headers: { 'X-Forwarded-For': `192.0.2.${index + 1}` } });
      assert.equal(result.response.status, 401);
    }
    const third = await limited.call('POST', '/api/v1/auth/login', { email: emailFor('rate-third'), password }, { headers: { 'X-Forwarded-For': '192.0.2.250' } });
    assert.equal(third.response.status, 429);
    assert.equal(third.payload.error?.code, 'rate_limited');
    assert.ok(Number(third.response.headers.get('retry-after')) > 0);
  });

  test('administrative database connections fail closed for account routes', async () => {
    const unsafe = new ApiClient(await start({ database: admin }));
    const result = await unsafe.call('GET', '/api/v1/auth/session');
    assert.equal(result.response.status, 503);
    assert.equal(result.payload.error?.code, 'database_unavailable');
  });

  test('owner audit records contain actions but never passwords, raw tokens or private hashes', async () => {
    const result = await owner.call('GET', `/api/v1/garages/${garageId}/audit`);
    assert.equal(result.response.status, 200);
    assert.ok(result.payload.events!.some(event => event.action === 'garage.created'));
    assert.ok(result.payload.events!.some(event => event.action === 'member.role_changed'));
    const serialized = JSON.stringify(result.payload.events);
    for (const secret of [password, owner.cookie!.split('=')[1]!, owner.csrf!]) assert.ok(!serialized.includes(secret));
    assert.equal(/password_hash|token_hash|csrfToken/.test(serialized), false);
    assert.deepEqual(errors, []);
  });
});

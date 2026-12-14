import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountApi, AccountApiError, parseAccountSession, parseGarageMembers } from '../src/account-client.ts';

const userId = 'c54cba81-3e6c-45df-91e8-c33719370f89';
const garageId = '18037242-b159-45cc-b18f-49f821c7d05e';
const csrfToken = 'a'.repeat(64);
const signedIn = () => ({
  user: { id: userId, email: 'owner@example.invalid', displayName: 'Example Owner', locale: 'en' },
  garages: [{ id: garageId, name: 'Example Garage', currency: 'USD', role: 'owner', permissions: ['garage:manage', 'team:manage'] }],
  csrfToken, registrationEnabled: true,
});
const rejectedResponse = (error: unknown) => error instanceof AccountApiError && error.code === 'invalid_response';

test('session validation rejects inconsistent identities, currency and missing CSRF data', () => {
  assert.equal(parseAccountSession(signedIn()).garages[0].role, 'owner');
  assert.deepEqual(parseAccountSession({ user: null, garages: [], registrationEnabled: false }), { user: null, garages: [], registrationEnabled: false });
  assert.throws(() => parseAccountSession({ ...signedIn(), user: null }), rejectedResponse);
  assert.throws(() => parseAccountSession({ ...signedIn(), csrfToken: undefined }), rejectedResponse);
  const wrongCurrency = signedIn();
  wrongCurrency.garages[0].currency = 'EUR';
  assert.throws(() => parseAccountSession(wrongCurrency), rejectedResponse);
  const duplicate = signedIn();
  duplicate.garages.push({ ...duplicate.garages[0] });
  assert.throws(() => parseAccountSession(duplicate), rejectedResponse);
});

test('mutations send the session CSRF value and same-origin cookies without exposing authentication tokens', async () => {
  const calls: { path: string; init: RequestInit }[] = [];
  const api = new AccountApi(async (input, init) => {
    calls.push({ path: String(input), init: init ?? {} });
    return Response.json(calls.length === 1 ? signedIn() : { ok: true });
  });
  await api.login('owner@example.invalid', 'Only a fictional test password');
  await api.renameGarage(garageId, 'Renamed Example Garage');
  assert.equal(calls[0].path, '/api/v1/auth/login');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[1].path, `/api/v1/garages/${garageId}`);
  assert.equal(calls[1].init.method, 'PATCH');
  const headers = new Headers(calls[1].init.headers);
  assert.equal(headers.get('X-CSRF-Token'), csrfToken);
  assert.equal(headers.get('Authorization'), null);
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { name: 'Renamed Example Garage' });
});

test('direct invited registration sends the invitation without creating an unrelated garage', async () => {
  let captured: unknown;
  const api = new AccountApi(async (_input, init) => {
    captured = JSON.parse(String(init?.body));
    return Response.json(signedIn());
  });
  await api.register({ email: 'invited@example.invalid', password: 'Only a fictional test password', displayName: 'Example Technician', locale: 'fr', invitation: { garageId, token: 'b'.repeat(43) } });
  assert.deepEqual(captured, { email: 'invited@example.invalid', password: 'Only a fictional test password', displayName: 'Example Technician', locale: 'fr', invitation: { garageId, token: 'b'.repeat(43) } });
  assert.equal(Object.hasOwn(captured as object, 'garageName'), false);
});

test('API failures preserve stable codes while discarding raw internal error messages', async () => {
  const api = new AccountApi(async () => Response.json({ error: { code: 'permission_denied', message: 'Internal database information must not enter the UI' } }, { status: 403 }));
  await assert.rejects(api.members(garageId), error => {
    assert.ok(error instanceof AccountApiError);
    assert.equal(error.code, 'permission_denied');
    assert.equal(error.status, 403);
    assert.equal(error.message, 'permission_denied');
    return true;
  });
});

test('connection failures and malformed team records never become successful account data', async () => {
  const offline = new AccountApi(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(offline.session(), error => error instanceof AccountApiError && error.code === 'network_error');
  assert.throws(() => parseGarageMembers({ members: [{ userId, email: 'owner@example.invalid', displayName: 'Example Owner', role: 'owner', joinedAt: 'invalid-date' }] }), rejectedResponse);
});

test('logout clears the in-memory CSRF value only after the server confirms logout', async () => {
  const headers: Headers[] = [];
  let call = 0;
  const api = new AccountApi(async (_input, init) => {
    call++;
    headers.push(new Headers(init?.headers));
    if (call === 1) return Response.json(signedIn());
    if (call === 2) return Response.json({ error: { code: 'database_unavailable' } }, { status: 503 });
    return Response.json({ ok: true });
  });
  await api.session();
  await assert.rejects(api.logout(), error => error instanceof AccountApiError && error.status === 503);
  await api.logout();
  assert.equal(headers[2].get('X-CSRF-Token'), csrfToken);
  await api.createGarage('Example');
  assert.equal(headers[3].get('X-CSRF-Token'), null);
});

const supersededSession = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

test('a delayed session read cannot restore the old session or CSRF after logout', async () => {
  let resolveRead!: (response: Response) => void; let sessionReads = 0; const headers: Headers[] = [];
  const delayed = new Promise<Response>(resolve => { resolveRead = resolve; });
  const api = new AccountApi(async (input, init) => {
    headers.push(new Headers(init?.headers));
    if (String(input).endsWith('/auth/session')) return ++sessionReads === 1 ? Response.json(signedIn()) : delayed;
    return Response.json({ ok: true });
  });
  await api.session(); const oldRead = api.session();
  await api.logout(); resolveRead(Response.json(signedIn()));
  await assert.rejects(oldRead, supersededSession);
  await api.createGarage('Example after logout');
  assert.equal(headers.at(-1)!.get('X-CSRF-Token'), null);
});

test('a delayed earlier session read cannot replace the user or CSRF established by login', async () => {
  let resolveRead!: (response: Response) => void; const headers: Headers[] = [];
  const delayed = new Promise<Response>(resolve => { resolveRead = resolve; });
  const replacement = signedIn(); replacement.user.id = '41bb3249-9be9-4bcc-bf0d-53dc88874041'; replacement.csrfToken = 'b'.repeat(64);
  const api = new AccountApi(async (input, init) => {
    headers.push(new Headers(init?.headers));
    if (String(input).endsWith('/auth/session')) return delayed;
    if (String(input).endsWith('/auth/login')) return Response.json(replacement);
    return Response.json({ ok: true });
  });
  const oldRead = api.session();
  assert.equal((await api.login('replacement@example.invalid', 'Fictional test password only')).user!.id, replacement.user.id);
  resolveRead(Response.json(signedIn())); await assert.rejects(oldRead, supersededSession);
  await api.createGarage('Example for replacement account');
  assert.equal(headers.at(-1)!.get('X-CSRF-Token'), replacement.csrfToken);
});

test('a superseded session failure is cancelled instead of signing out a newer account', async () => {
  let resolveRead!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveRead = resolve; });
  const api = new AccountApi(async input => String(input).endsWith('/auth/session') ? delayed : Response.json(signedIn()));
  const oldRead = api.session(); await api.login('owner@example.invalid', 'Fictional test password only');
  resolveRead(Response.json({ error: { code: 'authentication_required' } }, { status: 401 }));
  await assert.rejects(oldRead, supersededSession);
});

test('out-of-order membership reads cannot roll back the latest session permissions or CSRF', async () => {
  let resolveOlder!: (response: Response) => void; let read = 0; const headers: Headers[] = [];
  const delayed = new Promise<Response>(resolve => { resolveOlder = resolve; });
  const newer = signedIn(); newer.csrfToken = 'c'.repeat(64); newer.garages[0].role = 'manager';
  const api = new AccountApi(async (input, init) => {
    headers.push(new Headers(init?.headers));
    if (String(input).endsWith('/auth/session')) return ++read === 1 ? delayed : Response.json(newer);
    return Response.json({ ok: true });
  });
  const older = api.session(); assert.equal((await api.session()).garages[0].role, 'manager');
  resolveOlder(Response.json(signedIn())); await assert.rejects(older, supersededSession);
  await api.createGarage('Example after refresh'); assert.equal(headers.at(-1)!.get('X-CSRF-Token'), newer.csrfToken);
});

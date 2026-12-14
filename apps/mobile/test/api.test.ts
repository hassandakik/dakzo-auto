import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MobileApi, normalizeServerOrigin, parseMobileCredential, parseMobileSession } from '../src/mobile-api.ts';
import type { MobileCredential, MobileFetch, MobileSession } from '../src/mobile-api.ts';
import { MobileApiError } from '../src/errors.ts';

const origin = 'https://garage.example.test';
const now = Date.parse('2026-12-14T10:00:00Z');
const userId = randomUUID(), garageId = randomUUID();
const token = () => randomBytes(32).toString('base64url');
const credential = (): MobileCredential => ({ origin, userId, accessToken: token(), csrfToken: token(), expiresAt: new Date(now + 8 * 60 * 60_000).toISOString() });
const session = (key: MobileCredential): MobileSession => ({ user: { id: userId, email: 'fixture@example.test', displayName: 'Fictional Owner', locale: 'en' }, garages: [{ id: garageId, name: 'Fictional garage', currency: 'USD', role: 'owner', permissions: ['garage:read', 'customers:write'] }], csrfToken: key.csrfToken, expiresAt: key.expiresAt, registrationEnabled: true });
const response = (value: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, url: origin + '/api/v1/fixture', json: async () => structuredClone(value) });
const code = (expected: string) => (error: unknown) => error instanceof MobileApiError && error.code === expected;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test('server configuration permits HTTPS origins and explicit development local addresses only', () => {
  assert.equal(normalizeServerOrigin(' https://GARAGE.example.test:443/ '), origin);
  for (const address of ['http://garage.example.test', 'https://user:password@garage.example.test', 'https://garage.example.test/path', 'https://garage.example.test/?token=secret', 'https://garage.example.test/#token', '//garage.example.test', 'https://garage.example.test\\other', 'https://garage.example.test\n.evil.test']) assert.throws(() => normalizeServerOrigin(address));
  assert.throws(() => normalizeServerOrigin('http://127.0.0.1:4100'), code('https_required'));
  for (const host of ['localhost', '127.0.0.1', '[::1]', '10.0.2.2', '192.168.1.2', '172.16.1.2']) assert.equal(normalizeServerOrigin(`http://${host}:4100`, true), `http://${host}:4100`);
  assert.throws(() => normalizeServerOrigin('http://public.example.test', true), code('https_required'));
});

test('native requests keep credentials out of cookies and URLs and bind mutation CSRF to the bearer', async () => {
  const key = credential(); const calls: { url: string; options: Parameters<MobileFetch>[1] }[] = [];
  const fetcher: MobileFetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/session')) return response(session(key));
    return response({ id: randomUUID(), entity: 'customers', version: 1, replayed: false });
  };
  const api = new MobileApi(origin, fetcher, () => now); api.setCredential(key);
  await api.session();
  await api.mutate(garageId, { path: '/customers', method: 'POST', body: { operationId: randomUUID(), displayName: 'Fictional customer' } });
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.credentials, 'omit'); assert.equal(call.options.redirect, 'error'); assert.equal(call.options.cache, 'no-store');
    assert.equal(call.options.headers.Authorization, `Bearer ${key.accessToken}`);
    assert.equal(call.options.headers.Cookie, undefined); assert.equal(call.options.headers.Origin, undefined);
    assert.equal(call.url.includes(key.accessToken), false); assert.equal(call.options.body?.includes(key.accessToken) ?? false, false);
  }
  assert.equal(calls[0]!.options.headers['X-CSRF-Token'], undefined);
  assert.equal(calls[1]!.options.headers['X-CSRF-Token'], key.csrfToken);
});

test('registration is anonymous and login rotation uses the existing native bearer only', async () => {
  const old = credential(), next = credential(); const calls: Parameters<MobileFetch>[1][] = [];
  const api = new MobileApi(origin, async (_url, options) => { calls.push(options); return response({ ...session(next), accessToken: next.accessToken, tokenType: 'Bearer' }); }, () => now);
  api.setCredential(old);
  const registered = await api.register({ email: 'fixture@example.test', password: 'Fictional long password', displayName: 'Fictional Owner', locale: 'fr', garageName: 'Fictional Garage' });
  assert.equal(calls[0]!.headers.Authorization, undefined);
  assert.equal(registered.credential.origin, origin); assert.equal(registered.credential.accessToken, next.accessToken);
  const logged = await api.login('fixture@example.test', 'Fictional long password');
  assert.equal(calls[1]!.headers.Authorization, `Bearer ${old.accessToken}`);
  assert.equal(logged.session.user!.id, userId);
  assert.equal(api.currentCredential()!.accessToken, old.accessToken, 'The controller must persist and accept new credentials explicitly.');
});

test('stored credentials cannot cross API origins and malformed session scopes are rejected', () => {
  const key = credential(); const api = new MobileApi(origin);
  assert.throws(() => api.setCredential({ ...key, origin: 'https://other.example.test' }), code('invalid_response'));
  assert.throws(() => parseMobileCredential({ ...key, accessToken: 'short' }, origin), code('invalid_response'));
  assert.throws(() => parseMobileCredential({ ...key, offlineAccess: 3 }, origin), code('invalid_response'));
  const bound = parseMobileCredential({ ...key, offlineAccess: '[]', password: 'must-not-be-retained' }, origin);
  assert.equal(bound.offlineAccess, '[]'); assert.equal(Object.hasOwn(bound, 'password'), false);
  assert.throws(() => parseMobileSession({ user: null, garages: session(key).garages, registrationEnabled: true }), code('invalid_response'));
  const invalid = session(key); invalid.garages.push(invalid.garages[0]!);
  assert.throws(() => parseMobileSession(invalid), code('invalid_response'));
});

test('redirects and a changed response origin are rejected before parsing returned data', async () => {
  for (const change of [{ redirected: true, url: origin + '/api/v1/mobile/auth/session' }, { redirected: false, url: 'https://other.example.test/api/v1/mobile/auth/session' }]) {
    let parsed = false;
    const api = new MobileApi(origin, async () => ({ ...response(null), ...change, json: async () => { parsed = true; return null; } }));
    await assert.rejects(api.session(), code('invalid_response')); assert.equal(parsed, false);
  }
});

test('in-flight responses are ignored after credentials change or a newer session read wins', async () => {
  const key = credential(); const pending = deferred<Awaited<ReturnType<MobileFetch>>>();
  const api = new MobileApi(origin, async () => pending.promise, () => now); api.setCredential(key);
  const oldRead = api.session(); api.setCredential(null); pending.resolve(response(session(key)));
  await assert.rejects(oldRead, code('request_cancelled')); assert.equal(api.currentCredential(), null);
  const older = deferred<Awaited<ReturnType<MobileFetch>>>(); let count = 0;
  const newer = new MobileApi(origin, async () => ++count === 1 ? older.promise : response(session(key)), () => now); newer.setCredential(key);
  const first = newer.session(); await newer.session(); older.resolve(response(session(key)));
  await assert.rejects(first, code('request_cancelled'));
});

test('a session cannot silently change the credential actor and an expired credential cannot send mutations', async () => {
  const key = credential(); let calls = 0;
  const wrong = session(key); wrong.user = { ...wrong.user!, id: randomUUID() };
  const api = new MobileApi(origin, async () => { calls++; return response(wrong); }, () => now); api.setCredential(key);
  await assert.rejects(api.session(), code('invalid_response'));
  api.setCredential({ ...key, expiresAt: new Date(now).toISOString() });
  await assert.rejects(api.mutate(garageId, { path: '/customers', method: 'POST', body: { operationId: randomUUID(), displayName: 'Expired fixture' } }), code('authentication_required'));
  assert.equal(calls, 1);
});

test('API errors expose stable codes while malformed successful bodies stay uncertain', async () => {
  const denied = new MobileApi(origin, async () => response({ error: { code: 'permission_denied', message: 'Server detail must not become the error message' } }, 403));
  await assert.rejects(denied.session(), error => error instanceof MobileApiError && error.code === 'permission_denied' && error.message === 'permission_denied' && error.status === 403);
  const malformed = new MobileApi(origin, async () => ({ ...response(null), json: async () => { throw new Error('Invalid JSON'); } }));
  await assert.rejects(malformed.session(), code('invalid_response'));
  const api = new MobileApi(origin, async () => { throw new Error('Transport detail must not escape'); });
  await assert.rejects(api.session(), error => error instanceof MobileApiError && error.code === 'network_error' && !error.message.includes('Transport'));
});

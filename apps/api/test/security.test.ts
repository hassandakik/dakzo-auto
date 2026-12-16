import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { ApiError } from '../src/errors.ts';
import { hashPassword, validatePassword, verifyPassword } from '../src/passwords.ts';
import { hasPermission, isGarageRole, permissionsFor } from '../src/permissions.ts';
import type { GarageRole } from '../src/permissions.ts';
import { AuthRateLimiter } from '../src/rate-limit.ts';
import { csrfForSession, expiredSessionCookie, hasSessionCookie, newToken, normalizeAllowedOrigins, readSessionCookie, readSessionCredential, sessionCookie, tokenHash, validateCsrf, validateOrigin } from '../src/security.ts';
import { emailField, invitationField, localeField, textField, uuidField } from '../src/validation.ts';

const requestWith = (headers: Record<string, string | string[] | undefined>) => ({ headers }) as IncomingMessage;
const errorCode = (code: string) => (error: unknown) => error instanceof ApiError && error.code === code;

test('password hashes use different salts and verify the complete untrimmed password', async () => {
  const password = '  Example long passphrase for a test  ';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.match(first, /^scrypt\$131072\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword(password.trim(), first), false);
  assert.equal(await verifyPassword('An incorrect test password', first), false);
  assert.equal(await verifyPassword(password, undefined), false);
  assert.equal(await verifyPassword(password, 'scrypt$999999999$8$1$invalid$hash'), false);
});

test('password validation permits Unicode and rejects unbounded input', () => {
  assert.doesNotThrow(() => validatePassword('كلمة مرور طويلة للاختبار'));
  assert.doesNotThrow(() => validatePassword('🔧'.repeat(15)));
  assert.doesNotThrow(() => validatePassword('x'.repeat(128)));
  for (const invalid of ['short', 'x'.repeat(129), null, 12345]) assert.throws(() => validatePassword(invalid), errorCode('invalid_input'));
});

test('roles grant operational and finance capabilities without granting team control to staff', () => {
  assert.equal(hasPermission('owner', 'team:manage'), true);
  assert.equal(hasPermission('manager', 'invoices:write'), true);
  assert.equal(hasPermission('manager', 'team:manage'), false);
  assert.equal(hasPermission('manager', 'garage:manage'), false);
  assert.equal(hasPermission('technician', 'jobs:write'), true);
  assert.equal(hasPermission('technician', 'diagnostics:run'), true);
  assert.equal(hasPermission('technician', 'invoices:read'), false);
  assert.equal(hasPermission('viewer', 'jobs:read'), true);
  assert.equal(hasPermission('viewer', 'jobs:write'), false);
  assert.equal(hasPermission('__proto__' as GarageRole, 'team:manage'), false);
  assert.deepEqual(permissionsFor('invalid' as GarageRole), []);
  assert.equal(isGarageRole('admin'), false);
  const permissions = permissionsFor('viewer');
  permissions.push('team:manage');
  assert.equal(hasPermission('viewer', 'team:manage'), false);
});

test('session cookies are opaque and reject malformed or duplicate token values', () => {
  const token = newToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(tokenHash(token), /^[a-f0-9]{64}$/);
  const cookie = sessionCookie(token, true);
  for (const flag of ['Path=/api', 'HttpOnly', 'SameSite=Strict', 'Max-Age=28800', 'Secure']) assert.ok(cookie.includes(flag));
  assert.equal(sessionCookie(token, false).includes('; Secure'), false);
  assert.ok(expiredSessionCookie(true).includes('Max-Age=0'));
  assert.equal(readSessionCookie(requestWith({ cookie: `theme=dark; dakzo_session=${token}` })), token);
  assert.equal(readSessionCookie(requestWith({ cookie: `dakzo_session=${token}; dakzo_session=${newToken()}` })), null);
  assert.equal(readSessionCookie(requestWith({ cookie: 'dakzo_session=short' })), null);
  assert.equal(hasSessionCookie(requestWith({ cookie: 'theme=dark; language=en' })), false);
  assert.equal(hasSessionCookie(requestWith({ cookie: 'dakzo_session=malformed' })), true);
});

test('native bearer credentials stay separate from ambient browser cookies', () => {
  const token = newToken();
  assert.deepEqual(readSessionCredential(requestWith({ authorization: `Bearer ${token}` })), { token, transport: 'native' });
  assert.deepEqual(readSessionCredential(requestWith({ authorization: `bearer ${token}` }), 'native'), { token, transport: 'native' });
  assert.deepEqual(readSessionCredential(requestWith({ cookie: `dakzo_session=${token}` }), 'web'), { token, transport: 'web' });
  assert.deepEqual(readSessionCredential(requestWith({}), 'native'), { token: null, transport: 'native' });
  assert.deepEqual(readSessionCredential(requestWith({})), { token: null, transport: 'web' });
  assert.throws(() => readSessionCredential(requestWith({ cookie: `dakzo_session=${token}` }), 'native'), errorCode('invalid_authentication'));
  assert.throws(() => readSessionCredential(requestWith({ authorization: `Bearer ${token}` }), 'web'), errorCode('invalid_authentication'));
  assert.throws(() => readSessionCredential(requestWith({ authorization: `Bearer ${token}`, cookie: 'dakzo_session=malformed' })), errorCode('invalid_authentication'));
});

test('ambiguous or malformed authorization is rejected instead of falling back to a cookie', () => {
  const token = newToken();
  for (const authorization of ['', 'Basic credentials', 'Bearer short', `Bearer  ${token}`, `Bearer ${token}, Bearer ${newToken()}`, [`Bearer ${token}`, `Bearer ${newToken()}`]]) {
    assert.throws(() => readSessionCredential(requestWith({ authorization })), errorCode('invalid_authentication'));
  }
  const duplicate = requestWith({ authorization: `Bearer ${token}` });
  duplicate.rawHeaders = ['Authorization', `Bearer ${token}`, 'aUtHoRiZaTiOn', `Bearer ${newToken()}`];
  assert.throws(() => readSessionCredential(duplicate), errorCode('invalid_authentication'));
});

test('CSRF tokens are session-bound and origins require an exact configured match', () => {
  const token = newToken();
  const csrf = csrfForSession(token);
  assert.notEqual(csrf, token);
  assert.doesNotThrow(() => validateCsrf(requestWith({ 'x-csrf-token': csrf }), token));
  assert.throws(() => validateCsrf(requestWith({ 'x-csrf-token': csrf }), newToken()), errorCode('csrf_invalid'));
  for (const invalid of [undefined, 'x', ['first', 'second']]) assert.throws(() => validateCsrf(requestWith({ 'x-csrf-token': invalid }), token), errorCode('csrf_invalid'));
  const origins = normalizeAllowedOrigins(['http://localhost:5173']);
  assert.doesNotThrow(() => validateOrigin(requestWith({ origin: 'http://localhost:5173' }), origins, true));
  for (const origin of [undefined, 'null', 'https://localhost:5173', 'http://localhost:5173.evil.example', 'http://localhost:5173/']) {
    assert.throws(() => validateOrigin(requestWith({ origin }), origins, true), errorCode('origin_not_allowed'));
  }
  assert.throws(() => normalizeAllowedOrigins(['http://localhost:5173/path']));
  assert.throws(() => normalizeAllowedOrigins(['http://localhost:5173'], true));
  assert.throws(() => normalizeAllowedOrigins(['https://user:password@example.invalid']));
});

test('authentication throttling applies across both IP and email and resets after its window', () => {
  let now = 0;
  const limiter = new AuthRateLimiter({ ipLimit: 3, emailLimit: 2, windowMs: 1000, now: () => now });
  limiter.consume('one', 'name@example.invalid');
  limiter.consume('two', 'NAME@example.invalid');
  assert.throws(() => limiter.consume('three', 'name@example.invalid'), errorCode('rate_limited'));
  limiter.consume('one', 'second@example.invalid');
  limiter.consume('one', 'third@example.invalid');
  assert.throws(() => limiter.consume('one', 'fourth@example.invalid'), errorCode('rate_limited'));
  now = 1001;
  assert.doesNotThrow(() => limiter.consume('one', 'name@example.invalid'));
});

test('bounded limiter storage fails closed instead of evicting active protections', () => {
  const limiter = new AuthRateLimiter({ maxKeys: 2 });
  limiter.consume('one', 'name@example.invalid');
  assert.throws(() => limiter.consume('two', 'different@example.invalid'), errorCode('rate_limited'));
  assert.throws(() => new AuthRateLimiter({ ipLimit: 0 }));
});

test('account input validation normalizes email and preserves explicit locale and invite scope', () => {
  assert.equal(emailField(' Person@Example.Invalid '), 'person@example.invalid');
  assert.equal(textField(' Garage ', 'Garage'), 'Garage');
  assert.equal(localeField('ar'), 'ar');
  assert.equal(localeField(undefined), 'en');
  assert.throws(() => emailField('missing-at.example.invalid'), errorCode('invalid_input'));
  assert.throws(() => localeField('de'), errorCode('invalid_input'));
  assert.throws(() => uuidField('1 OR 1=1'), errorCode('invalid_input'));
  assert.throws(() => textField('bad\nname', 'Name'), errorCode('invalid_input'));
  const invitation = { garageId: '31e16674-9f4a-4167-b625-4fa3f8e1903d', token: newToken() };
  assert.deepEqual(invitationField(invitation), invitation);
  assert.throws(() => invitationField({ ...invitation, role: 'owner' }), errorCode('invalid_input'));
});

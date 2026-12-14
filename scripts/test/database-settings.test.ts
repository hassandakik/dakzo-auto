import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { validateDatabaseSettings } from '../database-settings.ts';

const password = 'local-test-only-password@with#symbols';
const valid = {
  migrationUrl: 'postgresql://setup:local-test-admin-password@127.0.0.1:5432/dakzo_test',
  runtimeUrl: `postgresql://dakzo_app:${encodeURIComponent(password)}@127.0.0.1/dakzo_test`,
  role: 'dakzo_app', password,
};

test('database preparation accepts matching encoded credentials and default ports', () => {
  const result = validateDatabaseSettings(valid);
  assert.equal(result.password, password);
  assert.equal(result.role, 'dakzo_app');
  assert.equal(new URL(result.runtimeUrl).pathname, '/dakzo_test');
  assert.doesNotThrow(() => validateDatabaseSettings({ ...valid, runtimeUrl: valid.runtimeUrl + '?sslmode=verify-full' }));
});

test('connection query parameters cannot override the target, credentials or session role', () => {
  for (const query of ['host=another-host', 'port=5544', 'user=setup', 'password=another-password', 'database=another-db', 'options=-c%20role%3Dsetup', 'connectionString=postgresql%3A%2F%2Felsewhere', 'sslmode=verify-full&sslmode=disable']) {
    for (const key of ['migrationUrl', 'runtimeUrl'] as const) {
      assert.throws(() => validateDatabaseSettings({ ...valid, [key]: valid[key] + '?' + query }), /supported TLS query options/);
    }
  }
});

test('malformed database URLs fail without exposing the original credential-bearing input', () => {
  for (const url of [`invalid-${password}`, `postgresql://setup:${password}@/`, 'postgresql://setup:%ZZ@127.0.0.1/dakzo_test']) {
    try {
      validateDatabaseSettings({ ...valid, migrationUrl: url });
      assert.fail('Malformed URL was accepted');
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.match(error.message, /complete PostgreSQL URLs/);
      assert.equal(inspect(error).includes(password), false);
      assert.equal(Object.hasOwn(error, 'input'), false);
    }
  }
});

test('inconsistent targets, runtime roles and passwords are rejected before setup can mutate the database', () => {
  assert.throws(() => validateDatabaseSettings({ ...valid, runtimeUrl: valid.runtimeUrl.replace('/dakzo_test', '/another_database') }), /same database/);
  assert.throws(() => validateDatabaseSettings({ ...valid, runtimeUrl: valid.runtimeUrl.replace('127.0.0.1', 'another-host') }), /same database/);
  assert.throws(() => validateDatabaseSettings({ ...valid, role: 'another_role' }), /same database/);
  assert.throws(() => validateDatabaseSettings({ ...valid, migrationUrl: valid.runtimeUrl }), /must be separate/);
  assert.throws(() => validateDatabaseSettings({ ...valid, password: 'different-local-test-password' }), /password must match/);
});

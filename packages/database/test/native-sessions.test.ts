import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { Database, grantRuntimePrivileges, loadMigrations, runMigrations } from '../src/index.ts';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for native-session migration tests.');
const hasCode = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;

test('native-session upgrade preserves web tokens and enforces immutable transport and startup readiness', { timeout: 120000 }, async () => {
  const suffix = randomBytes(8).toString('hex');
  const name = `dakzo_native_upgrade_${suffix}`;
  const role = `dakzo_native_upgrade_${suffix}`;
  const password = randomBytes(32).toString('hex');
  const admin = new Database(connectionString);
  let legacy: Database | undefined, runtime: Database | undefined;
  let created = false, roleCreated = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(connectionString); url.pathname = `/${name}`;
    legacy = new Database(url.href);
    const migrations = await loadMigrations();
    await runMigrations(legacy, migrations.filter(value => value.version < '003'));
    const userId = randomUUID(), sessionId = randomUUID();
    const hash = randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 8 * 60 * 60 * 1000);
    await legacy.query('INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)',
      [userId, `session-upgrade-${suffix}@example.invalid`, 'Fictional legacy owner', 'fixture-only-not-a-login-password']);
    await legacy.query('INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)', [sessionId, userId, hash, expiry]);
    await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`);
    roleCreated = true;
    await grantRuntimePrivileges(legacy, role);
    url.username = role; url.password = password;
    runtime = new Database(url.href);
    await assert.rejects(runtime.assertRuntimeRole(), /Session transport protection is incomplete/);
    assert.deepEqual((await runMigrations(legacy)).applied, ['003']);
    await runtime.assertRuntimeRole();
    const retained = await runtime.query<{ id: string; token_hash: string; transport: string; expires_at: Date }>('SELECT id, token_hash, transport, expires_at FROM sessions WHERE id = $1', [sessionId]);
    assert.deepEqual(retained.rows, [{ id: sessionId, token_hash: hash, transport: 'web', expires_at: expiry }]);
    const nativeHash = randomBytes(32).toString('hex');
    const native = await runtime.query<{ id: string; transport: string }>("INSERT INTO sessions (user_id, token_hash, expires_at, transport) VALUES ($1, $2, $3, 'native') RETURNING id, transport", [userId, nativeHash, expiry]);
    assert.equal(native.rows[0]!.transport, 'native');
    await assert.rejects(runtime.query("UPDATE sessions SET transport = 'native' WHERE id = $1", [sessionId]), hasCode('23514'));
    await assert.rejects(runtime.query("INSERT INTO sessions (user_id, token_hash, expires_at, transport) VALUES ($1, $2, $3, 'unknown')", [userId, randomBytes(32).toString('hex'), expiry]), hasCode('23514'));
    assert.equal((await runtime.query('DELETE FROM sessions WHERE id = $1', [native.rows[0]!.id])).rowCount, 1);
    await legacy.query('ALTER TABLE sessions DISABLE TRIGGER sessions_transport_immutable');
    await assert.rejects(runtime.assertRuntimeRole(), /Session transport protection is incomplete/);
    await legacy.query('ALTER TABLE sessions ENABLE TRIGGER sessions_transport_immutable');
    await runtime.assertRuntimeRole();
    assert.deepEqual((await runMigrations(legacy)).applied, []);
  } finally {
    await runtime?.close(); await legacy?.close();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
    if (roleCreated) await admin.query(`DROP ROLE "${role}"`);
    await admin.close();
  }
});

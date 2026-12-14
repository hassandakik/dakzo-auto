import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { Database, grantRuntimePrivileges, loadMigrations, runMigrations } from '../src/index.ts';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) {
  throw new Error('TEST_DATABASE_URL is required for PostgreSQL integration tests. Use a disposable database and an administrator test account.');
}

const admin = new Database({ connectionString, max: 1 });
const suffix = randomBytes(8).toString('hex');
const role = `dakzo_test_${suffix}`;
const password = randomBytes(32).toString('hex');
const userId = randomUUID();
const garageA = randomUUID();
const garageB = randomUUID();
const customerA = randomUUID();
const customerB = randomUUID();
const vehicleA = randomUUID();
const vehicleB = randomUUID();
const jobA = randomUUID();
let runtime: Database | undefined;
let roleCreated = false;
let fixturesCreated = false;

function database(): Database {
  assert.ok(runtime, 'Test runtime must be initialized.');
  return runtime;
}

function hasCode(expected: string) {
  return (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === expected;
}

before(async () => {
  await runMigrations(admin);
  await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION`);
  roleCreated = true;
  await grantRuntimePrivileges(admin, role);
  const runtimeUrl = new URL(connectionString);
  runtimeUrl.username = role;
  runtimeUrl.password = password;
  runtime = new Database({ connectionString: runtimeUrl.href, max: 1 });
  await admin.transaction(async client => {
    await client.query('INSERT INTO public.users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)',
      [userId, `fixture-${suffix}@example.invalid`, 'Fixture owner', 'fixture-only-not-a-login-password']);
    await client.query('INSERT INTO public.garages (id, name) VALUES ($1, $2), ($3, $4)',
      [garageA, 'Fixture garage A', garageB, 'Fixture garage B']);
    await client.query("INSERT INTO public.garage_memberships (garage_id, user_id, role) VALUES ($1, $2, 'owner'), ($3, $2, 'owner')",
      [garageA, userId, garageB]);
  });
  fixturesCreated = true;
  for (const [garageId, customerId, vehicleId] of [[garageA, customerA, vehicleA], [garageB, customerB, vehicleB]]) {
    await runtime.withGarage(garageId!, async client => {
      await client.query('INSERT INTO public.customers (id, garage_id, display_name) VALUES ($1, $2, $3)',
        [customerId, garageId, 'Fictional customer']);
      await client.query('INSERT INTO public.vehicles (id, garage_id, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5, $6)',
        [vehicleId, garageId, customerId, 'Demonstration', 'Fixture', 2019]);
    });
  }
  await runtime.withGarage(garageA, client => client.query('INSERT INTO public.jobs (id, garage_id, vehicle_id, reference) VALUES ($1, $2, $3, $4)',
    [jobA, garageA, vehicleA, 'FIXTURE-001']));
}, { timeout: 120000 });

after(async () => {
  try {
    await runtime?.close();
    if (fixturesCreated) {
      await admin.query('DELETE FROM public.garages WHERE id = ANY($1::uuid[])', [[garageA, garageB]]);
      await admin.query('DELETE FROM public.users WHERE id = $1', [userId]);
    }
    if (roleCreated) {
      await admin.query(`DROP OWNED BY "${role}"`);
      await admin.query(`DROP ROLE "${role}"`);
    }
  } finally {
    await admin.close();
  }
});

test('migrations are repeatable and reject changes to already applied SQL', async () => {
  const repeated = await runMigrations(admin);
  assert.deepEqual(repeated.applied, []);
  assert.ok(repeated.existing.includes('001'));
  const changed = (await loadMigrations()).map(migration => ({ ...migration, sql: `${migration.sql}\n-- unexpected edit` }));
  await assert.rejects(runMigrations(admin, changed), /has changed since it was applied/);
  assert.deepEqual((await runMigrations(admin)).applied, []);
});

test('concurrent role grants and migrations share the setup lock and retain complete privileges', { timeout: 15000 }, async () => {
  const roles = [`dakzo_grant_a_${suffix}`, `dakzo_grant_b_${suffix}`];
  const applications = [...roles, `dakzo_migrate_${suffix}`];
  const created: string[] = [];
  const clients = applications.map(application_name => new Database({ connectionString, max: 1, application_name }));
  const blocker = new pg.Client({ connectionString });
  let connected = false;
  let blocked = false;
  let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
  try {
    for (const target of roles) {
      await admin.query(`CREATE ROLE "${target}" LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION`);
      created.push(target);
    }
    await blocker.connect();
    connected = true;
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock(21461, 1)');
    blocked = true;
    pending = Promise.allSettled([
      grantRuntimePrivileges(clients[0]!, roles[0]!),
      grantRuntimePrivileges(clients[1]!, roles[1]!),
      runMigrations(clients[2]!),
    ]);
    const deadline = Date.now() + 5000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const result = await admin.query<{ waiting: number }>(`
        SELECT count(*)::int AS waiting FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.classid = 21461 AND l.objid = 1
          AND NOT l.granted AND a.application_name = ANY($1::text[])
      `, [applications]);
      waiting = result.rows[0]!.waiting;
      if (waiting === 3) break;
      await pause(10);
    }
    assert.equal(waiting, 3, 'Both grants and migration must wait before changing shared schema/ACL catalogs');
    await blocker.query('COMMIT');
    blocked = false;
    const results = await pending;
    for (const result of results) assert.equal(result.status, 'fulfilled', result.status === 'rejected' ? String(result.reason) : undefined);
    for (const target of roles) {
      const runtimeUrl: URL = new URL(connectionString);
      runtimeUrl.username = target;
      runtimeUrl.password = password;
      const granted: Database = new Database(runtimeUrl.href);
      try {
        await granted.assertRuntimeRole();
        const privileges = await granted.query<{ can_read: boolean; can_write: boolean; can_change_audit: boolean; can_change_receipt: boolean }>(`
          SELECT has_table_privilege(current_user, 'public.customers', 'SELECT') AS can_read,
            has_table_privilege(current_user, 'public.customers', 'UPDATE') AS can_write,
            has_table_privilege(current_user, 'public.audit_events', 'UPDATE') AS can_change_audit,
            has_table_privilege(current_user, 'public.operation_receipts', 'DELETE') AS can_change_receipt
        `);
        assert.deepEqual(privileges.rows[0], { can_read: true, can_write: true, can_change_audit: false, can_change_receipt: false });
      } finally { await granted.close(); }
    }
  } finally {
    if (blocked) await blocker.query('ROLLBACK');
    if (connected) await blocker.end();
    await pending;
    await Promise.all(clients.map(client => client.close()));
    await admin.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
      for (const target of created) {
        await client.query(`DROP OWNED BY "${target}"`);
        await client.query(`DROP ROLE "${target}"`);
      }
    });
  }
});

test('a failed migration rolls back its schema changes and migration history', async () => {
  const table = `dakzo_rollback_${suffix}`;
  const candidates = [...await loadMigrations(), { version: '999', name: 'rollback_probe', sql: `CREATE TABLE public.${table} (id integer); SELECT 1 / 0;` }];
  await assert.rejects(runMigrations(admin, candidates), hasCode('22012'));
  const found = await admin.query<{ name: string | null }>('SELECT to_regclass($1) AS name', [`public.${table}`]);
  assert.equal(found.rows[0]!.name, null);
  assert.equal((await admin.query("SELECT version FROM public.dakzo_schema_migrations WHERE version = '999'")).rowCount, 0);
});

test('runtime guards accept the limited role and reject administrative or replication privileges', async () => {
  await database().assertRuntimeRole();
  await assert.rejects(admin.assertRuntimeRole(), /requires a limited database role/);
  const privileges = await database().query<{ can_truncate: boolean; can_change_audit: boolean }>(
    "SELECT has_table_privilege(current_user, 'public.customers', 'TRUNCATE') AS can_truncate, has_table_privilege(current_user, 'public.audit_events', 'UPDATE') AS can_change_audit",
  );
  assert.deepEqual(privileges.rows[0], { can_truncate: false, can_change_audit: false });
  await admin.query(`ALTER ROLE "${role}" REPLICATION`);
  try {
    await assert.rejects(database().assertRuntimeRole(), /without administrative or replication privileges/);
    await assert.rejects(grantRuntimePrivileges(admin, role), /separate limited PostgreSQL runtime role/);
  } finally {
    await admin.query(`ALTER ROLE "${role}" NOREPLICATION`);
  }
  await database().assertRuntimeRole();
});

test('runtime startup rejects SET ROLE escape paths even with NOINHERIT membership', async () => {
  const parent = `dakzo_parent_${suffix}`;
  await admin.query(`CREATE ROLE "${parent}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS`);
  try {
    await admin.query(`GRANT "${parent}" TO "${role}"`);
    await assert.rejects(database().assertRuntimeRole(), /other role memberships/);
    await admin.query(`REVOKE "${parent}" FROM "${role}"`);
    await database().assertRuntimeRole();
    await admin.transaction(async client => {
      await client.query(`SET LOCAL ROLE "${role}"`);
      const switched = await client.query<{ role_switched: boolean }>('SELECT current_user <> session_user AS role_switched');
      assert.equal(switched.rows[0]!.role_switched, true);
    });
  } finally {
    await admin.query(`REVOKE "${parent}" FROM "${role}"`);
    await admin.query(`DROP ROLE "${parent}"`);
  }
});

test('tenant rows require context and a garage sees only its own rows', async () => {
  assert.equal((await database().query('SELECT id FROM public.customers')).rowCount, 0);
  const scopedA = await database().withGarage(garageA, client => client.query<{ id: string }>('SELECT id FROM public.customers'));
  const scopedB = await database().withGarage(garageB, client => client.query<{ id: string }>('SELECT id FROM public.customers'));
  assert.deepEqual(scopedA.rows.map(row => row.id), [customerA]);
  assert.deepEqual(scopedB.rows.map(row => row.id), [customerB]);
  await assert.rejects(database().withGarage(garageA, client => client.query(
    'INSERT INTO public.customers (garage_id, display_name) VALUES ($1, $2)', [garageB, 'Wrong scope'],
  )), hasCode('42501'));
  await assert.rejects(database().query('INSERT INTO public.customers (garage_id, display_name) VALUES ($1, $2)',
    [garageA, 'Missing scope']), hasCode('42501'));
});

test('transaction scope is cleared on a pooled connection after commit and rollback', async () => {
  await database().withGarage(garageA, async client => {
    const value = await client.query<{ id: string }>("SELECT current_setting('dakzo.garage_id') AS id");
    assert.equal(value.rows[0]!.id, garageA);
  });
  const committed = await database().query<{ scope: string | null }>("SELECT NULLIF(current_setting('dakzo.garage_id', true), '') AS scope");
  assert.equal(committed.rows[0]!.scope, null);
  const temporaryId = randomUUID();
  await assert.rejects(database().withGarage(garageA, async client => {
    await client.query('INSERT INTO public.customers (id, garage_id, display_name) VALUES ($1, $2, $3)',
      [temporaryId, garageA, 'Must roll back']);
    throw new Error('rollback fixture');
  }), /rollback fixture/);
  const rolledBack = await database().query<{ scope: string | null }>("SELECT NULLIF(current_setting('dakzo.garage_id', true), '') AS scope");
  assert.equal(rolledBack.rows[0]!.scope, null);
  assert.equal((await database().withGarage(garageA, client => client.query('SELECT id FROM public.customers WHERE id = $1', [temporaryId]))).rowCount, 0);
});

test('an idle connection termination is reported without crashing and the next query reconnects', async () => {
  const runtimeUrl = new URL(connectionString);
  runtimeUrl.username = role;
  runtimeUrl.password = password;
  let report!: (error: Error) => void;
  let timer: ReturnType<typeof setTimeout>;
  const reported = new Promise<Error>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Expected an idle pool error notification.')), 5000);
    report = error => { clearTimeout(timer); resolve(error); };
  });
  const connection = new Database({ connectionString: runtimeUrl.href, max: 1, onIdleError: report });
  try {
    const original = await connection.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await admin.query('SELECT pg_terminate_backend($1)', [original.rows[0]!.pid]);
    const failure = await reported;
    assert.ok('code' in failure && failure.code === '57P01');
    const replacement = await connection.query<{ pid: number; scope: string | null }>(
      "SELECT pg_backend_pid() AS pid, NULLIF(current_setting('dakzo.garage_id', true), '') AS scope",
    );
    assert.notEqual(replacement.rows[0]!.pid, original.rows[0]!.pid);
    assert.equal(replacement.rows[0]!.scope, null);
    const customer = await connection.withGarage(garageA, client => client.query('SELECT id FROM public.customers WHERE id = $1', [customerA]));
    assert.equal(customer.rowCount, 1);
  } finally {
    clearTimeout(timer!);
    await connection.close();
  }
});

test('composite foreign keys reject a vehicle linked to another garage customer', async () => {
  await assert.rejects(database().withGarage(garageA, client => client.query(
    'INSERT INTO public.vehicles (garage_id, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5)',
    [garageA, customerB, 'Demonstration', 'Invalid link', 2019],
  )), hasCode('23503'));
});

test('appointment job references retain the same vehicle within a garage', async () => {
  const secondVehicle = randomUUID();
  await database().withGarage(garageA, client => client.query(
    'INSERT INTO public.vehicles (id, garage_id, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5, $6)',
    [secondVehicle, garageA, customerA, 'Demonstration', 'Second fixture', 2020],
  ));
  await assert.rejects(database().withGarage(garageA, client => client.query(
    "INSERT INTO public.appointments (garage_id, vehicle_id, job_id, starts_at, ends_at) VALUES ($1, $2, $3, now(), now() + interval '1 hour')",
    [garageA, secondVehicle, jobA],
  )), hasCode('23503'));
});

test('audit history is tenant-scoped and cannot be edited or removed by the runtime role', async () => {
  const eventId = randomUUID();
  await database().withGarage(garageA, client => client.query(
    'INSERT INTO public.audit_events (id, garage_id, actor_user_id, action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [eventId, garageA, userId, 'fixture.recorded', 'garage', garageA, JSON.stringify({ fixture: true })],
  ));
  assert.equal((await database().withGarage(garageB, client => client.query('SELECT id FROM public.audit_events WHERE id = $1', [eventId]))).rowCount, 0);
  await assert.rejects(database().withGarage(garageA, client => client.query('UPDATE public.audit_events SET details = $1 WHERE id = $2', ['{}', eventId])), hasCode('42501'));
  await assert.rejects(database().withGarage(garageA, client => client.query('DELETE FROM public.audit_events WHERE id = $1', [eventId])), hasCode('42501'));
  assert.equal((await database().withGarage(garageA, client => client.query('SELECT id FROM public.audit_events WHERE id = $1', [eventId]))).rowCount, 1);
});

test('stored currency and cents constraints reject unsupported values', async () => {
  await assert.rejects(database().withGarage(garageA, client => client.query(
    'INSERT INTO public.parts (garage_id, sku, name, unit_price_cents) VALUES ($1, $2, $3, $4)',
    [garageA, 'UNSAFE-CENTS', 'Fictional part', '9007199254740992'],
  )), hasCode('23514'));
  await assert.rejects(database().withGarage(garageA, client => client.query(
    'INSERT INTO public.parts (garage_id, sku, name, currency) VALUES ($1, $2, $3, $4)',
    [garageA, 'OTHER-CURRENCY', 'Fictional part', 'EUR'],
  )), hasCode('23514'));
});

test('mutable record updates advance their revision for later conflict detection', async () => {
  const updated = await database().withGarage(garageA, client => client.query<{ version: string }>(
    'UPDATE public.customers SET notes = $1 WHERE id = $2 RETURNING version', ['Fixture note', customerA],
  ));
  assert.equal(updated.rows[0]!.version, '2');
});

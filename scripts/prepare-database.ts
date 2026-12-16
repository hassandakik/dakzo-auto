import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import { validateDatabaseSettings } from './database-settings.ts';

const { migrationUrl, runtimeUrl, role, password } = validateDatabaseSettings({
  migrationUrl: process.env.MIGRATION_DATABASE_URL,
  runtimeUrl: process.env.DATABASE_URL,
  role: process.env.DATABASE_RUNTIME_ROLE,
  password: process.env.DATABASE_RUNTIME_PASSWORD,
});

const admin = new Database(migrationUrl);
try {
  const existing = await admin.query('SELECT rolname FROM pg_roles WHERE rolname = $1', [role]);
  if (!existing.rows.length) {
    const statement = await admin.query<{ statement: string }>(
      "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS', $1::text, $2::text) AS statement", [role, password],
    );
    await admin.query(statement.rows[0]!.statement);
  }
  const migration = await runMigrations(admin);
  await grantRuntimePrivileges(admin, role);
  const runtime = new Database(runtimeUrl);
  try { await runtime.assertRuntimeRole(); }
  finally { await runtime.close(); }
  console.log(JSON.stringify({ databasePrepared: true, appliedMigrations: migration.applied, runtimeRoleVerified: true }));
} finally { await admin.close(); }

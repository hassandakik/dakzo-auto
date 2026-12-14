import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Database } from './database.ts';
import { lockDatabaseSetup } from './setup-lock.ts';

export type Migration = { version: string; name: string; sql: string };
export type MigrationResult = { applied: string[]; existing: string[] };

export async function loadMigrations(): Promise<Migration[]> {
  const directory = new URL('../migrations/', import.meta.url);
  const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  const migrations: Migration[] = [];
  for (const file of names) {
    const match = /^(\d{3})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!match) throw new Error(`Invalid migration filename: ${file}`);
    migrations.push({ version: match[1]!, name: match[2]!, sql: await readFile(new URL(file, directory), 'utf8') });
  }
  return migrations;
}

export async function runMigrations(database: Database, supplied?: readonly Migration[]): Promise<MigrationResult> {
  const migrations = [...(supplied ?? await loadMigrations())].sort((a, b) => a.version.localeCompare(b.version));
  if (!migrations.length || new Set(migrations.map(migration => migration.version)).size !== migrations.length) {
    throw new Error('Migrations must have distinct versions and cannot be empty.');
  }
  for (const migration of migrations) {
    if (!/^\d{3}$/.test(migration.version) || !/^[a-z0-9_]+$/.test(migration.name) || !migration.sql.trim()) {
      throw new Error('Invalid migration metadata.');
    }
  }
  return database.transaction(async client => {
    await lockDatabaseSetup(client);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.dakzo_schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    const history = await client.query<{ version: string; name: string; checksum: string }>(
      'SELECT version, name, checksum FROM public.dakzo_schema_migrations ORDER BY version',
    );
    const applied = new Map(history.rows.map(row => [row.version, row]));
    for (const saved of history.rows) {
      if (!migrations.some(migration => migration.version === saved.version)) {
        throw new Error(`Applied migration ${saved.version} is absent from this checkout.`);
      }
    }
    const result: MigrationResult = { applied: [], existing: [...applied.keys()] };
    for (const migration of migrations) {
      const checksum = createHash('sha256').update(migration.sql).digest('hex');
      const saved = applied.get(migration.version);
      if (saved) {
        if (saved.checksum !== checksum || saved.name !== migration.name) {
          throw new Error(`Migration ${migration.version} has changed since it was applied.`);
        }
        continue;
      }
      if (history.rows.some(row => row.version > migration.version)) {
        throw new Error(`Migration ${migration.version} is older than an already applied migration.`);
      }
      await client.query(migration.sql);
      await client.query('INSERT INTO public.dakzo_schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, checksum]);
      result.applied.push(migration.version);
    }
    return result;
  });
}

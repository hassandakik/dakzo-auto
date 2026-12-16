import { Database } from './database.ts';
import { grantRuntimePrivileges } from './grants.ts';
import { runMigrations } from './migrations.ts';

const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required. Use a separate migration account.');
const database = new Database(connectionString);
try {
  const result = await runMigrations(database);
  if (process.env.DATABASE_RUNTIME_ROLE) {
    await grantRuntimePrivileges(database, process.env.DATABASE_RUNTIME_ROLE);
  }
  console.log(JSON.stringify({ applied: result.applied, alreadyApplied: result.existing, runtimeGrantsApplied: !!process.env.DATABASE_RUNTIME_ROLE }));
} finally {
  await database.close();
}

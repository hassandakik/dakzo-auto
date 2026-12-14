import type { DatabaseClient } from './database.ts';

/** Serialize schema and ACL catalog changes across setup processes in one database. */
export async function lockDatabaseSetup(client: DatabaseClient): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
}

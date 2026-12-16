import pg from 'pg';
import type { PoolClient, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import { applicationTables, tenantTables } from './tables.ts';

export type DatabaseClient = PoolClient;
export type DatabaseOptions = PoolConfig & { onIdleError?: (error: Error) => void };

export class Database {
  private readonly pool: pg.Pool;

  constructor(options: string | DatabaseOptions) {
    const { onIdleError, ...configuration } = typeof options === 'string' ? { connectionString: options } : options;
    this.pool = new pg.Pool({ max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, ...configuration });
    this.pool.on('error', error => {
      // pg removes the broken idle client before emitting this event. Reporting
      // must not turn that recoverable connection loss into a process exit.
      try { onIdleError?.(error); } catch { /* A reporting failure must not throw from a pool event. */ }
    });
  }

  query<Row extends QueryResultRow = QueryResultRow>(sql: string, parameters: readonly unknown[] = []): Promise<QueryResult<Row>> {
    return this.pool.query<Row>(sql, [...parameters]);
  }

  async transaction<Result>(work: (client: PoolClient) => Promise<Result>): Promise<Result> {
    const client = await this.pool.connect();
    let started = false;
    let discard: Error | undefined;
    try {
      await client.query('BEGIN');
      started = true;
      const result = await work(client);
      await client.query('COMMIT');
      started = false;
      return result;
    } catch (error) {
      if (started) {
        try { await client.query('ROLLBACK'); }
        catch (rollbackError) {
          discard = rollbackError instanceof Error ? rollbackError : new Error('Database rollback failed.');
          throw new AggregateError([error, rollbackError], 'Transaction and rollback failed.');
        }
      } else {
        discard = error instanceof Error ? error : new Error('Database transaction failed.');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  withGarage<Result>(garageId: string, work: (client: PoolClient) => Promise<Result>): Promise<Result> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(garageId)) {
      return Promise.reject(new TypeError('Garage scope must be a UUID.'));
    }
    return this.transaction(async client => {
      await client.query("SELECT set_config('dakzo.garage_id', $1, true)", [garageId]);
      return work(client);
    });
  }

  async assertRuntimeRole(): Promise<void> {
    const result = await this.query<{
      rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolreplication: boolean;
      schema_create: boolean; database_create: boolean; owns_tables: boolean; has_role_membership: boolean; role_switched: boolean;
    }>(`
      SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication,
        has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
        has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
        current_user <> session_user AS role_switched,
        EXISTS (SELECT 1 FROM pg_auth_members membership WHERE membership.member = r.oid) AS has_role_membership,
        EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND c.relowner = r.oid
        ) AS owns_tables
      FROM pg_roles r WHERE r.rolname = current_user
    `, [applicationTables]);
    const role = result.rows[0];
    if (!role || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.rolreplication || role.schema_create || role.database_create || role.owns_tables || role.has_role_membership || role.role_switched) {
      throw new Error('The API requires a limited database role without administrative or replication privileges, other role memberships, role switching, schema creation, table ownership or RLS bypass.');
    }
    const policies = await this.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
    `, [tenantTables]);
    if (policies.rows.length !== tenantTables.length || policies.rows.some(table => !table.relrowsecurity || !table.relforcerowsecurity)) {
      throw new Error('Tenant schema is incomplete or row security is not enforced. Apply the reviewed migrations before starting the API.');
    }
    const sessions = await this.query<{ transport_ready: boolean; constraint_ready: boolean; trigger_ready: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = 'public.sessions'::regclass AND a.attname = 'transport'
          AND a.attnotnull AND NOT a.attisdropped AND a.atttypid = 'text'::regtype
      ) AS transport_ready,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.sessions'::regclass
        AND conname = 'sessions_transport_valid' AND contype = 'c' AND convalidated) AS constraint_ready,
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.sessions'::regclass
        AND tgname = 'sessions_transport_immutable' AND tgenabled IN ('O', 'A')) AS trigger_ready
    `);
    const session = sessions.rows[0];
    if (!session?.transport_ready || !session.constraint_ready || !session.trigger_ready) {
      throw new Error('Session transport protection is incomplete. Apply the reviewed migrations before starting the API.');
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

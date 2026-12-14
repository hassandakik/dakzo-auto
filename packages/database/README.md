# PostgreSQL storage

`@dakzo/database` contains the PostgreSQL 17 migrations, a connection pool, transactional garage scope, and the runtime-role checks used by the API. Node.js 24 runs the TypeScript source directly.

## Separate migration and application roles

Use a dedicated DAKZO Auto database. Apply migrations with an administrative account supplied through `MIGRATION_DATABASE_URL`. The API uses a different `DATABASE_URL` whose login has no administrative or replication privileges, no other role memberships, no schema-creation rights and no ownership of application tables. Never put either connection string in source control.

Create the runtime login through the local preparation script or your database administration process. `DATABASE_RUNTIME_ROLE` identifies that existing role when applying the grants:

```sh
npm run migrate --workspace @dakzo/database
```

The command reads `MIGRATION_DATABASE_URL` and optional `DATABASE_RUNTIME_ROLE` from its environment. It deliberately does not fall back to the application's `DATABASE_URL`. Root development commands can load a local environment file before invoking the command. The CLI reports migration versions without printing credentials.

The package exports `runMigrations(database)` and `grantRuntimePrivileges(database, role)` for local setup and tests. The grant helper removes `PUBLIC` access to application tables and `PUBLIC` schema-creation rights in this dedicated database. It grants the limited role only the required table operations. Audit history, stock movements, payments and diagnostic records have SELECT and INSERT privileges; the runtime role cannot edit, delete or truncate them. Other business records use updates and tombstones instead of runtime hard deletes.

## Garage isolation

The API verifies the authenticated user's garage membership and role before calling `withGarage`. The database helper does not authenticate users or grant business permissions.

```ts
import { Database } from '@dakzo/database';

const database = new Database(process.env.DATABASE_URL!);
await database.assertRuntimeRole();

// garageId has already been authorized for the current user by the API.
const result = await database.withGarage(garageId, client =>
  client.query('SELECT id, display_name FROM public.customers ORDER BY display_name'),
);
```

Each call uses a single checked-out connection and transaction. The garage identifier is set through a parameterized `set_config` call with transaction-local scope. COMMIT and ROLLBACK clear that scope before the connection returns to the pool. A failed operation rolls back all its writes. The helper does not automatically retry mutations.

An idle connection that PostgreSQL closes is removed from the pool without becoming an uncaught process error. A later query opens a replacement connection. Callers can pass `onIdleError` in `DatabaseOptions` to record a sanitized error name or code; the callback is not passed to the PostgreSQL driver and must not log connection objects or credentials. Errors from active queries still reject their promises for the API to handle.

Fourteen tenant tables have both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Their policies require `garage_id` to match the current transaction's scope for reads and writes. Without a scope, tenant reads return no records and writes are rejected. Composite foreign keys prevent cross-garage references. Linked appointments and diagnostic sessions must also reference the same vehicle as their job.

`assertRuntimeRole()` rejects an administrative, replication-enabled or RLS-bypassing login, a role that can create schemas, a role that owns application tables, role memberships, and a connection already switched to a different role. It also checks that every registered tenant table exists and has forced row security enabled. Application startup must call this check before serving authenticated routes.

The identity/control tables (`users`, `sessions`, `garages`, `garage_memberships`) are intentionally outside tenant RLS because authentication precedes garage selection. Every API query against them must enforce its own authenticated-user and membership restrictions. They are available only to the server's database login. The browser has no database credentials.

Invitations remain protected by tenant RLS. Invitation links carry the garage ID as well as the opaque token, so acceptance can look up the token hash in a specific garage scope without a security-definer bypass. The API must check the token, expiry, invitation email and acceptance state before creating membership.

## Data model

| Tables | Purpose |
|---|---|
| `users`, `sessions` | Account identity and hashed session-token lookup |
| `garages`, `garage_memberships` | Workshop ownership and owner/manager/technician/viewer membership |
| `garage_invitations`, `audit_events` | Garage-scoped onboarding and append-only activity history |
| `customers`, `vehicles`, `jobs`, `appointments` | Versioned workshop records and their relationships |
| `parts`, `stock_movements` | Parts catalogue and append-only quantity changes |
| `estimates`, `estimate_lines` | Estimate structure for the garage-workflow phase |
| `invoices`, `invoice_lines`, `payments` | USD document snapshots and append-only payments |
| `diagnostic_sessions` | Vehicle/job-linked records retaining source, capture time and schema version |

Amounts are integer USD cents with JavaScript-safe bounds. PostgreSQL `bigint` results remain strings in the default driver configuration; callers must validate them before converting to JavaScript numbers. Quantities are whole numbers. Stored line products cannot exceed the safe-integer bound. Stock and payment idempotency keys are unique within a garage.

Mutable business records have an incrementing revision and update timestamp. The update trigger advances these fields for every update, including a job becoming unassigned when a team membership is removed. This prepares conflict detection; the synchronization protocol is not implemented by this package.

The vehicle year constraint permits a broad data-storage range. It does not claim diagnostic or coding support outside or within the product's 2013–2027 coverage target. Likewise, a diagnostic `source` field preserves evidence origin; it does not establish adapter or vehicle compatibility.

This phase supplies the business tables, constraints and isolation boundaries. Full invoice issuance, totals reconciliation, refunds, stock availability rules, estimate approval, customer history screens and offline synchronization require the next workflow phases. API write paths must coordinate related records in transactions before those operations are offered.

## Migration integrity

SQL files have increasing three-digit versions. The runner takes a transaction-level advisory lock, applies pending files and records SHA-256 checksums in `dakzo_schema_migrations`. It rejects changed, renamed, missing or out-of-order applied migrations. Failed SQL rolls back both schema changes and migration-history writes. Add a new migration instead of editing a file that has already been applied to a persistent database.

## Real PostgreSQL verification

```sh
npm run test:db --workspace @dakzo/database
```

This command requires an explicit `TEST_DATABASE_URL` for a disposable PostgreSQL database and an administrator test account. It fails if the URL is absent; database coverage is never silently skipped. The suite creates a unique restricted login, opens real connections under that login, seeds only fictional records, and removes its own records and role. It leaves the migration schema in the disposable database so other serialized integration suites can reuse it.

Tests cover migration repetition and checksum protection, failed-migration rollback, role privilege checks, RLS isolation, missing scope, foreign-key boundaries, scope reset on a pooled connection, idle-connection loss and reconnect, transactional rollback, audit immutability, money constraints and revision updates.

## References

- [PostgreSQL 17 row security policies](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)
- [PostgreSQL 17 CREATE POLICY](https://www.postgresql.org/docs/17/sql-createpolicy.html)
- [node-postgres transactions](https://node-postgres.com/features/transactions)
- [node-postgres parameterized queries](https://node-postgres.com/features/queries)

# PostgreSQL storage

`@dakzo/database` contains the PostgreSQL 17 migrations, a connection pool, transactional garage scope, and the runtime-role checks used by the API. Node.js 24 runs the TypeScript source directly.

## Separate migration and application roles

Use a dedicated DAKZO Auto database. Apply migrations with an administrative account supplied through `MIGRATION_DATABASE_URL`. The API uses a different `DATABASE_URL` whose login has no administrative or replication privileges, no other role memberships, no schema-creation rights and no ownership of application tables. Never put either connection string in source control.

Create the runtime login through the local preparation script or your database administration process. `DATABASE_RUNTIME_ROLE` identifies that existing role when applying the grants:

```sh
npm run migrate --workspace @dakzo/database
```

The command reads `MIGRATION_DATABASE_URL` and optional `DATABASE_RUNTIME_ROLE` from its environment. It deliberately does not fall back to the application's `DATABASE_URL`. Root development commands can load a local environment file before invoking the command. The CLI reports migration versions without printing credentials.

The package exports `runMigrations(database)` and `grantRuntimePrivileges(database, role)` for local setup and tests. The grant helper removes `PUBLIC` access to application tables and `PUBLIC` schema-creation rights in this dedicated database. It grants the limited role only the required table operations. Audit history, stock movements, payments, payment reversals, operation receipts and diagnostic records have SELECT and INSERT privileges; the runtime role cannot edit, delete or truncate them. Other business records use updates and tombstones instead of runtime hard deletes. Draft document lines are the one business exception: they can be replaced, while database triggers prevent changes once their document leaves draft.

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

Seventeen tenant tables have both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Their policies require `garage_id` to match the current transaction's scope for reads and writes. Without a scope, tenant reads return no records and writes are rejected. Composite foreign keys prevent cross-garage references. Linked appointments and diagnostic sessions must also reference the same vehicle as their job. A converted invoice retains its estimate's garage and job.

`assertRuntimeRole()` rejects an administrative, replication-enabled or RLS-bypassing login, a role that can create schemas, a role that owns application tables, role memberships, and a connection already switched to a different role. It also checks that every registered tenant table exists and has forced row security enabled, and that the session transport column, validated constraint and enabled immutability trigger are installed. Application startup must call this check before serving authenticated routes.

The identity/control tables (`users`, `sessions`, `garages`, `garage_memberships`) are intentionally outside tenant RLS because authentication precedes garage selection. Every API query against them must enforce its own authenticated-user and membership restrictions. They are available only to the server's database login. The browser has no database credentials.

Invitations remain protected by tenant RLS. Invitation links carry the garage ID as well as the opaque token, so acceptance can look up the token hash in a specific garage scope without a security-definer bypass. The API must check the token, expiry, invitation email and acceptance state before creating membership.

## Data model

| Tables | Purpose |
|---|---|
| `users`, `sessions` | Account identity and hashed session-token lookup with an immutable web/native transport |
| `garages`, `garage_memberships` | Workshop ownership and owner/manager/technician/viewer membership |
| `garage_invitations`, `audit_events` | Garage-scoped onboarding and append-only activity history |
| `customers`, `vehicles`, `jobs`, `appointments` | Versioned workshop records and their relationships |
| `parts`, `stock_movements` | Parts catalogue and append-only quantity changes |
| `estimates`, `estimate_lines` | Draft, sent, accepted, declined and void estimates |
| `invoices`, `invoice_lines`, `payments`, `payment_reversals` | Frozen USD document snapshots and retained payment corrections |
| `document_counters` | Transactional numbering for jobs, estimates and invoices |
| `operation_receipts` | Immutable operation identifiers, request hashes and committed responses |
| `diagnostic_sessions` | Vehicle/job-linked records retaining source, capture time and schema version |

Amounts are integer USD cents with JavaScript-safe bounds. PostgreSQL `bigint` results remain strings in the default driver configuration; callers must validate them before converting to JavaScript numbers. Quantities are whole numbers. Stored line products cannot exceed the safe-integer bound. Stock and payment idempotency keys are unique within a garage.

Mutable business records have an incrementing revision and update timestamp. The update trigger advances these fields for every update, including a job becoming unassigned when a team membership is removed. This prepares conflict detection; the synchronization protocol is not implemented by this package.

The vehicle year constraint permits a broad data-storage range. It does not claim diagnostic or coding support outside or within the product's 2013–2027 coverage target. Likewise, a diagnostic `source` field preserves evidence origin; it does not establish adapter or vehicle compatibility.

## Session transport upgrade

Migration `003` adds a required `sessions.transport` field constrained to `web` or `native`. Existing sessions default to `web`; their identifiers, token hashes and expiry timestamps remain intact. A database trigger rejects changing an existing session's transport. The API includes the expected transport in each session lookup, rotation and revocation, so a bearer token cannot be reused as a browser cookie or a web cookie as a native credential. Creating a new login creates a separate session.

The runtime can insert and delete session records, but cannot disable the protection trigger. Startup rejects a schema that has not applied migration `003` or has the trigger disabled. The API retains its existing eight-hour expiry and per-account session bound; this migration adds no long-lived refresh credentials.

## Financial and stock boundaries

Migration `002` supplies the storage guards for real garage operations. New estimates and invoices begin as drafts. Sending an estimate or issuing an invoice requires nonempty lines whose exact sum equals the stored total. Issuance also requires a posting timestamp and customer and vehicle snapshots. The issued amount, snapshots, identity and all final document lines remain immutable. An invoice may be voided with a reason and timestamp only after its active payments have been reversed. Sent estimates retain their lines and amount through acceptance, decline or void. An accepted estimate can supply one invoice for the same job.

Payments are positive amounts against issued invoices. A row lock on the invoice serializes payment bounds even if two database connections attempt to overpay it at once. Full payment corrections append a `payment_reversals` row whose amount must match its original payment. Each original payment can be reversed once; neither entry is deleted. A correction to a closed or cancelled job requires reopening the job first. These corrections are an internal record workflow; partial refunds, tax treatment and a broader accounting ledger are not supplied by this package.

Stock receipts have no job. Stock issues reference an active job. A row lock on the part prevents concurrent issues from taking its balance below zero or a receipt from exceeding the supported integer quantity. A correction appends the exact inverse of an original movement, retaining its part and job, and can be recorded only once. A reversal cannot itself be reversed. Invoice issuance and payment changes never move stock; the API records physical stock work separately.

`document_counters.next_value` stores the **last allocated number**. Allocation inserts `1` for a new counter or atomically increments and returns the existing value. The migration initializes counters from existing numeric `JOB-`, `EST-` and `INV-` references without changing those documents. The API holds the garage row lock across allocation and the document write, so a failed transaction also rolls back its allocated number.

The API uses `operation_receipts` within the same business transaction to distinguish a retried command from a different payload reusing its operation ID. Database uniqueness provides one receipt per operation within a garage. The API must check fresh membership and permissions before reading or replaying a receipt and must compare its request hash. Database scope is not an authentication substitute.

The document triggers use normal invoker privileges and schema-qualified tables. A narrow line-deletion exception permits an administrator's complete garage cleanup when its garage row is already absent during a foreign-key cascade. The runtime has no garage DELETE privilege, and ordinary document-line deletes remain limited to drafts.

The API still owns workflow validation, optimistic version checks, user permissions, record history and the complete transaction. Automatic offline synchronization remains a later phase.

## Migration integrity

SQL files have increasing three-digit versions. The runner takes a transaction-level advisory lock, applies pending files and records SHA-256 checksums in `dakzo_schema_migrations`. The runtime-grant helper takes the same setup lock before touching PostgreSQL schema or table access controls. This serializes concurrent setup processes and prevents conflicting catalog updates when different runtime roles are prepared at once. It does not serialize ordinary business requests across garages.

The runner rejects changed, renamed, missing or out-of-order applied migrations. Failed SQL rolls back both schema changes and migration-history writes. Add a new migration instead of editing a file that has already been applied to a persistent database.

## Real PostgreSQL verification

```sh
npm run test:db --workspace @dakzo/database
```

This command requires an explicit `TEST_DATABASE_URL` for a disposable PostgreSQL database and an administrator test account with role- and database-creation permission. It fails if the URL is absent; database coverage is never silently skipped. The suite creates unique restricted logins, opens real connections under those logins, seeds only fictional records, and removes its own records and roles. Upgrade tests create and remove separate disposable databases to verify that migration `002` preserves version-`001` records and continues their numbering, and that migration `003` preserves existing web sessions while enforcing transport isolation and startup readiness. The suite leaves the main migration schema in the supplied disposable database so other serialized integration suites can reuse it.

Tests cover migration repetition and checksum protection, existing-record upgrades, concurrent migration/grant setup, failed-migration rollback, role privilege checks, RLS isolation, missing scope, foreign-key boundaries, scope reset on a pooled connection, idle-connection loss and reconnect, transactional rollback, audit immutability, money constraints and revision updates. Workflow cases verify immutable posted documents, exact reversals, retained originals, estimate conversion, receipt isolation, counter allocation, closed-job corrections, and concurrent payment and stock bounds.

## References

- [PostgreSQL 17 row security policies](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)
- [PostgreSQL 17 CREATE POLICY](https://www.postgresql.org/docs/17/sql-createpolicy.html)
- [node-postgres transactions](https://node-postgres.com/features/transactions)
- [node-postgres parameterized queries](https://node-postgres.com/features/queries)

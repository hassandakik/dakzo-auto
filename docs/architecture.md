# Architecture

## Application organization

A shared TypeScript workspace supplies reusable domain logic and workshop contracts. The mobile app handles the eventual vehicle connection. The web app has an authenticated workshop connected to the API and an explicit, separate fictional demonstration. The API manages accounts, sessions, garage membership and workshop transactions through PostgreSQL.

The prototype and simulator provide a development path before hardware is available.

## Data boundaries

- Monetary values use integer USD cents.
- Inventory changes have unique movement identifiers.
- Payments have unique identifiers and retain their amounts.
- Diagnostic data retains its source and timestamps.
- Coding availability depends on verified configuration evidence.
- Synchronization records must never replay a vehicle command.
- Each garage has separate authenticated data access.

Account, garage and business authorization is implemented at the API boundary. Financial documents and their history are excluded from technician and viewer responses. Diagnostics and automatic synchronization remain separate delivery phases.

## PostgreSQL storage

The database package owns ordered SQL migrations with checksums and transactional application. Migration access uses a separate administrative connection. The running API must use a limited role with no administrative privileges, role memberships, schema creation, table ownership or row-security bypass.

Users, sessions, garages and memberships provide the identity and authorization layer. Customer, vehicle, job, appointment, estimate, invoice, payment, part, stock movement, diagnostic, invitation and audit records belong to a garage. Composite foreign keys prevent links between business records from different garages. Job-linked appointments and diagnostic records also retain the same vehicle as their job.

Business tables enforce PostgreSQL row security using a garage identifier scoped to a transaction. The API checks the caller's membership and permission before setting that scope. The database role cannot change or delete recorded audit events, stock movements, payments, payment reversals, operation receipts or diagnostic sessions through its grants. Financial and stock corrections use explicit append-only operations.

The persistent workshop begins with empty server records. Its customer, vehicle, appointment, job, estimate, invoice, payment and stock workflows use the authenticated garage API. Demonstration records stay in the separate demo and never automatically import into the database. The native app retains encrypted local records and explicit drafts; automatic synchronization remains a separate delivery phase.

### Transaction consistency

Business mutations acquire the garage row lock and then check current membership and permission. Owner membership changes use the same lock. Snapshot reads use a shared garage lock so their related records describe one consistent state. A mutation, its history entry and its replay receipt commit together.

Every mutation includes a UUID operation ID. An append-only receipt binds the actor, route and request content to the recorded result. Repeating the same authorized request returns that result; changing the content for an existing operation ID fails. Web requests retain retry state in memory. Native requests durably freeze their operation ID and body in encrypted SQLite before transmission, so an uncertain request survives process termination.

Mutable records also carry a version. The server rejects a stale edit instead of overwriting another change. Per-garage counters allocate job, estimate and invoice references transactionally, including existing references during migration.

Invoice issuance freezes lines, totals and customer/vehicle snapshots. Draft line changes are allowed; posted line changes are blocked by database triggers. Payments and stock movements have independent append-only correction records. Payment corrections reverse a complete receipt. Stock corrections append the exact inverse of the original movement; corrected quantities are recorded as a new movement. Document charges do not move physical stock automatically.

Current-workshop snapshots return complete lists without silent truncation. History uses explicit cursor pagination. Paging/search optimization for large workshops, background synchronization, backup recovery and retention operations remain later scaling and release work.

## Account access

Opaque sessions are stored as hashes in PostgreSQL. Web sessions travel in HTTP-only cookies; native sessions travel in a Bearer header and are stored in the operating system's SecureStore. Migration 003 makes the session transport immutable, preserving existing web sessions. Tokens cannot cross transports, and mixed cookie/Bearer requests are rejected. State-changing authenticated requests include a session-bound CSRF token. A supplied native Origin must match the configured allowed origin, including on reads. Password hashing uses asynchronous scrypt with bounded concurrent work. Authentication attempts have a bounded per-process rate limiter. Account creation is configured explicitly for local development; invitations provide a separate controlled onboarding path.

Owners manage garage settings and team access. Managers receive operational and financial permissions. Technicians receive operational reading, job work and diagnostic permissions. Viewers receive operational reading permissions. Closing, cancelling and reopening jobs is reserved for owners and managers. The API enforces these decisions, and changes cannot remove the garage's final owner.

Email verification, account recovery, MFA, distributed rate limiting and production transport configuration remain release work. No public application deployment is included.

## Native local records

The React Native interface uses a platform-independent controller and HTTP client. The native adapter supplies Expo's fetch implementation, cryptographic randomness, SecureStore and a SQLCipher SQLite connection. The adapter verifies encryption support before writing a schema and refuses plaintext fallback. One serialized, explicitly keyed connection owns migrations and transactions.

Each API origin and user has a separate encrypted database and secure-store key. Garage IDs scope rows within that database. Session credentials and encryption keys stay outside the record tables. Account metadata records the last online verification and its absolute session expiry. Expired access requires online authentication; it is not extended by reconnect attempts or local editing. Freshly observed garage removal and role reduction discard unauthorized cached records. Remote changes made while the device is offline become known at the next connection.

Local customer, vehicle, appointment and job drafts are separate from the latest server snapshot. A stable local reference connects dependent drafts. A manually accepted parent operation records the server mapping atomically; dependent operations remain blocked until that mapping exists. Each request is frozen before sending. Repeated or interrupted requests preserve their identity and content, and version conflicts retain user input for explicit review. Reconnection refreshes session and server state without uploading drafts.

Financial documents, payments, stock and available history are cached for role-filtered reading. Financial and lifecycle writes remain in the web application. Phase 9 owns automatic background and cross-device synchronization; it must preserve these operation and permission boundaries.

## Source references

- [PostgreSQL 17 row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)
- [node-postgres transactions](https://node-postgres.com/features/transactions)
- [Node.js 24 scrypt](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback)
- [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## Native vehicle integration

Real Bluetooth integration will need a native development build, adapter command framing, response parsing, supported-parameter discovery and connection recovery. Physical devices and vehicles are required to validate it.

References

- [Expo monorepos](https://docs.expo.dev/guides/monorepos/)
- [OBDLink CX developer documentation](https://support.obdlink.com/support/solutions/articles/43000746707-obdlink-cx-adapter-notes)
- [Standard and enhanced diagnostic scope](https://support.obdlink.com/support/solutions/articles/43000713278)

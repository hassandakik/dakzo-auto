# Architecture

## Application organization

A shared TypeScript workspace supplies reusable domain logic. The mobile app handles the eventual vehicle connection. The web app contains a local workshop prototype and an account area connected to the API. The API manages accounts, sessions, garage membership and authorization through PostgreSQL.

The prototype and simulator provide a development path before hardware is available.

## Data boundaries

- Monetary values use integer USD cents.
- Inventory changes have unique movement identifiers.
- Payments have unique identifiers and retain their amounts.
- Diagnostic data retains its source and timestamps.
- Coding availability depends on verified configuration evidence.
- Synchronization records must never replay a vehicle command.
- Each future garage will have separate authenticated data access.

Account and garage authorization is implemented at the API boundary. Business transaction endpoints and synchronization processing remain later phases. A permission listed in the role catalog does not imply that its corresponding business endpoint already exists.

## PostgreSQL storage

The database package owns ordered SQL migrations with checksums and transactional application. Migration access uses a separate administrative connection. The running API must use a limited role with no administrative privileges, role memberships, schema creation, table ownership or row-security bypass.

Users, sessions, garages and memberships provide the identity and authorization layer. Customer, vehicle, job, appointment, estimate, invoice, payment, part, stock movement, diagnostic, invitation and audit records belong to a garage. Composite foreign keys prevent links between business records from different garages. Job-linked appointments and diagnostic records also retain the same vehicle as their job.

Business tables enforce PostgreSQL row security using a garage identifier scoped to a transaction. The API checks the caller's membership and permission before setting that scope. The database role cannot change or delete recorded audit events, stock movements, payments or diagnostic sessions through its grants. Future correction workflows will need explicit append-only operations.

The business schema is prepared for later endpoints. The existing workshop screens still use fictional browser-local data. They do not automatically import into a garage database, and they do not synchronize between devices. Mobile structured storage is a separate delivery phase.

Local data protection, synchronization processing, invoice numbering rules, inventory conflict handling, backup recovery and retention procedures remain future work.

## Account access

Opaque sessions are stored as hashes in PostgreSQL and transported in HTTP-only cookies. State-changing authenticated requests include a session-bound CSRF token. Password hashing uses asynchronous scrypt with bounded concurrent work. Authentication attempts have a bounded per-process rate limiter. Account creation is configured explicitly for local development; invitations provide a separate controlled onboarding path.

Owners manage garage settings and team access. Managers receive operational and financial permissions. Technicians receive operational reading, job work and diagnostic permissions. Viewers receive operational reading permissions. The API enforces these decisions, and changes cannot remove the garage's final owner.

Email verification, account recovery, MFA, distributed rate limiting, native mobile authentication and production transport configuration remain release work. No public application deployment is included.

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

# DAKZO Auto API

The API supports persistent garage accounts, separate web and native mobile sessions, role-based access, team invitations and workshop operations: customers, vehicles, appointments, jobs, estimates, invoices, payments and parts stock. It stores immutable standard-emissions diagnostic captures from the native engine and retains the explicitly separate diagnostic simulator. The server never sends vehicle commands. Automatic offline synchronization remains Phase 9.

## Diagnostic evidence

`GET /api/v1/garages/:garageId/diagnostics` lists at most 50 captures, with optional UUID `vehicleId` and `cursor` filters. `GET /api/v1/garages/:garageId/diagnostics/:captureId` reads one capture. Both require current `diagnostics:read` access.

`POST /api/v1/garages/:garageId/diagnostics` accepts `{ operationId, capture }` with current `diagnostics:run` permission and session-bound CSRF protection. It checks same-garage vehicle/job links, validates a bounded terminal transcript and commits the append-only capture and idempotency receipt together. A repeated operation returns the original result; changed content is rejected. Actor attribution comes from the authenticated session. The historical vehicle snapshot is retained and never overwrites the workshop vehicle.

Only diagnostic uploads allow a 300 KiB request body; the capture itself is limited to 256 KiB. Normal API construction rejects fixture provenance. The isolated loopback native test harness explicitly enables `allowDiagnosticFixtures`; this is not a production environment setting. No upload can supply physical qualification flags, decoded values or an executable command queue.

## Local startup

Follow [the local development guide](../../docs/local-development.md) to create the local environment, start PostgreSQL and prepare the restricted runtime role. From the repository root, start the API with:

```sh
npm run dev:api
```

The workspace reads the root `.env` file. Defaults are `API_HOST=127.0.0.1` and `API_PORT=4100`. Vite forwards browser requests under `/api` to this local API. Open the web app at the exact origin configured by `APP_ORIGIN`.

`DATABASE_URL` must use the restricted application database role. Migrations and role setup use the separate `MIGRATION_DATABASE_URL`. Apply migration `003` before starting this API version. The API refuses an administrative role, a role that can bypass row security, or a schema without the expected tenant and session-transport protections.

Without `DATABASE_URL`, the health, capability and simulated-scan endpoints remain available. Account and workshop routes return HTTP 503 with `database_unavailable`.

## Accounts and sessions

- Passwords contain 15–128 Unicode characters. They are not trimmed or silently shortened.
- Password storage uses asynchronous scrypt with a random 16-byte salt and parameters `N=131072`, `r=8`, `p=1`. Hashing runs in a bounded queue with at most two active jobs.
- Sessions use a random 256-bit opaque token. PostgreSQL stores only its SHA-256 hash and its immutable `web` or `native` transport. Each session has an absolute eight-hour expiry, with at most ten retained sessions per account across both transports.
- The `dakzo_session` cookie has `HttpOnly`, `SameSite=Strict` and `Path=/api`. Production mode also requires HTTPS `APP_ORIGIN` and adds `Secure`.
- Authenticated mutations require `X-CSRF-Token`, obtained from the current session response. It is derived from that session's secret and kept only in client memory. A supplied `Origin` must exactly match `APP_ORIGIN`. A non-browser client may omit Origin only when its session-bound CSRF token is valid.
- Web login and registration require the configured Origin. Native login and registration may omit it; every supplied Origin on a native request, including a read, must exactly match the configured origin. Both transports share IP and normalized-email attempt limits. The limiter uses the socket address and does not trust forwarding headers.
- Login replaces the presented session only within its own transport. Logout deletes its server-side record. Expired or removed sessions cannot access account routes.

Public account registration is disabled unless `ALLOW_ACCOUNT_REGISTRATION=true`. An owner-issued invitation permits a new staff account even when public registration is closed.

The attempt limiter is held in one API process. Shared limits across replicas, verified email ownership, password recovery, MFA and public deployment hardening belong to the later release work. No outbound email service is configured.

### Native credentials

Native clients use the explicit `/api/v1/mobile/auth/` routes below. Successful registration and login return a 43-character `accessToken` and `tokenType: "Bearer"` alongside the normal session payload. These are the only responses that contain the raw native token. Native routes do not set or clear browser cookies. A subsequent session read returns the current account, memberships, CSRF token and expiry without repeating the access token.

Send `Authorization: Bearer <accessToken>` for native account, garage and workshop requests. Mutations also require the session-bound `X-CSRF-Token` from the login or session response. This includes logout and invitation acceptance. The client must keep the native credential in its operating system's secure credential store, bind it to the configured API origin, use HTTPS outside local development and omit browser cookies (`credentials: "omit"`). No cross-origin browser permission or wildcard CORS header is granted.

The four existing `/api/v1/auth/{register,login,session,logout}` routes remain cookie-only. `/api/v1/auth/accept-invitation` and `/api/v1/garages/**` accept either transport. A native token cannot authenticate as a cookie; a web token cannot authenticate as a bearer. A DAKZO session cookie combined with Authorization, duplicate Authorization headers, malformed Bearer credentials, or credentials for the wrong route transport produce HTTP 400 `invalid_authentication`. A correctly formed but absent, expired, revoked or wrong-transport token yields an anonymous session response; protected routes return HTTP 401 `authentication_required`. Invalid CSRF returns HTTP 403 `csrf_invalid`; a supplied disallowed Origin returns HTTP 403 `origin_not_allowed`.

## Garage roles

| Role | Implemented account and workshop permissions |
|---|---|
| Owner | Garage settings, team membership and invitations, operational work and financial work |
| Manager | Operational and financial work; garage settings and team control remain owner-only |
| Technician | Read workshop records and update job work/notes; no financial documents, lifecycle closure, inventory writes or team control |
| Viewer | Read workshop records; no writes, invoice access or team control |

Workshop and account endpoints enforce permissions on the server. Owner/manager roles can close, cancel or reopen jobs and change their linked vehicle. Technicians can perform active job work; viewers cannot write. Diagnostic permissions describe the future hardware contract, while the existing scan route remains an explicit simulator.

An account can belong to several garages with a different role in each. Every garage request checks current membership. A garage unknown to the signed-in account returns HTTP 404. A member with an insufficient role receives HTTP 403. Team changes lock the garage row before checking the owner count, so simultaneous requests cannot remove or demote the final owner.

## HTTP contract

Successful routes return JSON. Errors use `{ "error": { "code": "stable_code", "message": "Readable message" } }`. Clients can translate the stable code. SQL statements, connection strings, credentials and database diagnostics are not returned.

| Method and path | Body or result |
|---|---|
| `GET /health` | Process metadata and explicit simulator/synchronization flags |
| `GET /api/v1/capabilities` | Locale/currency information and unverified coverage target |
| `POST /api/v1/demo/scan` | Fictional diagnostic readings with `source: "simulation"` |
| `GET /api/v1/auth/session` | `{user, garages, registrationEnabled}`; signed-in responses also include `csrfToken` and `expiresAt` |
| `POST /api/v1/auth/register` | `{email, password, displayName, locale?, garageName}` creates an owner account and garage atomically |
| `POST /api/v1/auth/login` | `{email, password}` returns the session response and sets its cookie |
| `POST /api/v1/auth/logout` | Revokes the current session and returns `{ok:true}` |
| `GET /api/v1/mobile/auth/session` | Native session discovery; same user/garage payload as the web route, without an access token or cookie |
| `POST /api/v1/mobile/auth/register` | Same registration body; returns the session payload plus `{accessToken,tokenType:"Bearer"}` with HTTP 201 |
| `POST /api/v1/mobile/auth/login` | `{email,password}`; returns the session payload plus `{accessToken,tokenType:"Bearer"}` with HTTP 200 |
| `POST /api/v1/mobile/auth/logout` | Bearer and CSRF required; revokes this native session and returns `{ok:true}` without a cookie |
| `POST /api/v1/auth/accept-invitation` | `{garageId, token}` joins an existing account to its invited garage |
| `GET /api/v1/garages` | `{garages:[...]}` for the current account |
| `POST /api/v1/garages` | `{name}` creates another garage owned by the current account |
| `GET /api/v1/garages/:id` | `{garage}` with this account's role and permission names |
| `PATCH /api/v1/garages/:id` | Owner-only `{name}` update |
| `GET /api/v1/garages/:id/members` | Owner-only `{members:[{userId,email,displayName,role,joinedAt}]}` |
| `PATCH /api/v1/garages/:id/members/:userId` | Owner-only `{role}` update |
| `DELETE /api/v1/garages/:id/members/:userId` | Owner-only removal, retaining at least one owner |
| `POST /api/v1/garages/:id/invitations` | Owner-only `{email,role}`; returns invitation metadata and the raw token once |
| `GET /api/v1/garages/:id/audit` | Owner-only latest 50 garage audit events |

The signed-in user shape is `{id,email,displayName,locale}`. Each garage summary is `{id,name,currency:"USD",role,permissions}`. Display names allow up to 120 characters, garage names 160, and email addresses 254. Account JSON bodies are limited to 16 KiB; workshop command bodies are limited to 128 KiB.

### Invited staff

An owner creates an invitation and shares its garage ID and token. The system does not send that message automatically. Invitations expire after seven days, are bound to the named email and can be accepted once. Issuing a replacement invalidates earlier unused invitations for that email in the same garage.

A new user submits registration with `invitation:{garageId,token}` instead of `garageName`. Account creation, membership, invitation acceptance and session creation commit together. An existing user signs in with the invited email and calls the acceptance endpoint. An invitation never changes the role of an account that is already a member.

Unused invitations created by an owner are invalidated if that owner is removed or demoted. Removing a member also invalidates unused invitations addressed to that member. No invitation token is stored in plaintext or written into audit details.

## Persistent workshop contract

Shared response and input types, plus every command body, are defined in [the workshop contract](../../packages/core/src/workshop.ts). All routes below are relative to `/api/v1/garages/:garageId/workshop`.

| Method and route | Behavior |
|---|---|
| `GET /` | Coherent garage snapshot of operational records, current permissions, assignee names and recent history |
| `GET /history` | Up to 100 events, with `nextCursor`; supports `cursor`, `entityType` and `entityId` |
| `POST /customers`, `/vehicles`, `/parts` | Create records in the selected garage |
| `PATCH /customers/:id`, `/vehicles/:id`, `/parts/:id` | Edit a record using its current version |
| `POST /customers/:id/archive`, `/vehicles/:id/archive`, `/parts/:id/archive` | Archive or restore while preserving linked history |
| `POST /jobs`, `PATCH /jobs/:id` | Create work, assign a current staff member, update notes and apply permitted status changes |
| `POST /appointments`, `PATCH /appointments/:id` | Schedule, reschedule or cancel a booking |
| `POST /appointments/:id/check-in` | Atomically check in and create or use its linked job |
| `POST /stock-movements`, `/stock-movements/:id/reverse` | Receive stock, issue to a job or append an exact correction |
| `POST /estimates`, `PATCH /estimates/:id` | Create or edit draft estimate lines |
| `POST /estimates/:id/status`, `/estimates/:id/convert` | Send/accept/decline/void an estimate, or convert an accepted estimate once |
| `POST /invoices`, `PATCH /invoices/:id` | Create or edit draft invoice lines |
| `POST /invoices/:id/issue`, `/invoices/:id/void` | Freeze a document and its customer/vehicle snapshots, or retain it as void with a reason |
| `POST /invoices/:id/payments`, `/payments/:id/reverse` | Append a receipt or a complete payment correction |

The snapshot returns `finance: null` to technicians and viewers. Their history excludes estimates, invoices, payments and payment reversals, including direct history queries. Inventory read access still includes catalog selling prices and their change history because these are operational part details. Assignee records contain staff names and roles without account email addresses. Customer contact details remain operational records within the caller's garage permissions.

Initial workshop lists are complete: no hidden row cap or silent truncation is applied. Archived records carry `archivedAt` and remain available for history. History alone is paginated; its cursor uses the retained event identity so sub-millisecond timestamps do not lose events. Large-workshop server paging is a later scaling task.

### Transactions, retries and editing

Every workshop mutation requires an `operationId` UUID. Retry the identical request with the same ID after an uncertain network response. A successful replay returns the original `{id,entity,version?,replayed:true}` result without writing again. The receipt fingerprint binds the actor, route and sorted request data. A reused ID with different content returns `idempotency_conflict`. Current membership and permission are checked before a receipt can be returned.

Mutable edits and lifecycle commands also require the last-read `version`. Stale versions produce `version_conflict`; they never overwrite a later edit. Immutable payment and stock append/reversal commands use their operation ID instead. Each successful mutation commits its records, document number, audit events and operation receipt together, or rolls them all back.

Mutations take the same garage row lock as membership changes. Snapshots and history take a shared garage lock, so a response cannot mix a newly created vehicle with an older customer list. Invoice, estimate and job references use per-garage counters. Migration 002 seeds existing standard `JOB-`, `EST-` and `INV-` references.

### Financial and stock lifecycle

Amounts are integer USD cents; quantities are positive integers. Each document has 1–50 lines with up to 500 Unicode characters in a description. Totals are calculated by the server and checked in PostgreSQL. The API does not accept a caller-supplied document total.

Estimates begin as editable drafts. Sending freezes their lines; they can then be accepted or declined. An accepted estimate converts to one draft invoice. Issuing an invoice freezes its amount, lines, customer snapshot and vehicle snapshot. Correct an issued document by reversing active payments, voiding it with a reason and creating a replacement. Original documents and receipts remain in history. A void invoice retains its original total but has no outstanding balance.

Payments cannot exceed an issued invoice's current balance. A correction appends a separate full reversal; the original payment remains unchanged. Active-payment sums exclude reversed receipts before conversion to JavaScript numbers, so a long reversal history cannot round the active balance.

Stock movements are independent of billing. A positive receipt has no job; a negative issue must name an active job. A full reversal must be the exact inverse of an unreversed original movement. For a partial correction, reverse the original movement and record the correct quantity as a new movement. Every step checks that available stock stays within zero and the supported safe-integer maximum. Creating, issuing or voiding a financial document does not move physical stock.

Jobs may close only from `ready`, with at least one issued invoice and every nonvoid invoice fully settled. Closed jobs reopen to `ready` with a reason before financial or stock corrections. Cancellation requires a reason, void financial documents and no net parts issued to the job. Cancelled jobs can reopen to `inspection` with a reason. These lifecycle actions require an owner or manager.

Only booked appointments can be edited or checked in. Cancellation is a separate `{operationId,version,status:"cancelled"}` request which retains its booking fields; it still works if the linked job has already closed or cancelled. Checked-in and cancelled appointment records remain in history.

Notes and complaints allow 4,000 Unicode characters and preserve newlines. Appointment service text allows 1,000. Job, document-void and payment-reversal reasons allow 500; stock reasons and payment references allow 160. Appointment timestamps require an actual calendar date and an explicit timezone.

## Verification

```sh
npm run typecheck --workspace @dakzo/api
npm run test --workspace @dakzo/api
```

The database suite requires `TEST_DATABASE_URL` to name an explicit disposable PostgreSQL database with migration/role administration privileges:

```sh
npm run test:db --workspace @dakzo/api
```

The suites create separate restricted runtime logins, make actual HTTP requests, verify persisted state and remove their generated fixtures and roles afterward. They fail when the test database variable is missing. Coverage includes web/native transport isolation, hashed credentials and eight-hour expiry, rotation and revocation, mixed and duplicate headers, supplied native read origins, shared authentication throttling, invitation scope, fresh memberships and finance restrictions. Existing workshop regressions cover tenant and role isolation, concurrent payments and stock issues, idempotent replay, optimistic edits, document immutability, append-only corrections, job lifecycle rules, transaction rollback after a failed operation receipt, snapshot/write locking and complete history pagination.

## Implementation references

- [Node.js 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html)
- [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

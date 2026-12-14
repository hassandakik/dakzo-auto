# DAKZO Auto API

The API now supports persistent garage accounts, sessions, role-based access, team invitations and an audit trail. It also retains the explicit diagnostic simulator from the first phase. Workshop transactions and synchronization are not connected to the web demonstration records yet.

## Local startup

Follow [the local development guide](../../docs/local-development.md) to create the local environment, start PostgreSQL and prepare the restricted runtime role. From the repository root, start the API with:

```sh
npm run dev:api
```

The workspace reads the root `.env` file. Defaults are `API_HOST=127.0.0.1` and `API_PORT=4100`. Vite forwards browser requests under `/api` to this local API. Open the web app at the exact origin configured by `APP_ORIGIN`.

`DATABASE_URL` must use the restricted application database role. Migrations and role setup use the separate `MIGRATION_DATABASE_URL`. The API refuses an administrative role, a role that can bypass row security, or a schema without the expected tenant protections.

Without `DATABASE_URL`, the health, capability and simulated-scan endpoints remain available. Account routes return HTTP 503 with `database_unavailable`.

## Accounts and sessions

- Passwords contain 15–128 Unicode characters. They are not trimmed or silently shortened.
- Password storage uses asynchronous scrypt with a random 16-byte salt and parameters `N=131072`, `r=8`, `p=1`. Hashing runs in a bounded queue with at most two active jobs.
- Sessions use a random 256-bit opaque token. PostgreSQL stores only its SHA-256 hash. Each session has an absolute eight-hour expiry.
- The `dakzo_session` cookie has `HttpOnly`, `SameSite=Strict` and `Path=/api`. Production mode also requires HTTPS `APP_ORIGIN` and adds `Secure`.
- Authenticated mutations require `X-CSRF-Token`, obtained from the current session response. It is derived from that session's secret and kept only in client memory. A supplied `Origin` must exactly match `APP_ORIGIN`. A non-browser client may omit Origin only when its session-bound CSRF token is valid.
- Public login and registration require the configured Origin. They have IP and normalized-email attempt limits. The limiter uses the socket address and does not trust forwarding headers.
- Login replaces the current cookie's session. Logout deletes its server-side record. Expired or removed sessions cannot access account routes.

Public account registration is disabled unless `ALLOW_ACCOUNT_REGISTRATION=true`. An owner-issued invitation permits a new staff account even when public registration is closed.

The attempt limiter is held in one API process. Shared limits across replicas, verified email ownership, password recovery, MFA, native mobile account screens and public deployment hardening belong to the later release work. No outbound email service is configured.

## Garage roles

| Role | Permissions represented by this phase |
|---|---|
| Owner | Garage settings, team membership and invitations, operational work and financial work |
| Manager | Operational and financial work; garage settings and team control remain owner-only |
| Technician | Read workshop records, update jobs and run diagnostics; no invoice access or team control |
| Viewer | Read workshop records; no writes, invoice access or team control |

The operational and financial permission names define the contract for upcoming transaction endpoints. Those endpoints are not implemented in this phase. Current garage and team routes enforce their applicable permissions on the server.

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

The signed-in user shape is `{id,email,displayName,locale}`. Each garage summary is `{id,name,currency:"USD",role,permissions}`. Display names allow up to 120 characters, garage names 160, and email addresses 254. JSON bodies are limited to 16 KiB.

### Invited staff

An owner creates an invitation and shares its garage ID and token. The system does not send that message automatically. Invitations expire after seven days, are bound to the named email and can be accepted once. Issuing a replacement invalidates earlier unused invitations for that email in the same garage.

A new user submits registration with `invitation:{garageId,token}` instead of `garageName`. Account creation, membership, invitation acceptance and session creation commit together. An existing user signs in with the invited email and calls the acceptance endpoint. An invitation never changes the role of an account that is already a member.

Unused invitations created by an owner are invalidated if that owner is removed or demoted. Removing a member also invalidates unused invitations addressed to that member. No invitation token is stored in plaintext or written into audit details.

## Verification

```sh
npm run typecheck --workspace @dakzo/api
npm run test --workspace @dakzo/api
```

The database suite requires `TEST_DATABASE_URL` to name an explicit disposable PostgreSQL database with migration/role administration privileges:

```sh
npm run test:db --workspace @dakzo/api
```

The suite creates a separate restricted runtime login, makes actual HTTP requests, verifies persisted state and removes its generated fixtures and role afterward. It fails when the test database variable is missing. It covers session revocation and expiry, origin/CSRF enforcement, invitation registration and replay, cross-garage access, role changes, final-owner concurrency, request limits and audit contents.

## Implementation references

- [Node.js 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html)
- [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

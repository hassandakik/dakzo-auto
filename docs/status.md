# Implementation status

## Delivered foundation

- Repository and npm workspace structure
- Responsive demonstration web application
- English, Arabic and French interface foundation
- Expo mobile starter
- Shared invoice and inventory calculations
- Explicit diagnostic simulator
- Development API metadata and simulated scan route
- Local verification and GitHub Actions workflow

## Phase 2 completed

- PostgreSQL-backed users, sessions, garages and memberships
- Owner, manager, technician and viewer roles, checked on the server
- Multiple garages per account, garage settings and team management
- Single-use, email-bound staff invitations and invited account creation
- Session restoration, logout, password hashing and CSRF protection
- Transactional protection for the last garage owner
- Garage audit events and restricted database access
- Ordered, checksummed migrations and tenant isolation on 14 tables
- English, Arabic and French account screens with responsive RTL support
- Repeatable local database preparation with separate application credentials
- A generated phase progress bar, roadmap and CI consistency check

Account and team changes are saved in PostgreSQL. The existing workshop records remain fictional browser data: signing in does not upload those records. The schema includes the upcoming business tables, but their authenticated transaction endpoints are a later phase.

## Verification

The current local checks include 57 unit/domain/client/setup tests and 28 real PostgreSQL integration tests. Database checks use a restricted application login and cover tenant isolation, rollback, cross-garage relationships, invitation replay, session revocation, role changes and concurrent final-owner protection. An idle database connection failure is also tested to ensure the pool recovers without exiting the API process.

Browser verification against real PostgreSQL passed owner registration, garage switching and renaming, invited technician registration, permission changes and removal, session persistence, logout and login, and an unavailable-account-service fallback. The account interface was checked in English, French and Arabic; the Arabic layout fit a 390-pixel viewport. No unexpected browser or API errors were observed. These development-browser checks do not replace native device testing.

[GitHub CI passed on the Phase 2 implementation](https://github.com/hassandakik/dakzo-auto/actions/runs/49266058881), including TypeScript, the unit and PostgreSQL tests, the generated-progress check and the web build. The implementation commit is `80835f89b2c9c087d635012b3909affb38cc5c98`. See [the roadmap](roadmap.md) for the completed phases and remaining work.

## Work remaining

- Full screen-design review and complete production workflows
- Persistent garage operations: customers, vehicles, appointments, jobs and documents
- Production inventory, payments and financial document lifecycle
- Signed-in native mobile workflows and device storage
- Real Bluetooth connection and adapter testing
- Verified vehicle diagnostics and manufacturer access
- Any real coding operation
- Automatic synchronization between devices
- Real mobile builds and device testing
- Account recovery, email verification and release operations
- Public app distribution and subscriptions

The web and mobile development work must not be described as a production diagnostic application. The 2013–2027 range remains a target.

## Deployment

This repository is used for source and CI. No external application deployment is included.

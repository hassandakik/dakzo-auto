# DAKZO Auto

Vehicle diagnostics, supported coding and garage management for iPhone, Android and web.

## Delivery progress

![DAKZO Auto delivery progress](docs/progress.svg)

See [the delivery roadmap](docs/roadmap.md) for completed phases, remaining work and completion gates. The bar is updated after each completed phase.

## Current development stage

The signed-in web workshop uses PostgreSQL for garage accounts, customers, vehicles, appointments, jobs, estimates, invoices, payments and parts stock. Each garage starts empty. Owners and managers can manage financial records; technicians and viewers receive the operational records their roles permit.

Issued invoices preserve their customer, vehicle and line details. Payment and stock corrections retain the original transactions and record linked reversals. Retried changes use operation IDs, and conflicting edits require review before they can overwrite newer values.

An explicit demonstration mode contains separate fictional records and simulated diagnostic readings. Real vehicle communication, native local records and automatic synchronization remain later phases. The saved web workshop needs a working API connection.

The mobile workspace is an Expo starter. It needs real iPhone and Android testing and a native Bluetooth integration before it can communicate with an adapter.

## Product direction

- English, Arabic and French interfaces
- Diagnostics, reports and individually verified coding functions
- Customers, appointments, jobs, USD invoices, payments and parts inventory
- Offline workflows with automatic synchronization
- Separate garage accounts for a later commercial release

The vehicle coverage goal is 2013–2027. Actual support will be recorded by vehicle, module, software version and function. The initial code does not establish vehicle coverage.

## Workspaces

| Workspace | Purpose |
|---|---|
| apps/web | Authenticated workshop, garage accounts and separate fictional demonstration |
| apps/mobile | Expo and React Native starter for iPhone and Android |
| apps/api | Account, team and workshop transaction API plus diagnostic simulation |
| packages/core | Shared workshop contracts, money calculations and diagnostic simulator |
| packages/database | PostgreSQL migrations, tenant isolation and restricted runtime access |
| docs | Architecture, implementation status and product requirements |

## Development

Use Node.js 24 and npm. Install the lockfile dependencies from the repository root.

```sh
npm ci
npm run dev:web
```

Run the development API or mobile workspace in a separate terminal.

```sh
npm run dev:api
npm run dev:mobile
```

The normal web application uses the API and PostgreSQL. Use **Explore demonstration** to open the fictional browser-only workspace. Demonstration data is never imported automatically into a signed-in garage.

The API binds to localhost by default. Follow [local account and database setup](docs/local-development.md) to run the saved workshop. The supplied setup generates local credentials, applies migrations, prepares a restricted database role and preserves existing configuration. Run `npm run db:prepare` when upgrading an existing Phase 2 database.

## Verification

```sh
npm run check
```

The check command verifies the phase tracker, TypeScript, domain/account/workshop client tests, saved-data regressions and the web production build. GitHub Actions also runs `npm run test:db` against a temporary PostgreSQL 17 service to test migration upgrades, account persistence, garage isolation, transaction retries, conflicting edits, concurrent payments and stock, corrections and role boundaries. These checks do not build signed native applications or prove real vehicle compatibility.

## Planning

See [the delivery roadmap](docs/roadmap.md), [product scope](docs/product-scope.md), [architecture](docs/architecture.md), [garage operations](docs/phase-3-garage-operations.md) and [implementation status](docs/status.md). The full screen design remains a continuing design task.

No production deployment is configured.

# DAKZO Auto

Vehicle diagnostics, supported coding and garage management for iPhone, Android and web.

## Delivery progress

![DAKZO Auto delivery progress](docs/progress.svg)

See [the delivery roadmap](docs/roadmap.md) for completed phases, remaining work and completion gates. The bar is updated after each completed phase.

## Current development stage

This repository contains the application foundation, a demonstration workshop and a PostgreSQL-backed account area. Garage accounts, sessions, memberships and permissions use the API. Workshop jobs, invoices and diagnostic screens still use fictional local records and simulated readings.

Real vehicle communication, persistent business transaction endpoints and automatic cloud synchronization remain later phases.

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
| apps/web | Responsive workshop demonstration and persistent garage accounts |
| apps/mobile | Expo and React Native starter for iPhone and Android |
| apps/api | Account, session, garage and team API plus diagnostic simulation |
| packages/core | Shared types, money calculations, stock movements and diagnostic simulator |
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

The web prototype stores its demonstration workshop records in the current browser. Its Garage account screen uses the API and PostgreSQL. These two data paths remain separate until persistent garage operations are implemented.

The API binds to localhost by default. To run real account workflows, follow [local account and database setup](docs/local-development.md). The supplied setup generates local credentials, prepares a restricted database role and preserves existing configuration.

## Verification

```sh
npm run check
```

The check command verifies the phase tracker, TypeScript, domain/account tests, saved-data regressions and the web production build. GitHub Actions also runs `npm run test:db` against a temporary PostgreSQL 17 service to test migrations, account persistence, permissions and garage isolation. These checks do not build signed native applications or prove real vehicle compatibility.

## Planning

See [the delivery roadmap](docs/roadmap.md), [product scope](docs/product-scope.md), [architecture](docs/architecture.md) and [implementation status](docs/status.md). The full screen design remains a continuing design task.

No production deployment is configured.

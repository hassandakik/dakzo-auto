# DAKZO Auto

Vehicle diagnostics, supported coding and garage management for iPhone, Android and web.

## Delivery progress

![DAKZO Auto delivery progress](docs/progress.svg)

See [the delivery roadmap](docs/roadmap.md) for completed phases, remaining work and completion gates. The bar is updated after each completed phase.

## Current development stage

The signed-in web workshop uses PostgreSQL for garage accounts, customers, vehicles, appointments, jobs, estimates, invoices, payments and parts stock. Each garage starts empty. Owners and managers can manage financial records; technicians and viewers receive the operational records their roles permit.

Issued invoices preserve their customer, vehicle and line details. Payment and stock corrections retain the original transactions and record linked reversals. Retried changes use operation IDs, and conflicting edits require review before they can overwrite newer values.

The native iPhone and Android application adds secure sign-in, encrypted local records and customer, vehicle, appointment and job drafts. Drafts are sent manually, retain their original request after an uncertain response and preserve linked local records. Financial documents and inventory are readable according to the user's role; financial commands remain in the web workshop.

Phase 5 adds foreground Bluetooth discovery and the documented OBDLink CX connection profile, including permission handling, adapter identification, bounded command framing and manual recovery. Physical CX/vehicle validation remains pending because the adapter has not yet been purchased. See [adapter implementation](docs/phase-5-adapter-connection.md) and [physical acceptance](docs/phase-5-hardware-validation.md).

Phase 6 adds a bounded standard CAN emissions engine with per-ECU fault codes, supported readings, VIN and freeze-frame data. Native captures are checkpointed in encrypted storage and uploaded explicitly; the web dashboard reads saved results. The implementation is awaiting physical comparison with a reference tool and has zero qualified vehicle configurations. See [diagnostic engine](docs/phase-6-diagnostics.md) and [reference validation](docs/phase-6-reference-validation.md).

An explicit demonstration mode contains separate fictional records and simulated diagnostic readings. Verified coding and automatic synchronization remain later phases. The saved web workshop needs a working API connection. Mobile offline access lasts only until the last validated session expiry; reconnecting refreshes permissions and does not submit drafts or diagnostic results automatically.

The mobile application requires a custom native build with SQLCipher, SecureStore and the BLE native module. Expo Go does not provide this application's native configuration. See [mobile development](apps/mobile/README.md) and [verification status](docs/status.md).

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
| apps/mobile | Native accounts, encrypted local records, guarded CX captures and separate demonstration |
| apps/api | Account, team, workshop transactions and append-only diagnostic evidence |
| packages/core | Workshop contracts, money calculations, bounded OBD decoding and separate simulator |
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

The check command verifies the phase tracker, TypeScript, domain/account/workshop/mobile tests, real file-based SQLite regressions, adapter protocol/lifecycle tests and the web production build. GitHub Actions also runs `npm run test:db` against a temporary PostgreSQL 17 service and exports Android/iOS bundles. A separate native workflow builds the test application on Android and iPhone simulators, verifies encrypted persistence through a process restart, calls the compiled Bluetooth module without accessing a radio, and exercises the real native interface. Neither workflow deploys an application or establishes physical Bluetooth/vehicle compatibility. Current results and remaining gates are recorded in [implementation status](docs/status.md).

## Planning

See [the delivery roadmap](docs/roadmap.md), [product scope](docs/product-scope.md), [architecture](docs/architecture.md), [garage operations](docs/phase-3-garage-operations.md), [mobile records](docs/phase-4-mobile-records.md) and [implementation status](docs/status.md). The full screen design remains a continuing design task.

No production deployment is configured.

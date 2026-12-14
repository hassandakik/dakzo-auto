# DAKZO Auto

Vehicle diagnostics, supported coding and garage management for iPhone, Android and web.

## Current development stage

This repository contains the initial application foundation and a demonstration workflow. The web prototype uses fictional records and simulated diagnostic data. There is no connection to a real vehicle, production authentication, shared database or cloud synchronization yet.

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
| apps/web | Responsive React demonstration of the garage workflow |
| apps/mobile | Expo and React Native starter for iPhone and Android |
| apps/api | Local development API with a simulated scan and capability metadata |
| packages/core | Shared types, money calculations, stock movements and diagnostic simulator |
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

The web prototype stores its demonstration records on the current browser. It does not upload customer records or simulate successful cloud synchronization.

The API binds to localhost by default and has no customer-data endpoints. Its implemented routes are GET /health, GET /api/v1/capabilities and POST /api/v1/demo/scan.

## Verification

```sh
npm run check
```

The check command runs TypeScript validation, meaningful domain/API tests and the web production build. GitHub Actions uses the same checks. These checks do not build signed native applications or prove real vehicle compatibility.

## Planning

See [the product scope](docs/product-scope.md), [architecture](docs/architecture.md) and [implementation status](docs/status.md). The full screen design remains a continuing design task.

No production deployment is configured.

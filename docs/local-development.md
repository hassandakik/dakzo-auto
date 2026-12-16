# Local account and database development

The saved garage workshop requires the API and PostgreSQL. The separate fictional demonstration can run with `npm run dev:web` alone. Existing demonstration jobs remain in that demo; signing in does not upload or synchronize them.

## Requirements

- Node.js 24 and npm
- PostgreSQL 17, or Docker with Compose for the supplied local database configuration

## Start a local database

From the repository root:

```sh
npm ci
npm run configure:local
docker compose up -d --wait
npm run db:prepare
```

The configuration command creates an ignored `.env` with separate generated database credentials. It preserves an existing `.env`. The database container listens on loopback and stores its data in a named local volume. `db:prepare` creates a restricted application role when needed, applies migrations, grants its table access and verifies the runtime role. Repeating the preparation command preserves existing records and previously applied migrations.

The generated configuration enables registration for the local development application. The repository's example configuration leaves it disabled. After starting the application, create your own first account through the Garage account screen. There is no built-in owner account or shared application password.

Start the API and web application in separate terminals:

```sh
npm run dev:api
```

```sh
npm run dev:web
```

Open `http://127.0.0.1:5173`, matching the Vite terminal link. The web development server proxies `/api` requests to the local API. Keep `APP_ORIGIN` consistent with the exact browser origin. Using `localhost` instead of `127.0.0.1` changes that origin and requires the corresponding configuration change.

## Using an existing local PostgreSQL installation

Use a dedicated DAKZO database. Set the values documented in `.env.example`, including separate migration and runtime connection URLs. Both URLs must identify the same database. The runtime role name and generated password must match its URL. Then run `npm run db:prepare` and start the API and web application.

Connection credentials must be URL-encoded when they contain reserved characters. The preparation helper validates both URLs before changing the database. It accepts TLS query options (`sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `sslnegotiation`); the host, port, account and database must be specified in the URL itself.

Migration credentials are used by preparation commands. The API uses the restricted runtime URL. Do not use a PostgreSQL superuser as the application's normal connection.

## Verification

```sh
npm run check
```

This runs the progress consistency check, all workspace and script TypeScript checks, unit tests, saved-data regressions and the web build.

`npm run test:db` additionally requires `TEST_DATABASE_URL` pointing to a dedicated disposable PostgreSQL database through a test administrator with role-creation and database-creation permission. The database and API suites create restricted roles for their checks and clean their own fixtures. The migration-upgrade test creates and removes an additional disposable database. The command fails if the test URL is absent. GitHub Actions provides its own temporary PostgreSQL 17 service and runs this gate automatically.

## Upgrading an existing Phase 2 or Phase 3 database

Run `npm run db:prepare` with the existing local configuration before starting the updated API. It applies outstanding migrations, preserves existing accounts and records, continues existing standard document references and updates the restricted application's grants. Migration `002` adds the workshop transaction protections; migration `003` tags web/native sessions without changing earlier migration checksums or invalidating existing web sessions. The API refuses an incomplete native-session schema.

The authenticated workshop begins empty until you create its real records. Select a garage, add a customer and vehicle, then use appointments or jobs to start work. Invoices, payments and stock movements save through the API. The separate demo does not supply those records.

## Native application development

See [the mobile README](../apps/mobile/README.md) for custom native builds and server configuration. SQLCipher and SecureStore require a native application containing the configured modules; the ordinary Expo Go application is insufficient. The iPhone simulator can use the Mac's loopback API. An Android emulator can use `adb reverse tcp:4100 tcp:4100` for the default local API. Physical phones need a reachable development service; normal release configuration requires HTTPS.

The native acceptance workflow uses an explicit `EXPO_PUBLIC_NATIVE_SMOKE=1` build flag and the separate `com.dakzo.auto.smoke` bundle identifier. Its temporary database, test API and fictional customer records exist on the CI runner only. The workflow builds Android and iOS native applications, kills/restarts their processes, independently checks PostgreSQL for duplicate records, and runs local Maestro interface checks. It does not upload native binaries, publish an app, use Maestro Cloud or contact a production database.

The developer's HP can run the API, PostgreSQL and Android development tools. iOS native builds require the Mac and Xcode. CI verification complements physical-phone and workshop trials; those trials remain part of the owner/technician pilot.

## Team onboarding

The account area can create an invitation and display its joining information once. Share it through your chosen channel. The application does not send emails. A new staff member can register using a valid invitation, or an existing user can accept it while signed in. Invitations are scoped to a garage, bound to the invited email and limited to one successful use.

## Stopping local services

Stop the web and API terminals normally. `docker compose stop` stops the database while retaining its local data. Local setup does not deploy an application or create a cloud database.

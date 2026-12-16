# Phase 4: mobile accounts and local records

## Goal

Bring the authenticated garage to native iPhone and Android applications, with durable local records, explicit offline drafts and safe manual reconciliation. The saved mobile application begins with real server records; its simulator remains a separate demonstration.

## Scope

- Native registration, invited registration, sign-in, session restoration and logout.
- Garage selection and fresh server permissions when a connection is available.
- Customer, vehicle, appointment and job records, including operational creation, editing and notes.
- Role-filtered reading of estimates, invoices, recorded payments, parts stock and history.
- Structured encrypted SQLite records, separated by API origin, account and garage.
- Linked local customer, vehicle and job drafts that survive an application restart.
- Explicit local, prepared, uncertain, conflict and confirmed states. Each manual retry keeps the original operation identity and body.
- English, French and Arabic screens with readable native forms and RTL layout.

Financial and lifecycle commands already available in the web workshop remain available there. Automatic cross-device/background synchronization is Phase 9. Real diagnostic transport and vehicle commands remain Phases 5–8.

## Authentication and local access

Native sessions use opaque bearer credentials stored in the operating system's secure store. The API distinguishes native sessions from web cookie sessions; credentials cannot cross those transports. Native writes retain session-bound CSRF and the same garage permissions and transaction rules as the web.

Local access is derived from the last validated account and its known session expiry. Offline access must never be represented as a fresh server authorization. An observed access removal or role reduction removes unauthorized cached records, including finance. Expired sessions require reauthentication. Credentials and database keys must not be stored in the record database, application logs, source control or test reports.

The SQLite native adapter must verify SQLCipher is present before creating any tables. A missing encryption module is an error, not a reason to create a plaintext database. Transactions use the same initialized connection and serialized access so the encryption key and foreign-key settings remain effective.

## Offline work and reconciliation

Local drafts are distinct from confirmed server records. A locally created vehicle can reference its locally created customer, and a local job can reference that vehicle. Unresolved dependencies block transmission until a manually submitted parent has a confirmed server identity.

Reconnection does not submit drafts automatically. Before a manual transmission, the app durably stores the operation ID and exact request. A dropped response leaves that request uncertain across process restarts. A later retry uses the same operation. A version conflict preserves the draft and requires review of the newer server record before a new operation is prepared.

## Verification gates

1. Native/web authentication isolation and existing web/database regression checks.
2. Real SQLite migrations, scoped records, durable drafts, linked identity mapping, rollback, expiry, role/access changes and retry tests.
3. Mobile API/controller validation for transport, stale responses, identity changes, offline state and uncertain outcomes.
4. Android and iOS JavaScript exports and actual native builds with SQLCipher and SecureStore enabled.
5. Native Android emulator and iOS simulator acceptance: register, persist linked offline drafts, disconnect/reconnect without automatic upload, drop a committed response, terminate and relaunch the app, restore credentials and SQLite state, retry the same operation once and verify server records.
6. Native interface/language checks and recorded remaining physical-device pilot checks.

The CI test app has a separate bundle identifier and an explicit build flag. It talks only to an isolated runner API with fictional records. It is not an app-store or production deployment.

## Technical references

- [Expo SDK 58 SQLite and SQLCipher](https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/)
- [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)
- [Expo local native builds](https://docs.expo.dev/more/expo-cli/)
- [GitHub runner images](https://github.com/actions/runner-images)

Completion evidence is recorded in [implementation status](status.md) and [the delivery roadmap](roadmap.md).

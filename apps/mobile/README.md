# DAKZO Auto native app

Phase 4 connects the iPhone and Android app to real garage accounts. The production entry opens authentication and saved workshop records. The previous fictional workshop and diagnostic simulator remain available through **Open simulator demo**, with a separate screen and no access to account data.

## Current scope

| Area | Native behavior |
| --- | --- |
| Accounts | HTTPS server setup, sign-in, permitted registration, invitation acceptance, session restoration, garage selection and sign-out |
| Customers and vehicles | Read, search, create and edit, including notes and linked local customer/vehicle records |
| Appointments | Read, create and edit booked appointments, valid local date/time entry and related vehicle/job selection |
| Jobs | Read, create and edit complaint, notes and supported working states; technician edits retain the vehicle link |
| Device drafts | Encrypted local creates/edits, explicit per-draft send, dependency ordering, conflict review, frozen retries after an uncertain response |
| Parts and financial records | Read stock quantities/movements, estimates, invoices, line items, payments and reversals according to the current role |
| Activity | Most recent saved workshop activity; full audit history remains on the web dashboard |
| Diagnostics | Explicit standard CAN emissions capture, per-ECU results, encrypted checkpoints, interrupted-capture retention and manual data upload |
| Languages | English, French and Arabic; mirrored Arabic rows/navigation and readable right-to-left forms |

Archiving, appointment check-in, job closure/reopening, document issuance, payments/reversals, inventory adjustments, printing, team administration and the full audit browser remain web dashboard workflows. This phase does not claim complete command parity with the web application.

Automatic synchronization belongs to Phase 9. The CX connection and standard CAN diagnostic engine are implemented in Phases 5 and 6 and await physical/reference validation. Individually verified coding and OEM module profiles remain later work. The separate simulator produces fictional results only.

## Adapter connection

Owners, managers and technicians with `diagnostics:run` permission have an **Adapter** tab. Opening the tab loads no radio and requests no Bluetooth permission. **Find adapters** explicitly requests the platform permissions and searches for the CX UART service for up to 20 seconds. Select a candidate to stop scanning and connect; the app then checks the reported Device Information values and performs its adapter-only handshake before showing **Adapter ready**.

The profile uses `react-native-ble-manager` 14.1.0 and the CX's documented BLE UART characteristics. Device names and GATT identity are compatibility signals, not authenticity guarantees. `ATZ`, `ATE0`, `ATL0`, `ATI`, `STI` and `STDI` initialize and identify the adapter. The Adapter screen contains no arbitrary command entry and sends no vehicle diagnostic request. Phase 6 obtains a separate exclusive capability for its closed read-only command profile.

## Standard emissions capture

1. Save the vehicle in the garage and download its current record. Local vehicle drafts must be sent before they can identify a capture.
2. Connect the documented CX through **Adapter**, then open **Diagnostics**. Choose the saved vehicle, an optional matching job, and the documented CAN protocol. The engine does not probe protocols automatically.
3. Start an explicit capture while parked under the vehicle/reference procedure. Each complete reply is checkpointed before the next request. The finite profile reads only advertised parameters, plus stored/pending/permanent emissions codes, VIN support and freeze-frame zero.
4. Review each ECU separately, including absent/negative/malformed replies and VIN disagreement. A valid empty code response differs from no response. Readings are timestamped snapshots; there is no unattended polling.
5. Upload a saved terminal capture explicitly when online. Retrying an uncertain upload sends the same immutable data and operation identity. It never reconnects to the vehicle. The web Diagnostics page reads the shared result.

Cancellation, app backgrounding, changed account/garage access, timeouts and lost framing close the command lease. Reopening retains interrupted evidence without resuming a command. Refresh downloads the newest 1,000 shared captures in bounded pages while preserving existing local captures; older shared history is paginated on the web.

This profile covers standard emissions OBD, not manufacturer-specific radar/ABS/SRS/TPMS access. Physical qualification remains **unverified** for every configuration until the [reference checklist](../../docs/phase-6-reference-validation.md) is completed. The CI-only injected serial fixture carries `source: fixture`, has a visible banner, and never changes this qualification.

The serial layer waits for acknowledged writes and the interpreter's response prompt. It limits payloads to 20 bytes per write, bounds its queue and buffers, and closes after an ambiguous timeout, cancellation or malformed response. A blank carriage return is never used because it repeats the previous adapter command. Explicit reconnect starts a new connection and handshake; previous work is never replayed.

Backgrounding, sign-out, expiry, changed account/server/garage scope and loss of diagnostic permission close the link. Returning to the foreground starts no scan or connection. Temporary iOS permission-dialog inactivity is handled separately from backgrounding. Within the running application instance, elapsed session deadlines survive wall-clock rollback and repeated publication of the same offline grant. If native cleanup cannot be confirmed, the controller blocks further connection attempts until the application is restarted.

A valid offline session can use the local Bluetooth connection without internet. Internet status remains separate from Bluetooth status; this does not upload garage drafts. Android 12+ requests nearby-device scan/connect permissions. Earlier Android versions use the required foreground location permission for BLE discovery. The app requests no background Bluetooth mode or background-location access.

**Physical validation remains pending:** the planned CX has not been purchased. Use [the physical acceptance checklist](../../docs/phase-5-hardware-validation.md) when it arrives, recording both a real iPhone and Android result. **Adapter ready** describes the identified adapter connection; it is not a vehicle scan or a claim of diagnostic/coding coverage.

## Start a native development build

Run dependency installation from the repository root:

```sh
npm ci
npm run dev --workspace @dakzo/api
```

Use the existing local API/database configuration in [local development](../../docs/local-development.md). For normal development on either platform, configure a reachable HTTPS origin with a certificate trusted by the phone or simulator:

```sh
EXPO_PUBLIC_API_URL=https://garage.example.com npm run ios --workspace @dakzo/mobile
EXPO_PUBLIC_API_URL=https://garage.example.com npm run android --workspace @dakzo/mobile
```

You can also leave `EXPO_PUBLIC_API_URL` unset and enter the server in the app. A physical phone cannot reach the development computer through the phone’s own `localhost`. Use a reachable HTTPS development endpoint for physical-phone work.

These commands require a macOS/Xcode iOS environment or a configured Android SDK/emulator. The repository’s Expo config plugins enable SQLCipher and SecureStore. **Expo Go is not supported.** Before creating any account tables, the app verifies `PRAGMA cipher_version`; ordinary unencrypted SQLite fails closed. Plugin changes require rebuilding the native application.

For the physical Phase 5 checklist, connect and unlock the phone, then select it explicitly:

```sh
EXPO_PUBLIC_API_URL=https://garage.example.com npm run ios --workspace @dakzo/mobile -- --device
EXPO_PUBLIC_API_URL=https://garage.example.com npm run android --workspace @dakzo/mobile -- --device
```

Replace the example origin with your reachable development API. iPhone installation requires the phone's trust/development setup and a development signing team in Xcode; Android installation requires USB debugging and authorization of the development computer. Use the normal application build with `EXPO_PUBLIC_NATIVE_SMOKE` unset. The CI smoke application is an isolated test fixture, not the build for physical adapter acceptance. Record the actual application commit and phone details in [the hardware checklist](../../docs/phase-5-hardware-validation.md).

### Development network limits

Normal release clients accept HTTPS origins only. In development, the [client origin validator](src/mobile-api.ts) also accepts explicit localhost and private IP HTTP addresses. Passing this validation does not establish that the operating system will allow or route the connection.

| Build | Verified configuration and usage |
| --- | --- |
| Android Debug / Debug Optimized | The generated `app/src/debug/AndroidManifest.xml` and `app/src/debugOptimized/AndroidManifest.xml` explicitly replace `android:usesCleartextTraffic` with `true`. These debug overlays take precedence over the normal main manifest's `false` value. With the API listening on the development computer's port 4100, `adb reverse tcp:4100 tcp:4100` routes device `http://127.0.0.1:4100` to that service. |
| Normal iOS Debug / Release | Both configurations use the generated `Info.plist` with `NSAllowsArbitraryLoads=false` and `NSAllowsLocalNetworking=true`. Installed Expo fetch uses the system `URLSession` and adds no development-only ATS bypass. Use reachable HTTPS; private-LAN HTTP is not a verified cross-version development guarantee. |
| Isolated native CI fixture | The separate `com.dakzo.auto.smoke` bundle and `EXPO_PUBLIC_NATIVE_SMOKE=1` entry permit only `http://127.0.0.1:4100` in the smoke controller. Android uses the reverse-port route above; iOS targets the runner's simulator loopback. The recorded Android and iPhone native storage/restart and UI checks exercised these exact HTTP routes. Passing per-platform evidence is tracked in [project status](../../docs/status.md); these fixture results do not certify arbitrary LAN addresses in normal builds. |

Android documents its [manifest merge priority and override rules](https://developer.android.com/studio/build/manage-manifests). Apple's [local networking exception documentation](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking) describes OS-version differences, including changes to IP-address handling in iOS 17. Keep the production transport restrictions unchanged; use the CI smoke flag only with the disposable native acceptance harness.

## Authentication and device storage

The native API uses opaque bearer sessions, separate from browser cookie sessions. Requests use `expo/fetch` with cookies omitted and redirects rejected. Mutations include the session-bound CSRF token. Server configuration accepts an origin rather than a URL with credentials, query parameters or page paths.

Bearer and CSRF credentials live in native SecureStore. Garage/account metadata, workshop snapshots, local changes, operation identities and local-to-server mappings live in a per-origin, per-user SQLCipher database. Each database has a random 256-bit key held separately in SecureStore. The native driver uses one connection; the storage layer serializes its transactions. Passwords are cleared from form state after authentication and never enter local storage.

Offline access ends at the session’s known expiry (the API issues eight-hour sessions). Device storage does not extend that deadline. The stored credential binds the exact garage memberships, roles and permissions of its last successful authorization cache. An older credential without that binding requires one online refresh. Known access changes replace visible scope immediately; unsuccessful authorization persistence locks access instead of reopening an older privileged cache. Revocation locks the encrypted account while preserving uncertain operation identities for later authorized reconciliation. A newly verified server role removes forbidden financial data and revoked-garage records.

The app displays **Server verified** or **Saved records · offline**, the last access check, snapshot time and offline expiry. Cached access is the last verified authorization; remote revocation cannot be discovered without connectivity. On foreground return, the app revalidates when online mode is active, without automatically sending drafts.

## Local work and explicit reconciliation

1. Save a new or edited record with **Save on this device**. It appears with a local draft label and is not yet a committed garage record.
2. A local customer can be selected for a local vehicle; that vehicle can be selected for a local job or appointment.
3. Reconnect and refresh to revalidate authorization and fetch current records. This sends no draft.
4. Open **Device drafts**, review the details, and send each draft explicitly. Send parent customer/vehicle/job records before dependent drafts. Acknowledged server identifiers replace local references durably.
5. When a response is lost after sending, the app labels the outcome unknown and freezes the original body and operation ID. Reconnecting and retrying that original operation retrieves its receipt rather than creating a duplicate. Editing and discarding are unavailable while an outcome remains uncertain.
6. A version conflict retains the entered values. Refresh, compare them to the latest server record, and explicitly keep the reviewed values as a new local attempt. That action does not send automatically; a changed version during review requires renewed review.

Drafts and notes are useful working records, not stock reservations or issued financial documents. Server business validation still applies when a draft is sent. Deleting an editable local draft is blocked when other drafts depend on it.

**Sign out & clear this device** first revokes the server session, then removes this account’s device records and keys. The confirmation warns that drafts in all of that account’s garages are removed. **Forget account on this device** supports explicit local removal without connectivity; an unreachable server session retains its existing expiry rather than being claimed revoked. Review or export needed work before device cleanup.

## Verification

```sh
npm run typecheck --workspace @dakzo/mobile
npm test --workspace @dakzo/mobile
npm run export:platforms --workspace @dakzo/mobile
```

Unit/integration checks exercise the strict native client, lifecycle controller, real file-backed SQLite store, authorization failures, expiry, stale scope, local relationships, calendar validation, lost responses, idempotent manual retries and conflict review. Node SQLite tests verify storage behavior; they do not establish native encryption by themselves.

The [native CI workflow](../../.github/workflows/mobile-native.yml) builds actual native release test applications for an Android emulator and iOS simulator. The smoke entry calls through the installed BLE module without starting the radio, checks actual SecureStore and SQLCipher, rejects a deliberately wrong encryption key, saves linked records offline, loses a real committed HTTP response, and stops at a persisted `restart-ready` checkpoint. The external runner kills and relaunches the app process. The second process restores credentials and encrypted drafts, retries the original operation and reconciles relationships. It then runs synthetic OBD replies through the production command channel and decoder, saves a fixture capture, and stops at a second persisted checkpoint. The runner kills and relaunches again. Only this third process can report success after restoring the capture without vehicle replay, retrying a lost diagnostic-upload response, enforcing expiry/isolation and signing out. A separate gateway independently checks PostgreSQL counts and operation receipts. Maestro then exercises real translated auth, the actual idle adapter controls, translated fixture diagnostic results and native create/save/send screens.

The smoke receiver receives only platform, stage, bounded check labels and error codes. It receives no bearer tokens, passwords or customer payloads. Fixtures use fictional data in a disposable loopback database. This entry is not part of normal startup.

Native acceptance evidence and the current phase status are maintained in [project status](../../docs/status.md), [Phase 4 records](../../docs/phase-4-mobile-records.md) [Phase 5 records](../../docs/phase-5-adapter-connection.md) and [Phase 6 records](../../docs/phase-6-diagnostics.md). JavaScript exports and unit tests are not substitutes for the native execution gates. The physical CX/iPhone/Android connection checklist is a separate Phase 5 completion requirement; broader physical-phone accessibility, device backup/restore and workshop acceptance remain pilot work.

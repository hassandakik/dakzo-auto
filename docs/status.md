# Implementation status

## Delivered foundation

- Repository and npm workspaces, shared types and calculations
- Responsive web interface in English, French and Arabic, including RTL
- Expo mobile starter
- Separate fictional workshop demonstration and diagnostic simulator
- Local verification, GitHub Actions and generated phase progress tracking

## Phase 2 completed

- PostgreSQL-backed users, sessions, garages and memberships
- Owner, manager, technician and viewer roles, enforced by the API
- Multiple garages, garage settings, team management and single-use invitations
- Session restoration, logout, password hashing and CSRF protection
- Concurrent protection for the last garage owner
- Garage audit events, ordered migrations and restricted database credentials
- Repeatable local database preparation

## Phase 3 completed

The signed-in workshop now uses persistent garage records. It starts empty; the fictional demonstration is an explicit separate mode and is never imported automatically.

| Workflow | Delivered behavior |
|---|---|
| Customers and vehicles | Create, edit, search, archive and restore; retain linked records and history. |
| Appointments | Schedule, reschedule, cancel and check in with a linked job. Times use the device's local time zone. |
| Jobs | Assign work, retain concerns and notes, change work status, and explicitly close, cancel or reopen with the required conditions. |
| Estimates | Draft lines, sent/accepted/declined status, void and one-time invoice conversion. |
| Invoices | Server-calculated USD totals, immutable issued customer/vehicle/line details, print layout, void and replacement. |
| Payments | Partial or full payment, no overpayment and full corrections through retained reversals. |
| Parts and stock | Catalog, minimum quantity, receipts, job issues, on-hand balance and linked movement reversals. |
| History | Actor, time, action and readable field changes; cursor-based loading of older events and record-specific history. |

Business mutations commit atomically with their history and operation receipt. Identical retries reuse the original result. Changes to the same record use version checks; the interface keeps conflicting form values and offers an explicit review of the latest saved version. Concurrent payments cannot overpay an invoice, and concurrent part issues cannot make stock negative.

Closing a job requires an issued, fully paid invoice and no unfinished non-void invoice. A closed job must be reopened before correcting its invoices, payments or job stock. Invoice charges and physical stock movements are separate, so invoice issuance cannot deduct parts a second time.

Owners and managers can manage estimates, invoices and payments. Technicians and viewers do not receive those records or their financial history. Operational inventory access includes catalog selling prices. Server checks use the user's current membership, including before replaying an earlier operation.

The database has forced garage isolation on 17 tenant tables. Migration 002 upgrades the Phase 2 schema without changing migration 001. Issued documents and original payment/stock records are protected by database constraints, triggers and restricted grants.

## Phase 3 verification

Real-browser acceptance passed 18 checkpoints against PostgreSQL, covering the full customer-to-payment workflow, a complete invoice/payment/stock correction, lost-response payment retry, conflicting edits, record history, technician and viewer boundaries, multiple garages, persistence after reload, invoice printing, English/French/Arabic and API outages. The Arabic layout fit a 390-pixel viewport. Three of these recovery checks verified malformed successful responses, session expiry after a lost response, and recovery by the original owner after another user signs in. No unexpected browser or API errors were observed.

The final local gates passed: `npm run check` completed all workspace TypeScript checks, 77 setup/domain/API/client tests, the generated-progress check and the production web build. `npm run test:db` passed 59 real PostgreSQL tests (35 HTTP/API and 24 database tests), including migration upgrades and concurrent setup. No tests were skipped. [GitHub CI passed for Phase 3](https://github.com/hassandakik/dakzo-auto/actions/runs/49276425312) on implementation commit `3ebc9b1509ad1d5ea459b1ca5ccaad43aa73ee20`, including the same TypeScript, progress, unit, PostgreSQL and web-build gates. At that checkpoint, the roadmap recorded 3 of 12 phases complete, with 9 remaining.

## Phase 4 completed

The native iPhone and Android application now opens real garage accounts. The previous fictional simulator remains an explicit separate mode.

| Area | Implemented behavior |
|---|---|
| Native accounts | Registration when enabled, invited registration, sign-in, restored sessions, garage selection, invitation acceptance and sign-out. |
| Device credentials | Origin-scoped opaque credentials in SecureStore; native sessions are isolated from browser cookies, with bound CSRF and an absolute expiry. |
| Encrypted records | SQLCipher databases per server/account, garage-scoped records, strict migrations and no plaintext fallback. |
| Operational work | Search/read customers, vehicles, appointments and jobs; create/edit local records, multilingual notes and permitted job work status. |
| Linked drafts | Local customer → vehicle → job/appointment references, with explicit dependency ordering and durable confirmed server mappings. |
| Manual reconciliation | Save locally, inspect a draft, then explicitly send. Reconnect refreshes access and records without submitting drafts. |
| Interrupted saves | Persist the exact operation before sending; retain uncertain identity/body after process termination; retry without duplicating server records. |
| Conflict review | Preserve entered values and the displayed server version; require renewed review if a background refresh changes that version. |
| Role-filtered reading | Inventory, movements, estimates, invoices, recorded payments/reversals and recent activity according to the current garage role. |
| Languages | English, French and Arabic forms, labels, messages, currency/date presentation and mirrored RTL layouts. |

Fresh role reductions and garage removals purge unauthorized cached records. Confirmed revocation locks cached authorization while retaining encrypted uncertain operation identities for the original user to resolve after reauthentication. A credential-bound offline permission scope prevents a newly reduced role from reopening an older privileged cache after interrupted persistence. Explicit sign-out/device removal requires confirmation with the pending draft count and clears device account data.

Offline access is limited by the last validated session expiry. It cannot discover remote membership changes until reconnecting. Financial and lifecycle commands remain in the web workshop: financial document changes, payments, stock adjustments, archiving, appointment check-in, job closure/reopening, printing and full history. Automatic background/cross-device synchronization remains Phase 9.

### Phase 4 evidence

- `npm run check` passed all workspace/script TypeScript checks, the generated tracker check, **125 tests** and the web production build. Test counts: 4 setup, 16 API, 46 mobile, 28 web clients and 31 shared domain tests.
- Mobile tests include **16 actual file-based SQLite tests**, **15 controller tests**, **8 API-client tests** and **7 view-model tests**, covering persistence across reopen, linked records, scope/expiry, access changes, rollback, uncertain retries, stale responses and conflict review.
- `npm run test:db` passed **74 real PostgreSQL 17 tests**: 49 HTTP/API tests and 25 database tests, with no skipped tests. The cleanup of concurrently executing test roles now uses the same setup lock as migrations/grants.
- Android and iOS Metro/Hermes exports passed. Native prebuilds enable SQLCipher on both platforms, and smoke → normal regeneration restores the normal transport restrictions.
- [Standard CI passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49301280097) on `7b5e58791ed91355fa7f989b11f8a6f0b4ef84ac`; the [pull-request CI run](https://github.com/hassandakik/dakzo-auto/actions/runs/49301291909) also passed on that implementation. These runs include the native small-screen navigation, status-bar contrast and explicit keyboard-completion corrections.
- [Android native acceptance passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49301280062/job/151731507381) on `7b5e58791ed91355fa7f989b11f8a6f0b4ef84ac`, using an API 36 emulator. Its release test build passed all 14 storage/account checks, including an external process termination, offline restoration and exact retry after a committed response was lost. Independent PostgreSQL queries confirmed one linked customer, vehicle and job, three operation receipts and one customer-create event. Maestro then passed the translated sign-in screens and local customer save/review/send flow with zero failures; the server independently confirmed one additional UI-created customer and its single create event. The saved customer screen was inspected. The first attempt failed while unpacking Google's emulator SDK before the application ran; a scoped retry passed with unchanged source.
- [iPhone native acceptance passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49301280062/job/151693949836) on `7b5e58791ed91355fa7f989b11f8a6f0b4ef84ac`, using an iPhone 17 Pro simulator with iOS 26.5. Its release test build passed all 14 storage/account checks, including actual SecureStore/SQLCipher, external process termination, offline restoration and exact retry. Independent PostgreSQL queries confirmed one linked customer, vehicle and job, three operation receipts and one customer-create event. The complete Maestro UI flow passed with zero failures, including translated authentication, customer entry, local save, review and explicit send. PostgreSQL independently confirmed one additional UI-created customer and its single create event. The saved Arabic authentication and English workshop captures were inspected. Single-line forms expose explicit Done/blur behavior, scroll views dismiss on drag, and the UI flow verifies settled initial input and complete email/name values. Both the earlier keyboard-dismissal failure and fresh-runner Expo state-directory issue are resolved.

The native acceptance builds a separate test application with fictional records and an isolated API. It checks actual SecureStore and SQLCipher behavior, requires an external OS process termination/relaunch, verifies exact retries and linked records independently in PostgreSQL, then exercises native language/sign-in/customer-entry screens with local Maestro. It publishes verification reports and screenshots rather than application releases.

Both native jobs passed on the same implementation commit. Phase 4 is complete, bringing the roadmap to **4 of 12 phases complete, with 8 remaining**. Physical-phone and workshop trials remain part of the owner/technician pilot. Verification reports and fictional screenshots are attached to the native CI run with seven-day retention; this document preserves the results and implementation identity.

## Phase 5 software verified; physical acceptance pending

The native application now has an OBDLink CX connection screen in English, French and Arabic. Discovery starts only after an explicit action and the required phone permissions. The app lists nearby candidates, connects to a selected adapter, checks the documented services and reported identity, and displays **Adapter ready** after the identification exchange succeeds. Internet/account status and the Bluetooth connection have separate indicators.

The driver uses acknowledged writes, bounded operations and a serialized adapter-only command channel. Manual reconnect creates a fresh connection. Timeout, malformed data, cancellation, radio loss, backgrounding, sign-out, account/garage changes and elapsed authorization remove readiness and clean up the connection. Failed native cleanup prevents another connection until the application restarts. Within the running application instance, the elapsed permission deadline cannot be extended by moving the phone clock backward or republishing an expired offline grant.

Only connection setup and adapter identification are implemented here. Vehicle readings, fault requests and their interpretation belong to Phase 6. Verified coding belongs to Phase 8. A reported CX identity is not cryptographic proof that an adapter is genuine.

### Phase 5 verification checkpoint

- Final local `npm run check` passed all workspace/script TypeScript checks, the generated tracker check, **211 tests** and the production web build. Counts: 4 setup, 16 API, 132 mobile, 28 web clients and 31 shared domain tests. No tests were skipped.
- The 86 new mobile tests comprise 35 protocol, 23 native-driver contract, 21 controller/access and 7 connection UI tests. They include cancellation and late results, stalled cleanup, a resolved Android disconnect with a native failure status, monotonic expiry, unsupported identity and command framing without automatic replay.
- `npm run test:db` passed **74 real PostgreSQL 17 tests**: 49 HTTP/API and 25 database tests, with no skipped tests.
- Android and iOS Metro/Hermes exports, native prebuilds, dependency autolinking and BLE code generation passed locally.
- [Standard push CI](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036270) and [pull-request CI](https://github.com/hassandakik/dakzo-auto/actions/runs/49348052011) passed on Phase 5 implementation `d5268f2575bbe6a430d89ba37dad4eb1b3291483`, including fresh mobile bundle exports.
- [Android native acceptance passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036278/job/151861253240) on that implementation using an API 36 emulator. The release test app compiled BLE code generation and Java sources and passed **15 native checks**, including the real BLE bridge call, SecureStore/SQLCipher and an external process termination/relaunch. Independent PostgreSQL verification confirmed one linked customer, vehicle and job, three operation receipts and one customer-create event. Maestro passed with zero failures, including opening the adapter tab and the existing translated authentication/customer save-review-send flow. The UI flow independently created one additional customer with one create event. Artifact `16789407213` was downloaded and its SHA256 matched GitHub metadata; the reports and adapter-navigation screenshot were inspected.
- [iPhone native acceptance passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036278/job/151880559353) on the same implementation using an iPhone 17 Pro simulator with iOS 26.5. The release test app passed **15 native checks**, including the real BLE bridge call, SecureStore/SQLCipher and the external process termination/relaunch. Independent PostgreSQL verification confirmed one linked customer, vehicle and job, three receipts and one customer-create event. Maestro passed with zero failures, including adapter-tab navigation and the existing translated authentication/customer save-review-send flow; the UI-created customer and its single creation event were independently confirmed. Artifact `16792632949` was downloaded and its SHA256 matched GitHub metadata. The reports and adapter-navigation screenshot were inspected. Both platform captures show navigation into the adapter screen; the lower connection controls remain below their captured fold.
- The first iPhone attempt could not acquire a hosted Mac runner and was cancelled before any step ran. GitHub's annotations explicitly reported macOS arm64 capacity constraints. A scoped retry of only iPhone passed on unchanged source, retaining Android's passing result. [The native workflow completed successfully](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036278).
- Native acceptance now requires a call through the real BLE module bridge and visits the adapter connection screen, alongside the existing storage/account/restart and customer workflow checks. Emulator/simulator results explicitly record physical adapter testing as **not tested**.

All four Phase 5 software gates have passed. The user confirmed on 14 December 2026 that an adapter has not been purchased, so the [physical verification checklist](phase-5-hardware-validation.md) remains unexecuted. Phase 5 therefore remains **in progress**, with **4 of 12 phases complete and 8 remaining**, until the planned CX is tested with a physical iPhone, Android phone and vehicle. See the [implementation and evidence record](phase-5-adapter-connection.md) and [real-phone development build instructions](../apps/mobile/README.md#start-a-native-development-build).

## Phase 6 software implemented; iPhone UI and physical acceptance pending

The native app now offers explicit standard CAN emissions captures for a selected saved vehicle and optional matching job. It records supported parameters, stored/pending/permanent fault codes, VIN and freeze-frame zero per responding ECU. Unknown code descriptions remain unknown; absent replies are never shown as confirmed empty faults.

Captures are checkpointed to account-scoped encrypted storage. Cancelled or interrupted captures retain their evidence. Explicit result uploads use stable identities and append-only PostgreSQL records; an upload retry cannot send a vehicle command. The authenticated web Diagnostics page reads saved results in English, French and Arabic.

The catalog contains 14 parameter IDs and four curated fault descriptions. A capture is finite and timestamped; it is not continuous polling. The scope is generic CAN emissions diagnostics. OEM radar, ABS, SRS, TPMS, fault clearing and coding are not implemented by this engine.

### Phase 6 verification checkpoint

- [Pull-request CI run 49488360054 passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49488360054), job `152348596812`, for current revision `065a5ad2c6be37035dadc983ff8aa5d1686fa69d`: **317 software tests** (9 setup/script, 16 API, 189 mobile, 34 web and 69 shared core), **80 real PostgreSQL tests** (55 API and 25 database), all typechecks, progress verification, the web production build and Android/iOS Metro/Hermes exports. The full CI log confirmed zero failures and zero skipped tests across all seven groups. The separate [push CI run 49488353367](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353367) was canceled when docs checkpoint `967764f` superseded the queued run; that checkpoint passed both [push CI 49489687137](https://github.com/hassandakik/dakzo-auto/actions/runs/49489687137) and [pull-request CI 49489694217](https://github.com/hassandakik/dakzo-auto/actions/runs/49489694217). The prior full local `npm run check` passed 312 tests; the five new runner regression tests subsequently passed locally and are included in the current CI total. Diagnostic engine and capture-controller fixes are recorded through `a9d1f6f24cb2d302199d2160b4159d7dbe0cee28`. Commit `065a5ad` also updates the adapter guidance in English, French and Arabic to direct users to Diagnostics; its pending acceptance is recorded below and in [the Phase 6 evidence document](phase-6-diagnostics.md).
- Five real Chromium browser acceptance groups passed, covering multiple ECUs and unknown codes, readings/freeze frame/VIN conflicts, English/French/Arabic RTL at desktop and narrow widths, failed-refresh recovery, discarded old-garage responses and expired-session/sign-out handling. No unexpected browser or API errors were observed. These recorded local results are detailed in [the Phase 6 evidence record](phase-6-diagnostics.md#automated-and-browser-verification).
- [Android native acceptance passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353347/job/152348574015) on `065a5ad`, using the `test` AVD with an API 36 Google APIs x86_64 system image. All **21 native checks** passed, including actual SecureStore/SQLCipher, the BLE bridge call without radio access, **two external OS process restarts**, encrypted diagnostic recovery without command replay, stable retry after a committed upload response was lost, and language preference persistence after sign-out. Independent PostgreSQL verification confirmed one linked diagnostic capture, one customer/vehicle/job, four receipts and one customer-create event. The complete **Maestro flow passed in 254.253 seconds with zero failures**, including translated diagnostic labels and customer local-save/review/send. All eight selected-tab assertions passed; the three iOS-only branches were correctly skipped on Android. The additional UI-created customer and its single event were independently confirmed. Artifact `16855610839` was downloaded and its SHA256 verified; native reports, 9/15-check restart prefixes, Maestro results and four diagnostic screenshots were inspected.
- **iPhone native harness passed; the complete UI flow remains pending.** [Job 152325048788](https://github.com/hassandakik/dakzo-auto/actions/runs/49481258847/job/152325048788), on `424e5f3`, successfully built and launched the Release app on iPhone 17 Pro / iOS 26.5, passed all **21 native checks**, both external OS restarts, matching 9/15-check prefixes and independent database verification. French/Arabic authentication, language selection and English sign-in passed in Maestro. The flow then failed after the test tapped Diagnostics beneath the fixed header and remained on Adapter; its suite ran for **165.753 seconds**, and the final UI-created-record check did not run. Artifact `16853452669` was downloaded and its SHA256 verified; reports, process logs, UI logs/hierarchy and screenshots were inspected. Correction `065a5ad2c6be37035dadc983ff8aa5d1686fa69d` adds viewport-relative selectors and bounded selected-tab checks while retaining the existing flow; it gives the iPhone UI command 600 seconds and retains Android’s 420-second limit. The current revision’s pull-request CI passed with the totals above. Its latest [iPhone job 152348573570](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353347/job/152348573570) then failed during the native build: Expo’s module scan timed out after 5,000 ms, the generated provider lacked `expo-modules-core`/`expo-sqlite` classes, and `xcodebuild` exited 65. Artifact `16857735471` was downloaded and its SHA256 verified; the preserved logs confirm this build failure. No native-result or UI report was produced for that attempt, so the corrected iPhone navigation flow remains untested. Android’s full pass on the same source is recorded separately above. Earlier setup, build-timeout and language-test failures are retained in [the evidence record](phase-6-diagnostics.md#iphone-native-harness-passed-full-ui-acceptance-pending).
- A runner correction now allows one incremental retry only for the exact Expo module-scanner timeout, preserves the first build logs and keeps both attempts within one 45-minute deadline. Its five focused regression tests, script TypeScript check and recorded-failure replay passed locally. Fresh native acceptance is still pending.
- **Physical acceptance is unexecuted.** The owner has not purchased an adapter; the emulator report explicitly records `physicalAdapter: not_tested`. There are **zero physically qualified vehicle configurations**.

As reviewed on 15 December 2026, Phase 6 remains **in progress**, pending the complete iPhone UI flow and [reference-tool comparison](phase-6-reference-validation.md). The roadmap remains **4 of 12 phases complete, with 8 remaining**: two phases have outstanding validation, and six are future implementation phases. Software fixtures never establish compatibility for the owner's A220 or the broader 2013–2027 vehicle target.

## Current limits and remaining work

- Saved web workshop reads and writes need the API. Native encrypted records and manual offline drafts are Phase 4; automatic offline synchronization is Phase 9.
- Amounts are USD integer cents and quantities use whole units. A tax engine, discounts, fractional quantities and payment-provider processing are not part of these workflows.
- Payments are recorded receipts, not charges initiated with a card or banking provider. Marking an estimate as sent records its status; it does not send an email or message.
- Workshop snapshots return the complete initial record set. Large-workshop pagination and search optimization remain scaling work; history already has explicit pagination.
- The Phase 5 adapter connection software awaits physical CX verification. Phase 6 standard-emissions software is implemented, Android acceptance and the 21-check iPhone native harness have passed, and the complete iPhone UI flow plus physical reference comparison remain pending. Diagnostic reports and verified coding remain Phases 7–8. The 2013–2027 range remains a coverage goal.
- Native simulator/emulator verification covers the Phase 4 and Phase 5 software gates, the Phase 6 Android gate and the 21-check iPhone native harness. The complete Phase 6 iPhone UI flow is pending. Physical CX acceptance remains Phase 5; broader physical-phone and workshop pilots, account recovery, email verification, backup recovery, monitoring, deployment and commercial onboarding remain later delivery gates.

This is a development application with verified web and database workflows. It is not a released diagnostic tool. The branch remains a draft pull request, with no production deployment configured.

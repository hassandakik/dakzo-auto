# Phase 5: real diagnostic adapter connection

## Goal and hardware status

Implement the native Bluetooth connection to the planned OBDLink CX on iPhone and Android. The user confirmed on 14 December 2026 that the adapter has not been purchased. Software implementation and automated native checks can proceed; the phase's physical-adapter/vehicle completion gate remains open until the equipment is available.

The XTOOL D7 remains a separate reference scanner. The CX is the initial direct application interface. Supporting a connection to this adapter does not establish diagnostic or coding coverage across the 2013–2027 vehicle target.

## Scope

- Explicit Bluetooth permission request, foreground discovery, a bounded candidate list, selection and connection cancellation.
- Discover the documented CX UART service and characteristics; subscribe before writing, wait for each acknowledged write, and use conservative 20-byte chunks.
- Validate reported manufacturer/model and adapter identification before showing **Adapter ready**.
- Serialize a closed set of adapter-only identification/configuration commands with CR termination and prompt-delimited responses. Never transmit a blank CR because it repeats the previous command.
- Bound each operation; disconnect after timeout, abort, malformed data or lost framing. An uncertain command is never replayed.
- Manual reconnect creates and identifies a fresh connection. No automatic background reconnect, scan or command submission.
- Disconnect on background, sign-out, expiry, scope change, lost access or component disposal. Temporary iOS inactive states during permission prompts are distinct from background.
- English, French and Arabic connection screens, separate from internet/account status and fictional diagnostic demonstrations.

Phase 6 owns actual vehicle diagnostic requests and validated results. Phase 8 owns individually verified coding. No arbitrary command terminal, ECU write, fault clearing or firmware programming is part of Phase 5.

## Implementation responsibilities

The platform-independent controller owns the connection state, current account/garage scope, expiry lease and manual recovery. The native BLE driver owns operating-system permissions, scan/connect/discovery, event routing and peripheral cleanup. The serial channel owns bounded buffering, prompt framing, acknowledged chunk writes, command serialization and adapter-only identification. Native UI consumes the controller without issuing raw BLE commands.

Reported GATT identity is checked for profile selection. It is not cryptographic proof of genuine hardware. A disconnected or interrupted connection cannot retain a ready state. Neither internet reconnection nor reopening the app sends a vehicle command.

## Verification gates

1. Protocol tests cover split/coalesced notifications, echo and line endings, command serialization, chunk acknowledgements, bounded buffers, errors, timeouts, cancellation and no replay.
2. Controller tests cover permissions, scanning, duplicate devices, selection, state changes, background/account/garage/expiry cleanup, stale callbacks and manual reconnect.
3. Native-driver contract tests cover platform permission selection, filtering, connect/discovery/read cancellation, service requirements and cleanup.
4. Standard TypeScript/tests/web-build/export gates pass; native Android and iPhone builds call through the real BLE module bridge and exercise the idle connection screen. Contract/controller/UI tests cover unavailable and failure states. Neither emulator nor simulator data is treated as radio evidence.
5. **Physical gate:** an OBDLink CX connects repeatedly on a physical iPhone and Android phone, identifies its actual firmware, and recovers correctly after removal, radio changes, permission changes, backgrounding and manual reconnect while attached to the test vehicle.

The progress tracker must retain Phase 5 as in progress until gate 5 has evidence. The final implementation record will distinguish software checks from physical tests that cannot yet run.

## Primary references

- [OBDLink CX adapter notes](https://support.obdlink.com/support/solutions/articles/43000746707-obdlink-cx-adapter-notes)
- [OBDLink family programming reference, revision F](https://www.scantool.net/scantool/downloads/682/obdlink_frpm_f.pdf)
- [React Native BLE Manager](https://github.com/innoveit/react-native-ble-manager)

## Execution record

- Baseline: Phase 4 completion commit `08e82d7`; branch `feature/project-foundation`.
- Hardware decision: retain the planned CX; user reports no adapter purchased. Do all available software work and preserve the original physical completion gate.
- Native dependency decision: prefer the current BLE Manager implementation with explicit New Architecture support; prove compatibility with this repository's native builds.
- Transport decision: conservative acknowledged 20-byte writes avoid depending on unverified MTU reporting. A closed adapter-command enum prevents the connection screen from becoming a raw vehicle terminal.
- Review corrections: bound and serialize late cleanup, clear replacement readiness after abandoned cleanup fails, retain elapsed authorization deadlines across clock changes and grant republication, and preserve Android native disconnect failure status even when the SDK promise resolves.
- Local verification: `npm run check` passed 211 tests, all TypeScript/progress gates and the web build; 74 real PostgreSQL tests also passed. Android/iOS exports, prebuilds, autolinking and BLE code generation passed.
- GitHub verification on `d5268f2575bbe6a430d89ba37dad4eb1b3291483`: [standard push run `49348036270`](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036270) and [PR run `49348052011`](https://github.com/hassandakik/dakzo-auto/actions/runs/49348052011) passed.
- [Android job `151861253240`](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036278/job/151861253240) in native run `49348036278` passed 15 native checks, independent PostgreSQL verification and its Maestro workflow on an API 36 emulator. Artifact `16789407213` matched SHA256 `064738b38bb2e1beffeaaec391d4970bbc86d3ad9dbe0020d8642d32b17ea1d4`.
- [iPhone job `151880559353`](https://github.com/hassandakik/dakzo-auto/actions/runs/49348036278/job/151880559353) passed the same 15 native checks, independent PostgreSQL verification and its Maestro workflow on iPhone 17 Pro / iOS 26.5. Artifact `16792632949` matched SHA256 `f66ebb232b62884b111e17e9a02966dfb8c5e28f46a266ba4c64adbbaed3e4b6`. The first iPhone attempt could not acquire a hosted runner and executed no steps; GitHub reported macOS arm64 capacity constraints. Only iPhone was retried on unchanged source.
- Both artifacts explicitly report `nativeBleBridge: passed` and `physicalAdapter: not_tested`. The reports and adapter-navigation captures were inspected. The captures show the selected Adapter tab and heading, with the lower controls outside the captured viewport; physical screen/permission/pairing acceptance remains in the hardware checklist. CI artifacts have seven-day retention; these records preserve their identities and results.
- **Software checkpoint complete:** verification gates 1–4 passed, including the successful combined native workflow. Gate 5 remains unexecuted because hardware is unavailable. Keep the phase in progress and its progress-bar segment amber until real iPhone/Android/CX/vehicle evidence exists.

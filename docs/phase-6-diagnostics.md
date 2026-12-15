# Phase 6: standard CAN diagnostic engine

## Scope and completion boundary

The native application implements a bounded, read-only standard emissions OBD capture through the Phase 5 CX connection. The initial profile covers ISO 15765 CAN with 11-bit or 29-bit identifiers at 500 or 250 kbit/s, explicit protocol selection, supported-parameter discovery, a reviewed live-parameter catalog, stored/pending/permanent fault codes, VIN where advertised, and freeze frame zero. OEM modules, radar, ABS/SRS/TPMS, fault clearing, actuators, programming and coding require separate profiles and evidence.

The owner has not purchased an adapter. Software, database, browser and native verification can proceed. The original Phase 6 completion gate remains a comparison against a reference tool on exact recorded vehicle/adapter/phone configurations. There are no physically qualified vehicle configurations. Software fixtures and observed PID support never create qualification.

## Delivered software

1. Shared versioned capture contracts and strict CAN/ISO-TP/OBD decoders preserve ECU attribution, positive empty results, no response, negative responses, malformed data and interruption separately.
2. The private adapter channel exposes a closed read-only command set and one exclusive diagnostic transaction. Commands remain foreground- and permission-bound, are never queued for later replay, and are not automatically retried. Protocol selection uses volatile STN settings rather than writing preferences to adapter nonvolatile memory.
3. The explicit capture controller records a selected garage vehicle, optional matching job, immutable vehicle snapshot, adapter/protocol versions, per-request times, cancellation and an overall deadline. Reported VIN is retained separately and mismatches are shown without altering workshop records.
4. Received observations are checkpointed in account-scoped SQLCipher before the capture continues. Reopened running captures become interrupted. Result upload is separate from vehicle execution and requires an explicit user action with a stable upload operation identity.
5. Permission-checked list/detail/upload routes use PostgreSQL's append-only diagnostic table. They revalidate current membership before replay, enforce garage/vehicle/job links, and reject fictional fixtures in the normal server.
6. Native capture/results/history/coverage views and a web view of saved results support English, French and Arabic. They show implemented capability, per-ECU observations and physical qualification as separate facts.
7. Automated checks cover adversarial framing, multiple ECUs, supported-PID gating, lifecycle cancellation, result retention, upload retry and tenant/role boundaries. Native execution and the physical/reference gate are tracked separately below.

## Contracts and ownership

- Shared observations: `packages/core/src/obd-contracts.ts`; the original simulation interface remains separate.
- Codec/catalog: pure shared functions with primary-source references and bounded inputs; no manufacturer database is bundled without a documented source.
- Transport/engine: private native adapter command capability, no public raw terminal and no executable synchronization queue.
- Retention/API: a new local migration, existing append-only PostgreSQL table, explicit upload of immutable results.
- Coverage: implemented profile catalog and actual saved observations; zero automatic claims of model/year qualification.
- Phase 7 owns shareable reports, attachments and complete service timelines; Phase 9 owns automatic synchronization.

## Evidence

The implementation starts from `af7f3fd` on `feature/project-foundation`. The bounded codec/engine, native capture and history screens, encrypted checkpoints, immutable API uploads and web reader are implemented. Diagnostic engine and capture-controller fixes are recorded through `a9d1f6f24cb2d302199d2160b4159d7dbe0cee28`. Commit `065a5ad2c6be37035dadc983ff8aa5d1686fa69d` also corrects the adapter screen’s English/French/Arabic guidance to direct users to Diagnostics; its acceptance changes are identified below. Phase 6 remains **in progress**. Android software acceptance and the 21-check iPhone native harness have passed, the complete iPhone UI flow is pending, and the original physical reference-comparison gate is unexecuted. Evidence was reviewed on 15 December 2026.

### Automated and browser verification

| Gate | Observed result |
|---|---|
| Local `npm run check` | The application checkpoint before the command-runner correction passed all workspace/script TypeScript checks, **312 tests**, generated-progress verification and the production web build. Counts: 4 setup/script, 16 API, 189 mobile, 34 web and 69 shared core tests; no skipped tests. The current 317-test full-suite result below comes from CI. |
| Real PostgreSQL | **80 tests passed**: 55 HTTP/API and 25 database tests, with no skipped tests. |
| Mobile bundle exports | Android and iOS Metro/Hermes exports passed. These verify bundling separately from native application acceptance. |
| Standard CI | [Pull-request run 49488360054 passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49488360054), job `152348596812`, for current revision `065a5ad2c6be37035dadc983ff8aa5d1686fa69d`. It passed **317 software tests**: 9 setup/script, 16 API, 189 mobile, 34 web and 69 shared core tests; plus **80 real PostgreSQL tests**: 55 API and 25 database tests. The full log confirmed zero failures and zero skipped tests across all seven groups, along with passing typechecks, progress verification, the web production build and both mobile exports. The separate [push run 49488353367](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353367) remains queued at this checkpoint. [Run 49481258895](https://github.com/hassandakik/dakzo-auto/actions/runs/49481258895) also passed the 317/80-test gates on `424e5f3`. |
| Command-runner recovery | Five new regression tests passed locally for the command deadline/process cleanup correction in `424e5f3`. These are also included in the nine setup/script tests of the passing CI run above. |
| Browser acceptance | Five groups passed in actual Chromium 158.0.8127.0 against an isolated PostgreSQL-backed API. No unexpected browser or API errors were observed. |
| Physical/reference comparison | **Unexecuted; zero physically qualified configurations.** No adapter has been purchased. See [the exact-configuration checklist](phase-6-reference-validation.md). |

The five browser acceptance groups covered:

1. Multiple ECUs, stored P0171/P0300 and an unknown-description P1234, current readings, freeze frame, conflicting VINs, explicit fixture provenance and zero qualified configurations.
2. English, French and Arabic/RTL results at 1440- and 390-pixel widths, without horizontal overflow.
3. Failed refresh clearing stale detail, bounded translated errors and successful recovery.
4. Discarding a late result belonging to the previous garage.
5. Expired-session handling and clearing diagnostic state on sign-out.

These are recorded local browser observations; the original local browser artifacts were not retained after the workspace was restored. The verified web stylesheet SHA256 is `73edaf981181ce88475cfedf6e6c2f66670446362630b5a0e5c70ea9043503fc`; the web source is unchanged by the subsequent native-only acceptance adjustments.

### Android native acceptance passed

[Android job 152325048175 passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49481258847/job/152325048175) on `424e5f333c86ec7e7168083bef1f8876893f43cc`, using the `test` AVD with an API 36 Google APIs x86_64 system image and a separate Release test application. Its report records **21 passing native checks**, actual SecureStore and SQLCipher behavior, a real native BLE bridge call without radio access, and **two external OS process terminations/relaunches**. The 9- and 15-check restart checkpoints match the corresponding prefixes of the final report. The diagnostic fixture exercises the production command channel, engine and decoder with guarded synthetic replies. Reopening the encrypted capture and retrying an upload issue no vehicle commands. The final native check confirms that language changes after sign-out update both controller state and the persisted preference.

Independent PostgreSQL queries confirmed one linked customer, vehicle and job, four operation receipts, one customer-create event and exactly one linked fixture diagnostic capture after a committed upload response was lost and explicitly retried. The normal API continues to reject fixture diagnostic uploads; only the isolated acceptance API enables them.

The complete **Maestro flow passed with zero failures in 248.059 seconds** (the testcase itself records 248.007 seconds). It covers translated authentication, adapter and diagnostic navigation, capture controls, shared-history refresh and selection, English/French/Arabic diagnostic results, and customer local-save/review/send. Independent server verification confirmed the additional UI-created customer and its single create event. Command metadata contains 101 completed records and three expected iOS-only branches skipped on Android; these are command records, not separate test cases.

Four saved diagnostic screenshots were inspected at 320 × 640 pixels. The English fixture summary and ECU `7E8` / P0171 content are readable. The French and Arabic snapshots show translated controls and result headings at partial scroll positions. The Arabic image includes part of the fixture badge; the French fixture badge is below its captured fold. Maestro separately asserted both translated fixture labels. The diagnostic status strip belongs only to the separate smoke-test application.

Artifact `16850879943` (`android-native-verification`, 3,308,664 bytes) was downloaded and its SHA256 matched GitHub metadata: `c065d7684eeebcbb8668e475f3c03b9e05194c1f72f596db081cf1189767497a`. The acceptance JSON, native-check report, restart checkpoints, Maestro XML/commands and screenshots were inspected. The job log independently confirms both `am force-stop`/relaunch pairs. Artifacts have seven-day retention; this document preserves their result and identity. `physicalAdapter` is explicitly **`not_tested`**.

### iPhone native harness passed; full UI acceptance pending

[iPhone job 152325048788](https://github.com/hassandakik/dakzo-auto/actions/runs/49481258847/job/152325048788), on `424e5f333c86ec7e7168083bef1f8876893f43cc`, successfully built, installed and opened the Release test application on **iPhone 17 Pro / iOS 26.5**. All **21 native checks passed**, including the language preference check after sign-out. The 9- and 15-check restart checkpoints match the final report’s prefixes. The job log confirms two external `simctl terminate`/relaunch pairs; the new processes have distinct PIDs `75564` and `75973`. Independent PostgreSQL verification matches Android: one linked customer, vehicle, job and fixture diagnostic capture, four receipts and one customer-create event. The runner deadline correction therefore reached and completed the native harness; the full UI gate remains separate.

Maestro passed French and Arabic authentication labels and selected-language assertions, English sign-in and adapter navigation. It then failed to find `diagnostics-capture`; the suite records **one failed flow in 165.753 seconds** (testcase 165.641 seconds), with 42 completed command records and one failed scroll. The logs show the Diagnostics navigation control at `[141,99][254,147]`, with a tap at `(197,123)`, beneath the fixed header; the visible scroll viewport starts at `y=145`. The failure screenshot still shows the Adapter screen. These observations locate the remaining acceptance failure in UI-test navigation. Full `acceptance.json` and the final UI-created-record proof were not produced.

Artifact `16853452669` (`ios-native-verification`, 8,283,669 bytes) was downloaded and matched SHA256 `c41811ce3502fe1fa444997cb99f315118512db29bfd968335addd12123969c4`. The native result, checkpoint prefixes, process logs, full build log, Maestro XML/commands, failure hierarchy and French/Arabic authentication screenshots were inspected. These reports establish a 21-check native harness pass and a remaining UI acceptance failure; they do not establish physical adapter or vehicle compatibility.

Correction `065a5ad2c6be37035dadc983ff8aa5d1686fa69d` constrains workspace targets relative to the visible scroll viewport and verifies that a navigation tab is selected after tapping it. It adds 50 viewport-relative selectors and eight bounded navigation retries, retaining all prior flow actions, 26 scroll commands and their parameters, translated content assertions, and authentication/modal checks. Only idempotent tab selection can repeat once; data-changing actions do not gain retries. The iPhone UI command has a 600-second budget, while Android retains 420 seconds. The same commit updates the adapter screen’s guidance in all three languages to point to Diagnostics. [Pull-request CI 49488360054](https://github.com/hassandakik/dakzo-auto/actions/runs/49488360054) passed for this revision. The separate [push CI 49488353367](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353367) remains queued, and [native run 49488353347](https://github.com/hassandakik/dakzo-auto/actions/runs/49488353347) remains in progress. The complete iPhone UI flow and its independent UI-created-record check remain required before the software gate can close.

Earlier evidence remains distinct: job `152089262154` on `47dc5fc9` passed 20 native checks but failed an early French-language UI assertion; the required native locale check and selected-state assertions in `5612c446` subsequently passed on the current iPhone run. Job `152123647756` on `5612c446` exceeded its original 30-minute build command limit before install/launch and produced no native result. Its six-file artifact `16828037709` matched SHA256 `047d975bdff12eb8be5f91a7e0b74db733107ef833f70e1b7a3b458f21b239ab`; the partial build log and simulator-home screenshot were inspected. Commit `424e5f3` corrected zero-exit handling after a timeout signal, process cleanup and the build/job budgets. None of these earlier partial or failed runs substitutes for the complete UI gate.

### Corrected failures and remaining boundary

- A history-loading race could leave the controller in `loading` after overlapping startup and explicit reloads, preventing upload. Commit `a9d1f6f` transfers loading ownership to the newest history generation while preserving capture/upload phases and adds five regression tests.
- The small Android viewport needed more than the default scroll budget to reach a saved result below the complete diagnostic detail. Commit `9ec1b64` retains full-visibility assertions and normal scroll speed, allows a bounded 90-second traversal for the long result sections, and retains the 420-second whole-flow deadline. The complete Android flow then passed.
- Hosted ARM Mac acquisition delays led to the standard Intel macOS runner. [Run 49392981411](https://github.com/hassandakik/dakzo-auto/actions/runs/49392981411/job/152021892314) then timed out during Homebrew PostgreSQL dependency compilation, before app generation. Commit `f10cbcf5` replaced that installation with a bounded, checksum-verified PostgreSQL 17.12 source build; its [first attempt](https://github.com/hassandakik/dakzo-auto/actions/runs/49409462147/job/152080454089) failed the initial compiler probe. Commit `47dc5fc9` supplies the macOS SDK to that probe through `CPPFLAGS`/`LDFLAGS`. Database setup subsequently passed. These setup failures do not establish an iPhone application pass or failure.
- The iPhone Release build exceeded the command helper's original 30-minute limit. That timeout exposed incorrect treatment of a zero exit after `SIGTERM`. Commit `424e5f3` corrects deadline handling and process cleanup, with a 45-minute iPhone build budget inside a 75-minute job. Its five focused regression tests and standard CI passed, and the iPhone build plus all 21 native checks subsequently passed in run `49481258847`.
- A native UI test then targeted a navigation control clipped beneath the fixed header. Commit `065a5ad` adds viewport-relative selectors and selected-tab assertions without dropping the original workflow checks. Its replacement native run remains the full UI acceptance gate.

The catalog implements **14 parameter IDs** (MIL/code-count status plus 13 numeric readings) and **four short fault descriptions**: P0133, P0171, P0300 and P0420. All correctly framed codes are retained, with explicit unknown-description fallback for codes outside this curated catalog. This is a finite timestamped capture, not continuous polling. The implemented scope is generic CAN emissions diagnostics; OEM radar, ABS, SRS, TPMS and coding remain outside it. Report export and complete service timelines remain Phase 7.

Physical adapter, real-phone and vehicle/reference-scanner checks have not run. Neither software fixtures nor a passing emulator/simulator qualify a vehicle model, year, ECU or feature. The 2013–2027 range remains a coverage goal. The project remains a draft development branch with no production or app-store deployment.

## Primary protocol references

- [OBDLink family reference and programming manual, revision F](https://www.scantool.net/scantool/downloads/682/obdlink_frpm_f.pdf)
- [ELM327 data sheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf)
- [OBDLink standard and enhanced diagnostics](https://support.obdlink.com/support/solutions/articles/43000713278)

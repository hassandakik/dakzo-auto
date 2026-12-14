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

The implementation starts from `af7f3fd` on `feature/project-foundation`. The bounded codec/engine, native capture and history screens, encrypted checkpoints, immutable API uploads and web reader are implemented. Application-source fixes are recorded through `a9d1f6f24cb2d302199d2160b4159d7dbe0cee28`; acceptance commit `9ec1b64eeab08bc507e211c1c991585d180ca1b7` changes only native UI traversal budgets and the hosted iPhone runner. Phase 6 remains **in progress**. iPhone acceptance is pending, and the original physical reference-comparison gate is unexecuted.

### Automated and browser verification

| Gate | Observed result |
|---|---|
| Local `npm run check` | Passed all workspace/script TypeScript checks, **312 tests**, generated-progress verification and the production web build. Counts: 4 setup/script, 16 API, 189 mobile, 34 web and 69 shared core tests; no skipped tests. |
| Real PostgreSQL | **80 tests passed**: 55 HTTP/API and 25 database tests, with no skipped tests. |
| Mobile bundle exports | Android and iOS Metro/Hermes exports passed. These verify bundling separately from native application acceptance. |
| Standard CI | [Push run 49411903499 passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49411903499) on CI-only recovery commit `47dc5fc923f639e4f26ab2c702a52bf03575b3ee`, including the same 312 software tests, 80 real PostgreSQL tests, typechecks, progress check, web build and mobile exports. The job log confirmed those totals and zero skipped tests. The [standard CI run for the locale-acceptance correction, 49421738261](https://github.com/hassandakik/dakzo-auto/actions/runs/49421738261), also passed on `5612c44670d98ffe57d4c9b9cd7c12fcc3fd717e`. Earlier runs [49392981412](https://github.com/hassandakik/dakzo-auto/actions/runs/49392981412) and [49409462227](https://github.com/hassandakik/dakzo-auto/actions/runs/49409462227) also passed. |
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

[Android job 152089262892 passed](https://github.com/hassandakik/dakzo-auto/actions/runs/49411903685/job/152089262892) on `47dc5fc923f639e4f26ab2c702a52bf03575b3ee`, using an API 36 emulator and a separate release test application. Its report records **20 passing native checks**, actual SecureStore and SQLCipher behavior, a real native BLE bridge call without radio access, and **two external OS process terminations/relaunches**. The diagnostic fixture exercises the production command channel, engine and decoder with guarded synthetic replies. Reopening the encrypted capture and retrying an upload issue no vehicle commands.

Independent PostgreSQL queries confirmed one linked customer, vehicle and job, four operation receipts, one customer-create event and exactly one linked fixture diagnostic capture after a committed upload response was lost and explicitly retried. The normal API continues to reject fixture diagnostic uploads; only the isolated acceptance API enables them.

The complete **90-step Maestro flow passed with zero failures in 246.498 seconds**. It covers translated authentication, adapter and diagnostic navigation, capture controls, shared-history refresh and selection, English/French/Arabic diagnostic results, and customer local-save/review/send. Independent server verification confirmed the additional UI-created customer and its single create event. The saved English fixture summary, French and Arabic diagnostic results, and English ECU/fault screenshots were inspected: translated controls and the ECU `7E8` / P0171 result rendered readably, with explicit fixture provenance. The diagnostic test strip belongs only to the separate smoke-test application.

Artifact `16818834494` (`android-native-verification`) was downloaded and its SHA256 matched GitHub metadata: `672a89e900fa94957830b34e79d9cbf659be2bfc7556ae23f871036aef358100`. The acceptance JSON, native-check report and Maestro XML were inspected. Artifacts have seven-day retention; this document preserves their result and identity. `physicalAdapter` is explicitly **`not_tested`**.

### iPhone native harness passed; UI acceptance pending

The [iPhone job in run 49392981411](https://github.com/hassandakik/dakzo-auto/actions/runs/49392981411/job/152021892314) timed out during PostgreSQL installation before the iOS application was generated, built or tested. Homebrew compiled database dependencies from source until the job's 50-minute limit. This run supplies no Phase 6 iPhone application acceptance result. CI-only recovery commit `f10cbcf5c3c29be346485f795f337876a34aae77` replaces that installation with a bounded, checksum-verified PostgreSQL 17.12 source build. Its [iPhone job 152080454089](https://github.com/hassandakik/dakzo-auto/actions/runs/49409462147/job/152080454089) verified the official archive checksum but failed the initial compiler probe before native app generation. PostgreSQL applies its Darwin `PG_SYSROOT` handling after that first probe; follow-up CI-only commit `47dc5fc923f639e4f26ab2c702a52bf03575b3ee` passes the SDK in `CPPFLAGS` and `LDFLAGS` immediately and retains the full configuration log on failure. The [replacement iPhone job 152089262154](https://github.com/hassandakik/dakzo-auto/actions/runs/49411903685/job/152089262154) built the Release test application and passed all 20 native checks, both external process restarts, and independent PostgreSQL verification on iPhone 17 Pro / iOS 26.5. It then failed the first French authentication assertion in Maestro: the hierarchy still showed English selected after the test tap on `language-fr`. The full UI gate remains incomplete. Application source is unchanged, and the passing Android evidence remains valid for its recorded commit.

The iPhone native report has `stage: complete`, `status: pass`, and 20 checks; its restart checkpoints contain the matching 9- and 15-check prefixes. PostgreSQL records match the Android native results above. The failed Maestro suite ran for 46.907 seconds and recorded one failed flow. Its screenshot and hierarchy show the French control visible and enabled, English still selected, and an English sign-in heading; this is not an offscreen French-label assertion. Full `acceptance.json` was correctly not produced. Artifact `16824680039` was downloaded and matched SHA256 `822da090544dec3653d6964cbbab0438a05e1c6b0080e6fe0d209c3e63f27ce5`. Native result, restart evidence, screenshot and hierarchy were inspected.

The remaining iPhone software gate is the complete translated Maestro flow plus independent UI-created-record verification. Commit `5612c44670d98ffe57d4c9b9cd7c12fcc3fd717e` adds a 21st required native check for French/English controller state and SecureStore preference persistence after sign-out. Six idempotent language selections now allow at most one retry and require the same language control to report selected before the existing translated-text assertions. The Release CI build targets its selected simulator architecture and preserves full Xcode logs; the previous successful Expo build/install/launch command took about 28.5 minutes against its 30-minute deadline. [Native run 49421738080](https://github.com/hassandakik/dakzo-auto/actions/runs/49421738080) is verifying these changes. The 20-check harness pass does not substitute for the failed UI gate.

### Corrected failures and remaining boundary

- A history-loading race could leave the controller in `loading` after overlapping startup and explicit reloads, preventing upload. Commit `a9d1f6f` transfers loading ownership to the newest history generation while preserving capture/upload phases and adds five regression tests.
- The small Android viewport needed more than the default scroll budget to reach a saved result below the complete diagnostic detail. Commit `9ec1b64` retains full-visibility assertions and normal scroll speed, allows a bounded 90-second traversal for the long result sections, and retains the 420-second whole-flow deadline. The complete Android flow then passed.
- Hosted ARM Mac acquisition delays led to use of the standard Intel macOS runner. Its subsequent PostgreSQL dependency-install timeout is addressed by the bounded source-build setup in `f10cbcf5`; the early compiler-probe SDK correction is in `47dc5fc9`. In run `49411903685`, PostgreSQL setup passed on the Intel runner in 5 minutes 10 seconds (22:45:54–22:51:04 UTC). Project generation and Maestro installation then passed, and the native application gate began at 22:51:17 UTC. The application acceptance result remains pending; neither earlier setup failure establishes an iPhone application failure or pass.

The catalog implements **14 parameter IDs** (MIL/code-count status plus 13 numeric readings) and **four short fault descriptions**: P0133, P0171, P0300 and P0420. All correctly framed codes are retained, with explicit unknown-description fallback for codes outside this curated catalog. This is a finite timestamped capture, not continuous polling. The implemented scope is generic CAN emissions diagnostics; OEM radar, ABS, SRS, TPMS and coding remain outside it. Report export and complete service timelines remain Phase 7.

Physical adapter, real-phone and vehicle/reference-scanner checks have not run. Neither software fixtures nor a passing emulator/simulator qualify a vehicle model, year, ECU or feature. The 2013–2027 range remains a coverage goal. The project remains a draft development branch with no production or app-store deployment.

## Primary protocol references

- [OBDLink family reference and programming manual, revision F](https://www.scantool.net/scantool/downloads/682/obdlink_frpm_f.pdf)
- [ELM327 data sheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf)
- [OBDLink standard and enhanced diagnostics](https://support.obdlink.com/support/solutions/articles/43000713278)

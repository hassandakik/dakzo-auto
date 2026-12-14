# Phase 6: standard CAN diagnostic engine

## Scope and completion boundary

Implement a bounded, read-only standard emissions OBD capture through the Phase 5 CX connection. The initial profile covers ISO 15765 CAN with 11-bit or 29-bit identifiers at 500 or 250 kbit/s, explicit protocol selection, supported-parameter discovery, a reviewed live-parameter catalog, stored/pending/permanent fault codes, VIN where advertised, and freeze frame zero. OEM modules, radar, ABS/SRS/TPMS, fault clearing, actuators, programming and coding require separate profiles and evidence.

The owner has not purchased an adapter. Software, database, browser and native verification can proceed. The original Phase 6 completion gate remains a comparison against a reference tool on exact recorded vehicle/adapter/phone configurations. There are no physically qualified vehicle configurations. Software fixtures and observed PID support never create qualification.

## Implementation plan

1. Add shared versioned capture contracts and strict CAN/ISO-TP/OBD decoders. Preserve ECU attribution, positive empty results, no response, negative responses, malformed data and interruption separately.
2. Extend the private adapter channel with a closed read-only command set and one exclusive diagnostic transaction. Commands remain foreground- and permission-bound, are never queued for later replay, and are not automatically retried. Use volatile STN protocol selection rather than writing protocol preferences to adapter nonvolatile memory.
3. Add an explicit capture controller with selected garage vehicle, optional matching job, immutable vehicle snapshot, adapter/protocol versions, per-request times, cancellation and an overall deadline. Retain reported VIN separately and show mismatches without altering workshop records.
4. Checkpoint received observations in account-scoped SQLCipher before continuing. Reopened running captures become interrupted. Keep result upload separate from vehicle execution and require an explicit user action with a stable upload operation identity.
5. Reuse PostgreSQL's append-only diagnostic table through permission-checked list/detail/upload routes. Revalidate current membership before replay, enforce garage/vehicle/job links, and reject fictional fixtures in the normal server.
6. Add native capture/results/history/coverage views and a web view of saved results. Support English, French and Arabic. Show implemented capability, per-ECU observations and physical qualification as separate facts.
7. Verify adversarial framing, multiple ECUs, supported-PID gating, lifecycle cancellation, result retention, upload retry, tenant/role boundaries and native execution. Preserve physical/reference checks as pending.

## Contracts and ownership

- Shared observations: `packages/core/src/obd-contracts.ts`; the original simulation interface remains separate.
- Codec/catalog: pure shared functions with primary-source references and bounded inputs; no manufacturer database is bundled without a documented source.
- Transport/engine: private native adapter command capability, no public raw terminal and no executable synchronization queue.
- Retention/API: a new local migration, existing append-only PostgreSQL table, explicit upload of immutable results.
- Coverage: implemented profile catalog and actual saved observations; zero automatic claims of model/year qualification.
- Phase 7 owns shareable reports, attachments and complete service timelines; Phase 9 owns automatic synchronization.

## Evidence

The implementation starts from `af7f3fd` on `feature/project-foundation`. The bounded codec/engine, native capture and history screens, encrypted checkpoints, immutable API uploads and web reader are implemented. The phase remains in progress until the physical reference comparison is completed.

- Local `npm run check`: passed all workspace/script typechecks, automated tests, progress verification and web production build. Detailed counts and final commit/CI evidence will be recorded after native acceptance.
- Android and iOS JavaScript bundle exports: passed.
- Initial full PostgreSQL gate: 80 tests passed. The final consistency assertions will also run in CI and the final local database gate.
- Native acceptance: pending new Android/iPhone execution for this implementation. The harness now requires a second actual OS process restart, guarded synthetic serial replies, immutable diagnostic result recovery, a committed response-loss retry, independent PostgreSQL verification and translated result screenshots.
- Physical/reference acceptance: unexecuted; no adapter has been purchased. See [the exact-configuration checklist](phase-6-reference-validation.md).

The catalog implements 14 parameter IDs (MIL/code-count status plus 13 numeric readings) and four short fault descriptions. All correctly framed codes are retained, with explicit unknown-description fallback for codes outside the curated catalog. This is a finite timestamped capture, not continuous polling. Report export and complete service timelines remain Phase 7.

## Primary protocol references

- [OBDLink family reference and programming manual, revision F](https://www.scantool.net/scantool/downloads/682/obdlink_frpm_f.pdf)
- [ELM327 data sheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf)
- [OBDLink standard and enhanced diagnostics](https://support.obdlink.com/support/solutions/articles/43000713278)

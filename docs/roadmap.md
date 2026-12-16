# DAKZO Auto delivery roadmap

![DAKZO Auto phase progress](progress.svg)

**5 of 12 phases complete · 7 remaining.** 5 currently in progress; 2 paused. Updated 2026-12-16.

These delivery phases group the original research and design topics in [the product scope](product-scope.md) into implementation milestones. The count gives every phase equal weight. It does not measure engineering effort, production readiness or the percentage of vehicles supported. Compatibility is recorded separately for exact vehicle and module configurations.

| Phase | Deliverable | Status |
|---|---|---|
| 1 | Application foundation and workshop prototype | Complete |
| 2 | Garage accounts, roles and database | Complete |
| 3 | Persistent garage operations | Complete |
| 4 | Mobile accounts and local records | Complete |
| 5 | Real diagnostic adapter connection | Paused |
| 6 | Validated diagnostic engine | Paused |
| 7 | Diagnostic reports and service history | Complete |
| 8 | Individually verified coding functions | In progress |
| 9 | Automatic offline synchronization | In progress |
| 10 | Owner and technician pilot | In progress |
| 11 | Internal release and operations | In progress |
| 12 | Commercial garage onboarding | In progress |

## What remains in each phase

### 1. Application foundation and workshop prototype

Web and mobile starters, three languages, shared calculations, explicit simulation and passing CI.

**Completion gate:** Completed in the initial foundation commit.

### 2. Garage accounts, roles and database

Persistent accounts and sessions, garage membership, permissions, PostgreSQL migrations and tested data isolation.

**Completion gate:** Completed after 57 logic/client/setup tests, 28 real PostgreSQL tests, eight browser workflow checks and successful GitHub CI on implementation commit 80835f8 (run 49266058881).

### 3. Persistent garage operations

Connect customers, vehicles, appointments, jobs, estimates, invoices, payments and stock to the authenticated database.

**Completion gate:** Completed after 77 logic/client/setup tests, 59 real PostgreSQL tests, 18 browser acceptance checks and successful GitHub CI on implementation commit 3ebc9b1 (run 49276425312).

### 4. Mobile accounts and local records

Signed-in iPhone and Android workflows with structured local storage and offline operation states.

**Completion gate:** Completed after 125 logic/client/setup tests, 74 real PostgreSQL tests, successful standard CI and native Android/iPhone acceptance on implementation commit 7b5e587 (native run 49301280062). Each platform passed 14 SecureStore/SQLCipher/account/offline/restart checks, independent server verification and its complete native UI flow. Physical-phone pilot work remains Phase 10.

### 5. Real diagnostic adapter connection

Bluetooth connection, command framing, reconnect handling and adapter identification.

**Completion gate:** Software verification passed, including standard CI and native Android/iPhone acceptance. Physical acceptance is unexecuted because no adapter has been purchased: test the planned CX with an iPhone, Android phone and exact recorded vehicle configurations. Owner paused this hardware gate until the OBDLink CX is purchased. Later phases may proceed independently without claiming vehicle validation.

### 6. Validated diagnostic engine

Supported diagnostic requests, readings, fault interpretation and a vehicle coverage register.

**Completion gate:** The standard-emissions diagnostic engine is implemented. Native run 49656102388 on 0a178b0 passed the full Android and iPhone simulator UI flows, all 21 iPhone native checks and independent PostgreSQL verification. The physical OBDLink CX and reference-scan comparison remain unexecuted, with zero qualified vehicle configurations. Owner paused this hardware gate until the OBDLink CX is purchased. Later phases may proceed independently without claiming vehicle validation.

### 7. Diagnostic reports and service history

Shareable reports, attachments, before-and-after results and a complete service timeline.

**Completion gate:** Verified the signed-in web workflow: EN/FR/AR report generation, same-vehicle comparison, persisted service timeline and private UTF-8 text evidence with authorization, replay and audit controls. Signed-in Chromium passed using the real API handlers and isolated migrated in-process PostgreSQL. Native attachments and other file formats are outside this web milestone.

### 8. Individually verified coding functions

Supported coding operations for specific tested vehicle and module configurations.

**Completion gate:** Synthetic eligibility requires exact configuration, named review and recovery evidence. No live coding operation is enabled or physically qualified.

### 9. Automatic offline synchronization

Multi-device synchronization, version handling, conflict resolution and retry-safe records.

**Completion gate:** Explicitly submitted customer drafts and notes-only edits to existing vehicles replay on reconnect with stable operation identity; mobile controller and native PostgreSQL checks cover permissions, conflicts and retries. Other vehicle fields, additional modules, payments, stock, OS background and physical multi-device qualification remain open.

### 10. Owner and technician pilot

Real workshop trials, vehicle checks, accessibility review and feedback fixes.

**Completion gate:** Synthetic signed-in Chromium owner and technician workshop acceptance passed; in-app keyboard focus, Arabic/RTL, role-specific setup and garage isolation were checked. Real workshop, physical devices and broader accessibility remain open.

### 11. Internal release and operations

Release builds, deployment preparation, backup recovery, monitoring and account recovery.

**Completion gate:** Embedded recovery and authenticated loopback native PostgreSQL pg_dump/pg_restore passed on synthetic garages with reconciled balances and scope denial. Signed builds, representative staging recovery, operational rehearsals and release approval are open.

### 12. Commercial garage onboarding

Garage subscriptions, onboarding, support processes and a published compatibility catalog.

**Completion gate:** Owner-only setup and private local support-summary preparation are browser-qualified. A summary is only downloaded, never submitted. Actual sandbox billing, live support drills, published compatibility and launch authorization are open.

## Updating this progress bar

After each phase, update its status and completion evidence in [progress.json](progress.json), set the update date, then run `npm run progress:update`. Commit the JSON, this roadmap and the generated SVG together. `npm run progress:check` verifies that the displayed progress matches the recorded phases.

A phase becomes complete only after its stated validation passes. A planned phase must not be marked in progress before work starts. Public deployment remains outside the current authorization.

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

## Verification

Real-browser acceptance passed 18 checkpoints against PostgreSQL, covering the full customer-to-payment workflow, a complete invoice/payment/stock correction, lost-response payment retry, conflicting edits, record history, technician and viewer boundaries, multiple garages, persistence after reload, invoice printing, English/French/Arabic and API outages. The Arabic layout fit a 390-pixel viewport. Three of these recovery checks verified malformed successful responses, session expiry after a lost response, and recovery by the original owner after another user signs in. No unexpected browser or API errors were observed.

The final local gates passed: `npm run check` completed all workspace TypeScript checks, 77 setup/domain/API/client tests, the generated-progress check and the production web build. `npm run test:db` passed 59 real PostgreSQL tests (35 HTTP/API and 24 database tests), including migration upgrades and concurrent setup. No tests were skipped. [GitHub CI passed for Phase 3](https://github.com/hassandakik/dakzo-auto/actions/runs/49276425312) on implementation commit `3ebc9b1509ad1d5ea459b1ca5ccaad43aa73ee20`, including the same TypeScript, progress, unit, PostgreSQL and web-build gates. The roadmap now records 3 of 12 phases complete, with 9 remaining.

## Phase 4 in progress

Native authentication and the additive session-transport migration are implemented. The mobile app is being completed with encrypted SQLite records, local operational drafts, explicit manual submission and role-filtered financial reading. The native CI acceptance uses a separate test application, fictional records and an isolated PostgreSQL API to verify secure storage, process-restart recovery, exact retry identity and the real native interface in three languages.

Phase 4 remains in progress until its local, native build and simulator/emulator gates pass. Results below will be updated after verification; writing a workflow does not count as passing it.

## Current limits and remaining work

- Saved web workshop reads and writes need the API. Native encrypted records and manual offline drafts are Phase 4; automatic offline synchronization is Phase 9.
- Amounts are USD integer cents and quantities use whole units. A tax engine, discounts, fractional quantities and payment-provider processing are not part of these workflows.
- Payments are recorded receipts, not charges initiated with a card or banking provider. Marking an estimate as sent records its status; it does not send an email or message.
- Workshop snapshots return the complete initial record set. Large-workshop pagination and search optimization remain scaling work; history already has explicit pagination.
- Real adapter connections, vehicle diagnostics, diagnostic reports and verified coding remain Phases 5–8. The 2013–2027 range remains a coverage goal.
- Native simulator/emulator verification is a Phase 4 gate. Physical-phone and workshop pilots, account recovery, email verification, backup recovery, monitoring, deployment and commercial onboarding remain later delivery gates.

This is a development application with verified web and database workflows. It is not a released diagnostic tool. The branch remains a draft pull request, with no production deployment configured.

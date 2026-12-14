# Phase 3: persistent garage operations

## Goal

Run a complete workshop job through the signed-in garage: customer and vehicle intake, appointment, job work, estimate, invoice, payment and parts movement. Changes must persist in PostgreSQL and remain scoped to the garage and the user's current permissions.

The normal workshop uses server records and begins empty. The existing fictional demonstration remains an explicit separate mode. Signing in must never import demonstration data into a real garage.

## Workflows

| Area | Required behavior |
|---|---|
| Customers | Create and edit contact details and notes; archive records without deleting history. |
| Vehicles | Link to a customer; maintain make, model, year, optional VIN and registration number. |
| Appointments | Schedule, reschedule, cancel and check in; keep the linked vehicle and job consistent. |
| Jobs | Record complaint, notes, assignee and work status; retain references and history. |
| Estimates | Edit draft lines, send, accept or decline, void, and convert an accepted estimate into an invoice once. |
| Invoices | Edit drafts, calculate USD totals on the server, issue with customer and vehicle snapshots, and retain issued details. |
| Payments | Record partial or full payments without overpayment; reverse an erroneous payment with a retained reason and original record. |
| Parts | Maintain the catalog, selling price and minimum quantity; calculate on-hand quantity from recorded movements. |
| Stock | Receive stock, issue it to a job and correct a movement with a linked reversal. |
| History | Retain who changed a record, when and what action occurred, within the reader's permissions. |

## Transaction rules

- Amounts are integer USD cents. Quantities use whole units in this version. Document totals are calculated from validated lines.
- Every business mutation has a unique operation ID. Retrying the same operation cannot create another payment, stock movement or document. Reusing an ID for different content is rejected.
- Edits carry the version the user last read. A conflicting edit is reported so that the user can review newer data instead of overwriting it.
- Payments and stock movements remain in history. Corrections append a linked reversal rather than rewriting the original transaction.
- Stock cannot become negative. Concurrent issues and payments are checked within database transactions.
- Issued invoices retain their customer, vehicle, line and amount details. A correction uses a documented void and replacement workflow after payment correction where necessary.
- Invoice lines describe charges. Physical stock is moved through the stock workflow; issuing an invoice must not silently deduct parts a second time.
- Job closure and financial corrections must keep payment and work states consistent. Closed work must be explicitly reopened before a correction that changes its financial state.
- Account role changes and business mutations share a garage lock, so a mutation checks the user's current authority before changing records.
- Each mutation and its audit event commit together. A failed transaction must leave neither a partial document nor a misleading successful history event.

## Interface

Keep the existing navy, teal and light visual style, with English, French and Arabic text and responsive RTL layouts. Show actual empty states, save status, permission limits and recoverable errors. Forms must not claim that data was saved after an uncertain or failed network request.

The persistent workshop requires the API for reads and writes in this phase. Native local records and automatic offline synchronization remain their own phases. An unavailable API must not switch a signed-in garage to demonstration data.

## Completion evidence

Completion requires successful real PostgreSQL tests for transaction replay, conflicting edits, garage isolation, financial and stock constraints, corrections, history and permission enforcement. Browser checks must cover a complete customer-to-payment workflow, a correction, persistence after reload, role restrictions and the three interface languages. The final implementation must pass GitHub CI before the phase tracker is marked complete.

## Verified acceptance scenarios

Local verification completed 77 logic/client/setup tests, 59 real PostgreSQL tests and 18 browser checkpoints. Browser checks used a restricted database login and fictional records. They covered the complete appointment-to-paid-job workflow; payment, invoice and stock corrections; frozen invoice snapshots and printing; stale-edit review and history; role changes; garage switching; refresh persistence; all three languages; 390-pixel Arabic layout; and an unavailable API.

Failure-injection checks also committed a payment before dropping its response, returned malformed successful JSON, expired a session during retry and signed in as another user during recovery. The original user could reconcile the identical operation without a duplicate payment, while the other user could neither view its payload nor execute it. Delayed session success/failure and out-of-order permissions are covered by deferred-response client tests.

See [implementation status](status.md) for CI evidence and [the generated roadmap](roadmap.md) for the current completion state.

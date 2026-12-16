# Internal release acceptance: phases 10–12

This is an operator checklist, not pilot evidence or authorization. Use isolated staging and synthetic records for rehearsals. Do not publish evidence containing a VIN, customer name, contact details, staff identifier, secret or database dump to this public repository.

## 10. Workshop pilot
- **simulatedWorkflow**: in an isolated garage, run customer → vehicle → appointment → job → estimate → invoice → payment/reversal and stock adjustment/reversal; reconcile quantities and cents against expected values. Use the demo's clearly marked simulated diagnostics; do not treat this as vehicle evidence.
- **realWorkshop / physicalDevice**: obtain owner permission and have an actual technician drive the same workflow on the intended devices. Record device/OS, adapter firmware, supported vehicle and module configuration, and reference-tool comparison privately. No live ECU write is part of this checklist. Leave both pending when unexecuted.
- **accessibility**: check keyboard focus, screen reader announcements, large text and EN/AR/FR including RTL on the candidate. Record concrete screen results, not just an accessibility score.
- **pilotDefectsClosed**: log observed severity and affected screen; resolve and rerun financial, tenant-boundary and data-loss failures before signoff.

## 11. Internal release
- **releaseBuilds**: from the same clean commit verify web build, disposable PostgreSQL suite and both native release artifacts. Keep artifact hashes, but do not publish builds without approval.
- **restoreDrill**: restore an encrypted fixture backup into a new disposable database, never over the original; compare migration level, row counts, invoice/payment balances, stock totals and tenant boundaries. Record achievable recovery times and data-loss window.
- **rollbackDrill**: rehearse traffic restoration to the previous build in staging; confirm schema compatibility before application rollback and test restored copy separately. Verify protected accounts, quote/invoice and payment consistency after the rehearsal.
- **alertDrill / accountRecoveryDrill**: demonstrate reliable simulated outage notification without customer data; verify account recovery revokes previous sessions and preserves garage membership. Keep signup, recovery and secrets behind authorized channels.
- **internalApproval**: obtain explicit authorization for exact artifacts, environment, rollback owner and release window. A green checklist is not approval.

## 12. Commercial launch
- **garageIsolation**: test two distinct garages across onboarding, role changes, export, removal and pending/offline state. Confirm visibility in one garage does not imply visibility in the other.
- **sandboxBilling**: verify sandbox signup, renewal, refused payment, cancellation and retry without duplicate provisioning; run through the actual billing integration when available. Do not activate live billing for this check.
- **supportDrill**: rehearse access recovery and a sample customer incident without exposing garage data; verify ownership, escalation and response handoff.
- **compatibilityEvidence**: publish no vehicle support claims without exact vehicle/module/software/function evidence and owner approval; simulator records do not qualify any vehicle.
- **launchApproval**: record separate commercial authorization, published terms and support ownership before any public launch.

## Evidence check
Run `node scripts/release-readiness.mjs /path/to/private/evidence.json`. Start with `{"candidateCommit":"<full 40-character commit>","evidence":{}}`. Each evidence key above takes `{"status":"passed","commit":"<same commit>","reference":"<private artifact identifier>","reviewer":"<authorized role or identifier>"}`. Missing, skipped and stale checks block their phase. Exit 0 means evidence fields are populated, not the events are independently authentic or production authorized. Exit 1 means incomplete, 2 invalid. No part of the checker deploys or contacts a provider.

## Run the isolated synthetic restore

On a disposable developer machine with Node.js and PostgreSQL 17 server and client binaries on PATH, run `bash scripts/rehearse-postgres-restore.sh` as a non-root user. It rejects all arguments and creates a temporary PostgreSQL cluster bound only to a random loopback port with a disposable SCRAM password and no Unix socket. It uses only the SQL migrations in the checkout and generated records, restores into a separate empty fixture database, verifies both garages' dollar and stock amounts and a foreign-scope write denial, and cleans up its fixture. Do not run it with customer archives or treat it as an operational backup tool. A passing run proves the synthetic restore only, not real backup recovery time, recoverable point in time, production recovery credentials or staging signoff.

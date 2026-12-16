# Phase 9: offline customer drafts (bounded development slice)

Review a saved customer draft while offline and choose **Send when connected**. Encrypted device storage keeps the queue scoped to the signed-in account, origin and selected garage. Ordinary drafts are not sent; a customer send that lost its response is retried with the same prepared operation and idempotency key. On app foreground entry and every 30 seconds while active, at most one eligible customer draft is attempted. Choosing **Use saved records** pauses attempts until an explicit reconnect. Going to another garage never drains the previous garage queue.

The app verifies the current session and write permission through the normal mutation path. Stale updates go to conflict review with local values retained; they are not auto-merged or automatically requeued after review. This does not queue finance, inventory, diagnostic uploads, or vehicle commands.

Verification uses the real mobile controller and SQLite store over a fixture HTTP API with persistent idempotency receipts, not a real phone or live garage. Simulator and physical network transition, independent real server/PostgreSQL replay for the new automatic path, generalized dependency and conflict handling, operating-system background processing, and additional entity coverage remain separate acceptance work.

The native API database suite now also exercises the real mobile controller and SQLite queue across restart against a migrated PostgreSQL database through the signed-in HTTP API. Its fixture drops the response only after the real API successfully commits, then verifies identical replay bytes, a replay receipt, one created row and one audit event through an independent session, and rejection with an unrelated garage's identity. This is a reproducible device-independent qualification, not an iPhone or Android foreground/background test.

## Notes on existing vehicles

Notes-only edits to a known, versioned vehicle record can now also use **Send when connected**. The editor recognizes this only when the saved version still matches the base and all identity/ownership fields are unchanged; the queue independently requires a single `notes` field. The PATCH sends only that field, an expected version and the original operation ID. Vehicle creation, identifying details, ownership changes and all diagnostic/coding commands remain outside automatic sync. If the server record has changed, the local note stays in conflict review without an automatic overwrite.

The PostgreSQL/API suite verifies post-commit response loss and exact replay for vehicle notes, one version increment and one audit event, foreign-garage denial, notes-only payload, unchanged owner and vehicle make, and a later stale queued note blocked after a separate signed-in session made a newer edit. This is app-controller acceptance against a real server and databases, not physical device acceptance.

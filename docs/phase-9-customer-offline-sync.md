# Phase 9: offline customer drafts (bounded development slice)

Review a saved customer draft while offline and choose **Send when connected**. Encrypted device storage keeps the queue scoped to the signed-in account, origin and selected garage. Ordinary drafts are not sent; a customer send that lost its response is retried with the same prepared operation and idempotency key. On app foreground entry and every 30 seconds while active, at most one eligible customer draft is attempted. Choosing **Use saved records** pauses attempts until an explicit reconnect. Going to another garage never drains the previous garage queue.

The app verifies the current session and write permission through the normal mutation path. Stale updates go to conflict review with local values retained; they are not auto-merged or automatically requeued after review. This does not queue finance, inventory, diagnostic uploads, or vehicle commands.

Verification uses the real mobile controller and SQLite store over a fixture HTTP API with persistent idempotency receipts, not a real phone or live garage. Simulator and physical network transition, independent real server/PostgreSQL replay for the new automatic path, generalized dependency and conflict handling, operating-system background processing, and additional entity coverage remain separate acceptance work.

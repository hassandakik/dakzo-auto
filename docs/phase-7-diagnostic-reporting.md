# Phase 7: diagnostic reporting and service history

The signed-in web workshop lets an authorized user filter by vehicle and see saved scans, appointment times and job creation events in one timeline. Older scan pages load through the existing garage-scoped cursor API. Comparing an older scan checks the same garage, vehicle, protocol and capture provenance; unavailable evidence is not reported as a cleared fault. Synthetic scans retain their fixture labels.

The diagnostic report downloads as a localized text file after a fresh authorization check. It excludes rendered VIN fields, raw frames, user identity and stable account/capture identifiers. A user can manually share the downloaded file; there are no public links. Any visible vehicle descriptions or user-authored evidence can still be sensitive, so review manually before sharing.

## Text evidence controls

- Authenticated browser routes use current membership, scoped capture lookup, CSRF and an exact origin when supplied. PostgreSQL applies forced garage RLS and a composite foreign key to the stored scan, which already binds its vehicle and optional job.
- Read requires diagnostic read access; add requires diagnostic-run access; remove is owner/manager only and requires UI confirmation. Files are limited to valid UTF-8 text with a simple ASCII .txt filename and 64 KiB maximum. No HTML, images, PDFs, archives, media, external URLs, preview execution or unauthenticated retrieval. Files are downloaded, not rendered.
- Eight lifetime slots per capture bound storage and preserve audit history. The browser reuses the same identifier after uncertain upload; identical uploads are replayed without a new row or audit. A differing, removed or foreign-scoped identifier does not overwrite anything.
- Removal erases the active content, retains a tombstone and appends a content-free audit event in the same transaction. This does not erase copies already downloaded or retained in backups, whose retention is a separate operational policy.

## Isolated verification

Use the normal repository check and the native PostgreSQL diagnostics API suite through the existing CI. The optional signed-in browser proof also exercises the built browser and real request handlers against a new in-process PostgreSQL database after every migration. It uses a limited RLS role and standard cookie/CSRF handling, with browser route transport instead of a listening HTTP socket. No production credentials, internet data or vehicle are involved.

```sh
npm run build -w @dakzo/web
tmp="$(mktemp -d)"
npm install --prefix "$tmp" --no-audit --no-fund playwright-core@1.66.0 @electric-sql/pglite@0.6.3
DAKZO_BROWSER_TOOLING="$tmp" CHROME_BIN="/absolute/path/to/chrome" \
  node scripts/acceptance-test/diagnostics-browser-proof.mjs
```

Reported scope is browser software only: no native attachment screen, other media types, or real vehicle acceptance.

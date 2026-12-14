# Architecture

## Initial organization

A shared TypeScript workspace supplies reusable domain logic. The mobile app handles the eventual vehicle connection. The web app handles workshop workflows. The API will later manage authenticated garage records and synchronization.

The prototype and simulator provide a development path before hardware is available.

## Data boundaries

- Monetary values use integer USD cents.
- Inventory changes have unique movement identifiers.
- Payments have unique identifiers and retain their amounts.
- Diagnostic data retains its source and timestamps.
- Coding availability depends on verified configuration evidence.
- Synchronization records must never replay a vehicle command.
- Each future garage will have separate authenticated data access.

These boundaries are represented only where implemented in the starter. Production authorization, database migrations and sync processing remain future work.

## Proposed production storage

PostgreSQL is the proposed shared database. Mobile clients will use local storage appropriate for structured offline work. The web prototype currently uses browser storage for its demonstration data.

A production design still needs local data protection, versioned synchronization, invoice numbering, inventory conflict handling, backup recovery and retention rules.

## Native vehicle integration

Real Bluetooth integration will need a native development build, adapter command framing, response parsing, supported-parameter discovery and connection recovery. Physical devices and vehicles are required to validate it.

References

- [Expo monorepos](https://docs.expo.dev/guides/monorepos/)
- [OBDLink CX developer documentation](https://support.obdlink.com/support/solutions/articles/43000746707-obdlink-cx-adapter-notes)
- [Standard and enhanced diagnostic scope](https://support.obdlink.com/support/solutions/articles/43000713278)

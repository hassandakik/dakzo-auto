# DAKZO Auto core

This package contains shared TypeScript models and small domain functions for the starter application.

## Money and inventory

Invoice amounts use integer USD cents. Quantities currently use whole units. Taxes, discounts, currency conversion and fractional labour units are not implemented.

Calculate invoice totals from the complete set of invoice lines and payment records. A repeated payment ID with the same amount counts once. Conflicting contents for one ID and overpayments are rejected.

Calculate stock from opening stock and the complete ordered movement history for one item. Repeated identical movement IDs count once. Conflicting contents and a movement that would make stock negative are rejected. The eventual persistent store must retain event IDs between synchronization attempts.

These functions do not change their inputs or store data. Invoice calculation does not issue parts from inventory.

## Locales

The supported locale identifiers are en, ar and fr. Arabic uses right-to-left direction. The USD formatting helper keeps cents exact across its accepted safe-integer range.

## Diagnostic simulation

SimulationAdapter implements the initial diagnostic connection boundary using local, fictional data. Its connect method connects only to the simulator. Scans are marked with the simulation source and an explicit disclaimer. The sample finding DEMO-001 is a synthetic interface example.

There is no Bluetooth implementation, vehicle connection, real diagnostic coverage or ECU-writing operation in this package.

## Coding evidence

The coding catalog helper requires verified evidence, a reference to that evidence, matching vehicle and module configurations, and explicit prerequisites. Planned, vendor-documented and simulated states remain unavailable.

The helper only evaluates catalog information supplied to it. It does not establish that supplied evidence is authentic, authorize a vehicle operation or execute one. A future integration must load trusted evidence and recheck current vehicle conditions.

## Development

Use the workspace test and typecheck commands from the repository root. Tests use Node's built-in test runner with TypeScript source support on Node 24.

The tests cover exact totals, retried payment and stock events, conflicting IDs, numeric boundaries, disconnected simulation sessions and unverified coding evidence.

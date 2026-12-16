# Phase 8: coding qualification (development only)

The shared `evaluateCodingAvailability` entry point checks catalog evidence only. It does not authorize, issue, or test a vehicle command. No real combination is qualified.

A verified catalog candidate must match the exact vehicle and module configuration, adapter, equipment, access and connectivity requirements. In addition, the candidate must carry a current independent review for the same operation, function and verification record. That review must bind the digest of an operation-scoped backup validated before review, and the identifier of a passing operation-scoped recovery drill for that backup. Missing, mismatched or simulated evidence fails closed.

The shared evaluator checks consistency of evidence, not its provenance. A future executor must independently authenticate the reviewer and source evidence, enforce trusted time and current roles, verify the stored backup bytes and target, persist approval and outcomes, and consume approval once atomically. No app transport, execution or registration was added. Before claiming hardware acceptance, test an exact vehicle/module/adapter combination with owner consent and verify backup and recovery under controlled conditions.

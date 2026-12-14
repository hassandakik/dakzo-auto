import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { WorkshopSnapshot } from '@dakzo/core';
import { captureConflictReview, localDateInput, localDateToIso, projectRecords, relatedLabel, reviewedConflictVersion, valuesForForm } from '../src/mobile-view-model.ts';
import type { LocalDraft } from '../src/storage/types.ts';
import { MobileApiError } from '../src/errors.ts';
import { mobileMessage, mobileText } from '../src/mobile-i18n.ts';

const garageId = randomUUID(), customerId = randomUUID();
const at = '2026-12-14T10:00:00.000Z';
const code = (expected: string) => (error: unknown) => error instanceof MobileApiError && error.code === expected;
function snapshot(): WorkshopSnapshot {
  return { garageId, role: 'owner', permissions: ['garage:read', 'customers:write', 'invoices:read'], capturedAt: at, customers: [{ id: customerId, version: 2, createdAt: at, updatedAt: at, displayName: 'Fictional current customer', phone: 'Current phone', email: null, notes: 'Current server note', archivedAt: null }], vehicles: [], jobs: [], appointments: [], parts: [], stockMovements: [], assignees: [], finance: { invoices: [], estimates: [], payments: [], paymentReversals: [] }, history: { events: [], nextCursor: null } };
}
function draft(overrides: Partial<LocalDraft> = {}): LocalDraft {
  const id = randomUUID();
  return { id, garageId, entity: 'customers', kind: 'update', localId: null, recordId: customerId, baseVersion: 1, values: { notes: 'My entered note' }, operationId: randomUUID(), state: 'conflict', accessBlocked: false, dependencies: [], errorCode: 'version_conflict', prepared: null, result: null, createdAt: at, updatedAt: at, ...overrides };
}

test('conflict review freezes the displayed server values and cannot adopt a later version silently', () => {
  const current = snapshot(); const review = captureConflictReview(current, 'customers', customerId);
  assert.equal(review?.version, 2); assert.equal(reviewedConflictVersion(current, 'customers', review), 2);
  current.customers[0]!.version = 3; current.customers[0]!.phone = 'Changed while the editor was open';
  assert.equal(review?.values.phone, 'Current phone'); assert.equal(review?.version, 2);
  assert.throws(() => reviewedConflictVersion(current, 'customers', review), code('version_conflict'));
  const reopened = captureConflictReview(current, 'customers', customerId);
  assert.equal(reviewedConflictVersion(current, 'customers', reopened), 3); assert.equal(reopened?.values.phone, 'Changed while the editor was open');
  assert.throws(() => reviewedConflictVersion(null, 'customers', reopened), code('refresh_before_review'));
});

test('record projection shows entered conflict values without changing committed server records', () => {
  const current = snapshot(); const before = structuredClone(current); const pending = draft();
  const rows = projectRecords(current, [pending], 'customers');
  assert.equal(rows[0]!.version, 2); assert.equal(rows[0]!.values.notes, 'My entered note'); assert.equal(rows[0]!.draft?.state, 'conflict');
  assert.deepEqual(current, before);
  assert.equal(projectRecords(current, [{ ...pending, accessBlocked: true }], 'customers')[0]!.values.notes, 'Current server note');
  assert.equal(projectRecords(current, [{ ...pending, state: 'applied', result: { id: customerId, entity: 'customers', version: 1, replayed: false } }], 'customers')[0]!.values.notes, 'Current server note');
});

test('linked labels follow a local parent through its acknowledged server mapping', () => {
  const id = randomUUID(); const parent = draft({ id, kind: 'create', recordId: null, baseVersion: null, localId: `local:${id}`, values: { displayName: 'Fictional local parent' }, state: 'local', errorCode: null });
  const pendingRows = projectRecords(null, [parent], 'customers');
  assert.equal(relatedLabel(pendingRows, [parent], parent.localId, 'customers'), 'Fictional local parent');
  const applied = { ...parent, state: 'applied' as const, result: { id: customerId, entity: 'customers' as const, version: 1, replayed: false } };
  const appliedRows = projectRecords(null, [applied], 'customers');
  assert.equal(appliedRows[0]!.id, customerId); assert.equal(relatedLabel(appliedRows, [applied], parent.localId, 'customers'), 'Fictional local parent');
});

test('technician job forms omit restricted linked-vehicle and assignment edits', () => {
  const values = valuesForForm('jobs', { vehicleId: randomUUID(), assignedUserId: randomUUID(), complaint: 'Retained concern', notes: 'Technician note', status: 'working' }, 'update', true);
  assert.deepEqual(values, { complaint: 'Retained concern', notes: 'Technician note', status: 'working' });
});

test('appointment form dates round-trip local minute input and reject invalid calendar days', () => {
  const input = '2026-12-14 10:30';
  assert.equal(localDateInput(localDateToIso(input)), input);
  assert.throws(() => localDateToIso('2027-02-30 10:30'), code('invalid_date'));
  assert.throws(() => localDateToIso('2026-12-14 25:00'), code('invalid_date'));
});


test('confirmed updates stay visible after a snapshot refresh failure without replacing a newer server record', () => {
  const saved = snapshot();
  const applied = draft({ state: 'applied', result: { id: customerId, entity: 'customers', version: 3, replayed: false }, values: { notes: 'Confirmed note' } });
  const projected = projectRecords(saved, [applied], 'customers');
  assert.equal(projected[0]?.values.notes, 'Confirmed note'); assert.equal(projected[0]?.version, 3);
  saved.customers[0]!.version = 4; saved.customers[0]!.notes = 'Newer server note';
  assert.equal(projectRecords(saved, [applied], 'customers')[0]?.values.notes, 'Newer server note');
});


test('unknown errors display safe localized copy instead of arbitrary backend detail', () => {
  for (const locale of ['en', 'fr', 'ar'] as const) {
    assert.equal(mobileMessage(locale, 'unrecognized_database_error'), mobileText(locale, 'genericError'));
    assert.equal(mobileMessage(locale, 'offline_session_expired'), mobileText(locale, 'session_expired'));
  }
});

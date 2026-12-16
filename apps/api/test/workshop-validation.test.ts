import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/errors.ts';
import { documentLines, integer, optionalText, requestHash, timestamp } from '../src/workshop-validation.ts';

test('workshop timestamps require an actual calendar date and explicit timezone', () => {
  assert.equal(timestamp('2028-02-29T09:30:00+02:00', 'Start'), '2028-02-29T07:30:00.000Z');
  for (const value of ['2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2026-04-31T10:00:00Z', '2026-12-01T24:00:00Z', '2026-12-01T10:00:00', 'not a date']) {
    assert.throws(() => timestamp(value, 'Start'), error => error instanceof ApiError && error.code === 'invalid_input');
  }
});

test('workshop notes preserve multiline text while rejecting control bytes and excessive size', () => {
  assert.equal(optionalText(' First line\nSecond line\tvalue ', 'Notes'), 'First line\nSecond line\tvalue');
  assert.throws(() => optionalText('bad\u0000note', 'Notes'));
  assert.throws(() => optionalText('x'.repeat(4001), 'Notes'));
});

test('document input computes exact cents and rejects zero quantities, overflow and excessive lines', () => {
  assert.equal(documentLines([{ description: 'Part', quantity: 3, unitPriceCents: 1234 }, { description: 'Labor', quantity: 1, unitPriceCents: 0 }]).totalCents, 3702);
  for (const line of [
    { description: 'Part', quantity: 0, unitPriceCents: 1 },
    { description: 'Part', quantity: 1.5, unitPriceCents: 1 },
    { description: 'Part', quantity: 2, unitPriceCents: Number.MAX_SAFE_INTEGER },
  ]) assert.throws(() => documentLines([line]));
  assert.throws(() => documentLines([{ description: 'One', quantity: 1, unitPriceCents: Number.MAX_SAFE_INTEGER }, { description: 'Two', quantity: 1, unitPriceCents: 1 }]));
  assert.throws(() => documentLines(Array.from({ length: 51 }, () => ({ description: 'Part', quantity: 1, unitPriceCents: 1 }))));
  assert.throws(() => integer('100', 'Amount'));
});

test('operation fingerprints ignore object key order but bind actor, route and exact data', () => {
  const first = requestHash('actor', 'route', { operationId: 'one', lines: [{ description: 'Part', quantity: 1, unitPriceCents: 100 }] });
  assert.equal(first, requestHash('actor', 'route', { lines: [{ unitPriceCents: 100, quantity: 1, description: 'Part' }], operationId: 'one' }));
  assert.notEqual(first, requestHash('other-actor', 'route', { operationId: 'one', lines: [{ description: 'Part', quantity: 1, unitPriceCents: 100 }] }));
  assert.notEqual(first, requestHash('actor', 'other-route', { operationId: 'one', lines: [{ description: 'Part', quantity: 1, unitPriceCents: 100 }] }));
  assert.notEqual(first, requestHash('actor', 'route', { operationId: 'one', lines: [{ description: 'Part', quantity: 2, unitPriceCents: 100 }] }));
});

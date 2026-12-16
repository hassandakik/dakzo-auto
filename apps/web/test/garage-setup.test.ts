import assert from 'node:assert/strict';
import test from 'node:test';
import { garageSetup } from '../src/garage-setup.ts';

const base = {
  role: 'owner' as const,
  garageId: 'one',
  permissions: ['customers:write', 'vehicles:write', 'jobs:write'] as Parameters<typeof garageSetup>[0]['permissions'],
  customers: [], vehicles: [], jobs: [],
};

test('new garage advances from first customer to vehicle to first job', () => {
  const customer = { id: 'c', archivedAt: null };
  const vehicle = { id: 'v', customerId: 'c', archivedAt: null };
  assert.deepEqual(garageSetup(base, 'one').filter(s => s.actionable).map(s => s.section), ['customers']);
  const first = { ...base, customers: [customer] };
  assert.deepEqual(garageSetup(first, 'one').filter(s => s.actionable).map(s => s.section), ['vehicles']);
  const second = { ...first, vehicles: [vehicle] };
  assert.deepEqual(garageSetup(second, 'one').filter(s => s.actionable).map(s => s.section), ['jobs']);
  assert.ok(garageSetup({ ...second, jobs: [{ vehicleId: 'v', status: 'closed' }] }, 'one').every(s => s.complete));
});

test('never shows another garage, restricted teammate, or unavailable write', () => {
  assert.deepEqual(garageSetup(base, 'two'), []);
  assert.deepEqual(garageSetup({ ...base, role: 'manager' }, 'one'), []);
  assert.deepEqual(garageSetup({ ...base, role: 'technician' }, 'one'), []);
  assert.ok(garageSetup({ ...base, permissions: [] }, 'one').every(s => !s.actionable));
});

test('archived records, unrelated vehicles and cancelled jobs cannot mark completion', () => {
  const gone = { ...base, customers: [{ id: 'archived', archivedAt: '2026-12-16' }], vehicles: [{ id: 'v', customerId: 'archived', archivedAt: null }], jobs: [{ vehicleId: 'v', status: 'closed' as const }] };
  assert.ok(garageSetup(gone, 'one').every(s => !s.complete));
  const active = { ...gone, customers: [{ id: 'archived', archivedAt: null }], jobs: [{ vehicleId: 'v', status: 'cancelled' as const }] };
  assert.equal(garageSetup(active, 'one')[2]?.complete, false);
});

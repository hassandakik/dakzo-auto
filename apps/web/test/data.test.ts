import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { calculateInvoiceTotals, SimulationAdapter } from '@dakzo/core';
import type { DiagnosticScan } from '@dakzo/core';
import { availableQuantity, createWorkspace, loadWorkspace, storageKey } from '../src/data.ts';
import type { Workspace } from '../src/data.ts';

function installStorage(t: TestContext, value: string | null) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  if (value !== null) values.set(storageKey, value);
  const storage = {
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, next: string) { values.set(key, next); },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return storage;
}

function loadSaved(t: TestContext, workspace: Workspace) {
  installStorage(t, JSON.stringify(workspace));
  return loadWorkspace();
}

test('saved workspace roundtrip preserves simulated scans, stock receipts, and partial payments', async t => {
  const workspace = createWorkspace();
  const adapter = new SimulationAdapter();
  await adapter.connect();
  const raw = await adapter.scan();
  await adapter.disconnect();
  workspace.scans.push({ id: 'scan-roundtrip', jobId: 'job-1', raw });
  workspace.movements.push({
    id: 'receipt-roundtrip', partId: 'part-1', delta: 3, jobId: null,
    recordedAt: '2026-12-14T09:00:00.000Z',
  });
  workspace.jobs[0]!.notes = 'Fictional saved inspection note';
  workspace.invoices[0]!.payments.push({
    id: 'payment-roundtrip', amountCents: 500, recordedAt: '2026-12-14T09:00:00.000Z',
  });
  const storage = installStorage(t, null);
  storage.setItem(storageKey, JSON.stringify(workspace));

  const loaded = loadWorkspace();

  assert.equal(loaded.recovered, false);
  assert.equal(loaded.storageAvailable, true);
  assert.deepEqual(loaded.data, workspace);
  assert.equal(availableQuantity(loaded.data, loaded.data.parts[0]!), 15);
  const invoice = loaded.data.invoices[0]!;
  assert.deepEqual(calculateInvoiceTotals(invoice.lines, invoice.payments), {
    subtotalCents: 6500, totalCents: 6500, paidCents: 2500, balanceCents: 4000,
  });
});

test('incomplete persisted simulation scan is rejected before the UI can dereference its fields', t => {
  const workspace = createWorkspace();
  workspace.scans.push({
    id: 'scan-incomplete', jobId: 'job-1',
    raw: { source: 'simulation' } as DiagnosticScan,
  });

  const loaded = loadSaved(t, workspace);

  assert.equal(loaded.recovered, true);
  assert.equal(loaded.storageAvailable, true);
  assert.deepEqual(loaded.data.scans, []);
});

test('persisted movement with an unknown part is rejected instead of entering the inventory view', t => {
  const workspace = createWorkspace();
  workspace.movements.push({
    id: 'movement-orphan', partId: 'missing-part', delta: 1, jobId: null,
    recordedAt: '2026-12-14T09:00:00.000Z',
  });

  const loaded = loadSaved(t, workspace);

  assert.equal(loaded.recovered, true);
  assert.deepEqual(loaded.data.movements, []);
});

test('persisted invoice with an invalid issue timestamp is rejected', t => {
  const workspace = createWorkspace();
  workspace.invoices[0]!.issuedAt = 'not-a-timestamp';

  const loaded = loadSaved(t, workspace);

  assert.equal(loaded.recovered, true);
  assert.equal(Number.isFinite(Date.parse(loaded.data.invoices[0]!.issuedAt)), true);
});

test('persisted payment with an invalid timestamp is rejected', t => {
  const workspace = createWorkspace();
  workspace.invoices[0]!.payments[0]!.recordedAt = 'not-a-timestamp';

  const loaded = loadSaved(t, workspace);

  assert.equal(loaded.recovered, true);
  assert.equal(Number.isFinite(Date.parse(loaded.data.invoices[0]!.payments[0]!.recordedAt)), true);
});

test('unavailable device storage is reported without preventing a temporary demo workspace', t => {
  const storage = installStorage(t, null);
  storage.getItem = () => { throw new Error('Storage access is blocked'); };

  const loaded = loadWorkspace();

  assert.equal(loaded.storageAvailable, false);
  assert.equal(loaded.data.version, 1);
  assert.ok(loaded.data.jobs.length > 0);
  assert.deepEqual(loaded.data.scans, []);
});

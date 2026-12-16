import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkshopSnapshot } from '@dakzo/core';
import { AccountApi, AccountApiError } from '../src/account-client.ts';
import type { AccountSession } from '../src/account-client.ts';
import {
  WorkshopApi, canResumeWorkshopOperation, hasUncertainOutcome, shouldRetainWorkshopOperation, parseWorkshopHistory, parseWorkshopMoney,
  parseWorkshopMutation, parseWorkshopSnapshot, prepareWorkshopOperation,
  snapshotMatchesScope, workshopScopeIdentity,
} from '../src/workshop-client.ts';

const id = (number: number) => '10000000-0000-4000-8000-' + number.toString().padStart(12, '0');
const garageId = id(1); const userId = id(90); const when = '2026-12-14T10:00:00.000Z';
const record = (number: number) => ({ id: id(number), version: 1, createdAt: when, updatedAt: when });
const rejected = (error: unknown) => error instanceof AccountApiError && error.code === 'invalid_response';
function snapshot(): WorkshopSnapshot {
  return {
    garageId, role: 'owner', permissions: ['customers:read', 'customers:write', 'vehicles:read', 'vehicles:write', 'jobs:read', 'jobs:write', 'appointments:read', 'appointments:write', 'inventory:read', 'inventory:write', 'invoices:read', 'invoices:write'], capturedAt: when,
    customers: [{ ...record(2), displayName: 'Example Customer', email: null, phone: null, notes: '', archivedAt: null }],
    vehicles: [{ ...record(3), customerId: id(2), make: 'Mercedes-Benz', model: 'A220', modelYear: 2019, vin: null, registrationNumber: 'EXAMPLE', notes: '', archivedAt: null }],
    jobs: [{ ...record(4), vehicleId: id(3), reference: 'JOB-000001', status: 'working', assignedUserId: userId, complaint: 'Example service', notes: '' }],
    appointments: [], parts: [{ ...record(5), sku: 'EXAMPLE-PART', name: 'Example part', unitPriceCents: 6000, minimumQuantity: 2, quantity: 5, currency: 'USD', archivedAt: null }], stockMovements: [],
    assignees: [{ userId, displayName: 'Example Owner', role: 'owner' }],
    finance: { estimates: [], invoices: [], payments: [], paymentReversals: [] }, history: { events: [], nextCursor: null },
  };
}
function withInvoice(): WorkshopSnapshot {
  const data = snapshot();
  data.finance!.invoices.push({
    ...record(6), jobId: id(4), estimateId: null, reference: 'INV-000001', status: 'issued', currency: 'USD', totalCents: 12000, paidCents: 2000, balanceCents: 10000,
    lines: [{ id: id(7), partId: id(5), description: 'Two example parts', quantity: 2, unitPriceCents: 6000, position: 0 }],
    customerSnapshot: { id: id(2), displayName: 'Customer at issue', email: null, phone: null },
    vehicleSnapshot: { id: id(3), make: 'Mercedes-Benz', model: 'A220', modelYear: 2019, vin: null, registrationNumber: 'OLD-PLATE' },
    issuedAt: when, voidedAt: null, voidReason: '',
  });
  data.finance!.payments.push({ id: id(8), invoiceId: id(6), amountCents: 2000, currency: 'USD', method: 'cash', reference: '', recordedBy: userId, recordedAt: when, reversalId: null });
  return data;
}
function session(): AccountSession {
  return { user: { id: userId, displayName: 'Example Owner', email: 'owner@example.invalid', locale: 'en' }, registrationEnabled: true, csrfToken: 'a'.repeat(64), garages: [{ id: garageId, name: 'Example Garage', role: 'owner', currency: 'USD', permissions: snapshot().permissions }] };
}

test('workshop parser accepts an empty garage without inserting fictional records', () => {
  const data = snapshot(); data.customers = []; data.vehicles = []; data.jobs = []; data.parts = []; data.assignees = [];
  const actual = parseWorkshopSnapshot(data, garageId);
  assert.equal(actual.customers.length, 0); assert.equal(actual.jobs.length, 0); assert.deepEqual(actual.finance?.invoices, []);
});

test('workshop responses reject another garage, duplicate records and broken relationships', () => {
  assert.throws(() => parseWorkshopSnapshot(snapshot(), id(99)), rejected);
  const duplicate = snapshot(); duplicate.customers.push({ ...duplicate.customers[0] });
  assert.throws(() => parseWorkshopSnapshot(duplicate, garageId), rejected);
  const wrongCustomer = snapshot(); wrongCustomer.vehicles[0].customerId = id(99);
  assert.throws(() => parseWorkshopSnapshot(wrongCustomer, garageId), rejected);
  const wrongVehicle = snapshot(); wrongVehicle.jobs[0].vehicleId = id(99);
  assert.throws(() => parseWorkshopSnapshot(wrongVehicle, garageId), rejected);
  const wrongPart = withInvoice(); wrongPart.finance!.invoices[0].lines[0].partId = id(99);
  assert.throws(() => parseWorkshopSnapshot(wrongPart, garageId), rejected);
  const invalidQuantity = snapshot(); invalidQuantity.parts[0].quantity = -1;
  assert.throws(() => parseWorkshopSnapshot(invalidQuantity, garageId), rejected);
});

test('technician and viewer snapshots must omit finance and financial history', () => {
  for (const role of ['technician', 'viewer'] as const) {
    const data = snapshot(); data.role = role; data.finance = null; data.permissions = ['customers:read', 'vehicles:read', 'jobs:read', ...(role === 'technician' ? ['jobs:write'] : [])];
    assert.equal(parseWorkshopSnapshot(data, garageId).finance, null);
    assert.throws(() => parseWorkshopSnapshot({ ...data, finance: snapshot().finance }, garageId), rejected);
    assert.throws(() => parseWorkshopSnapshot({ ...data, permissions: ['invoices:read'], finance: snapshot().finance }, garageId), rejected);
    const event = { id: id(21), actorUserId: userId, actorName: 'Example Owner', action: 'invoices.created', entityType: 'invoices', entityId: id(6), details: { totalCents: 12000 }, createdAt: when };
    assert.throws(() => parseWorkshopSnapshot({ ...data, history: { events: [event], nextCursor: null } }, garageId), rejected);
    assert.throws(() => parseWorkshopHistory({ events: [event], nextCursor: null }, false), rejected);
  }
  assert.throws(() => parseWorkshopSnapshot({ ...snapshot(), finance: null }, garageId), rejected);
});

test('invoice snapshots retain issued identity and reject inconsistent money or currency', () => {
  const data = withInvoice();
  const parsed = parseWorkshopSnapshot(data, garageId);
  assert.equal(parsed.finance!.invoices[0].customerSnapshot!.displayName, 'Customer at issue');
  assert.equal(parsed.finance!.invoices[0].vehicleSnapshot!.registrationNumber, 'OLD-PLATE');
  data.customers[0].displayName = 'Edited current customer'; data.vehicles[0].registrationNumber = 'NEW-PLATE';
  assert.equal(parsed.finance!.invoices[0].customerSnapshot!.displayName, 'Customer at issue');
  for (const edit of [
    (value: WorkshopSnapshot) => { value.finance!.invoices[0].balanceCents = 9999; },
    (value: WorkshopSnapshot) => { value.finance!.invoices[0].lines[0].unitPriceCents = 6001; },
    (value: WorkshopSnapshot) => { value.finance!.invoices[0].customerSnapshot = null; },
    (value: WorkshopSnapshot) => { value.finance!.payments[0].amountCents = 1000; },
  ]) {
    const invalid = withInvoice(); edit(invalid); assert.throws(() => parseWorkshopSnapshot(invalid, garageId), rejected);
  }
  const wrongCurrency = withInvoice();
  assert.throws(() => parseWorkshopSnapshot({ ...wrongCurrency, finance: { ...wrongCurrency.finance, invoices: wrongCurrency.finance!.invoices.map(value => ({ ...value, currency: 'EUR' })) } }, garageId), rejected);
});

test('full payment reversal accepts its 500-codepoint reason and a void invoice has zero balance', () => {
  const data = withInvoice(); const invoice = data.finance!.invoices[0]; const payment = data.finance!.payments[0];
  invoice.status = 'void'; invoice.paidCents = 0; invoice.balanceCents = 0; invoice.voidedAt = when; invoice.voidReason = 'Duplicate invoice'; payment.reversalId = id(9);
  data.finance!.paymentReversals.push({ id: id(9), paymentId: payment.id, invoiceId: invoice.id, amountCents: payment.amountCents, reason: '🔧'.repeat(500), recordedBy: userId, recordedAt: when });
  assert.equal(parseWorkshopSnapshot(data, garageId).finance!.invoices[0].balanceCents, 0);
  data.finance!.paymentReversals[0].reason += 'x';
  assert.throws(() => parseWorkshopSnapshot(data, garageId), rejected);
});

test('snapshot cache identity changes with user, garage, membership and access removal', () => {
  const account = session(); const data = snapshot(); const captured = workshopScopeIdentity(account, garageId);
  assert.equal(snapshotMatchesScope(data, captured, captured, garageId), true);
  assert.equal(snapshotMatchesScope(data, captured, workshopScopeIdentity({ ...account, user: { ...account.user!, id: id(91) } }, garageId), garageId), false);
  assert.equal(snapshotMatchesScope(data, captured, workshopScopeIdentity({ ...account, garages: [{ ...account.garages[0], role: 'viewer', permissions: ['jobs:read'] }] }, garageId), garageId), false);
  assert.equal(snapshotMatchesScope(data, captured, workshopScopeIdentity({ ...account, garages: [] }, garageId), garageId), false);
  assert.equal(snapshotMatchesScope(data, captured, workshopScopeIdentity({ user: null, garages: [], registrationEnabled: true }, garageId), garageId), false);
  assert.equal(snapshotMatchesScope(data, captured, captured, id(99)), false);
  assert.equal(workshopScopeIdentity({ ...account, garages: [{ ...account.garages[0], permissions: [...account.garages[0].permissions].reverse() }] }, garageId), captured);
});

test('prepared writes freeze nested payloads and keep their operation identity for exact retries', () => {
  const original = { jobId: id(4), lines: [{ description: 'Labour', quantity: 1, unitPriceCents: 12500 }] };
  const prepared = prepareWorkshopOperation(garageId, '/invoices', 'POST', original);
  original.lines[0].unitPriceCents = 25000;
  assert.equal((prepared.body.lines as typeof original.lines)[0].unitPriceCents, 12500);
  assert.equal(Object.isFrozen(prepared), true); assert.equal(Object.isFrozen(prepared.body), true);
  assert.equal(Object.isFrozen((prepared.body.lines as typeof original.lines)[0]), true);
  const edited = prepareWorkshopOperation(garageId, '/invoices', 'POST', original);
  assert.notEqual(prepared.body.operationId, edited.body.operationId);
  assert.throws(() => prepareWorkshopOperation(garageId, '/invoices', 'POST', { operationId: id(50) }), error => error instanceof AccountApiError && error.code === 'invalid_operation');
  assert.throws(() => prepareWorkshopOperation(garageId, '/../../auth/logout', 'POST', {}));
  assert.throws(() => prepareWorkshopOperation(garageId, 'https://example.invalid/invoices', 'POST', {}));
});

test('lost mutation response reuses exactly one operation with same-origin CSRF requests', async () => {
  const calls: { path: string; init: RequestInit }[] = []; const applied = new Set<string>(); let lost = true;
  const account = new AccountApi(async (input, init) => {
    const path = String(input); calls.push({ path, init: init ?? {} });
    if (path.endsWith('/auth/session')) return Response.json(session());
    const body = JSON.parse(String(init?.body)); const replayed = applied.has(body.operationId); applied.add(body.operationId);
    if (lost) { lost = false; throw new TypeError('Connection closed after commit'); }
    return Response.json({ id: id(8), entity: 'payments', replayed });
  });
  await account.session(); const api = new WorkshopApi(account);
  const prepared = prepareWorkshopOperation(garageId, '/invoices/' + id(6) + '/payments', 'POST', { amountCents: 2000, method: 'cash', reference: '' });
  await assert.rejects(api.mutate(prepared), error => hasUncertainOutcome(error));
  assert.equal((await api.mutate(prepared)).replayed, true); assert.equal(applied.size, 1);
  assert.equal(calls[1].path, '/api/v1/garages/' + garageId + '/workshop/invoices/' + id(6) + '/payments');
  assert.equal(calls[1].init.body, calls[2].init.body); assert.equal(calls[1].init.credentials, 'same-origin');
  assert.equal(new Headers(calls[1].init.headers).get('X-CSRF-Token'), session().csrfToken);
  assert.equal(new Headers(calls[1].init.headers).get('Authorization'), null);
});

test('malformed successful mutation JSON remains uncertain and retries the original payload', async () => {
  const bodies: string[] = []; let requests = 0;
  const api = new WorkshopApi(new AccountApi(async (_input, init) => {
    bodies.push(String(init?.body)); requests++;
    if (requests === 1) return new Response('{"id":', { status: 201, headers: { 'Content-Type': 'application/json' } });
    return Response.json({ id: id(8), entity: 'payments', replayed: true });
  }));
  const prepared = prepareWorkshopOperation(garageId, '/invoices/' + id(6) + '/payments', 'POST', { amountCents: 2000 });
  await assert.rejects(api.mutate(prepared), error => error instanceof AccountApiError && error.status === 201 && error.code === 'invalid_response' && hasUncertainOutcome(error));
  assert.equal((await api.mutate(prepared)).replayed, true); assert.equal(bodies[0], bodies[1]);
});

test('confirmed conflicts and authorization errors differ from uncertain outcomes', () => {
  for (const status of [400, 401, 403, 404, 409, 422]) assert.equal(hasUncertainOutcome(new AccountApiError('request_failed', status)), false);
  for (const status of [0, 500, 502, 503]) assert.equal(hasUncertainOutcome(new AccountApiError('request_failed', status)), true);
  assert.equal(hasUncertainOutcome(new AccountApiError('invalid_response', 200)), true);
  assert.throws(() => parseWorkshopMutation({ id: id(4), entity: 'unknown', replayed: false }), rejected);
  assert.throws(() => parseWorkshopMutation({ id: id(4), entity: 'jobs', version: 0, replayed: false }), rejected);
  assert.equal(parseWorkshopMutation({ id: id(4), entity: 'jobs', version: 2, replayed: true }).version, 2);
});

test('USD entry uses exact safe integer cents and rejects ambiguous or overprecise values', () => {
  for (const [input, expected] of [['0', 0], ['0.01', 1], ['12,50', 1250], ['10.5', 1050], ['90071992547409.91', Number.MAX_SAFE_INTEGER]] as const) assert.equal(parseWorkshopMoney(input), expected);
  for (const input of ['', '-1', '1,234.50', '1e3', '1.001', 'Infinity', '90071992547409.92']) assert.equal(parseWorkshopMoney(input), null);
});


test('an already uncertain save stays unresolved through lost authorization and is tied to its original account', () => {
  const prepared = prepareWorkshopOperation(garageId, '/invoices/' + id(6) + '/payments', 'POST', { amountCents: 2000 });
  for (const status of [401, 403, 404, 429]) {
    const denied = new AccountApiError('permission_denied', status);
    assert.equal(shouldRetainWorkshopOperation(denied, false), false);
    assert.equal(shouldRetainWorkshopOperation(denied, true), true);
  }
  assert.equal(shouldRetainWorkshopOperation(new AccountApiError('version_conflict', 409), true), false);
  assert.equal(canResumeWorkshopOperation(prepared, userId, session()), true);
  assert.equal(canResumeWorkshopOperation(prepared, userId, { ...session(), user: { ...session().user!, id: id(91) } }), false);
  assert.equal(canResumeWorkshopOperation(prepared, userId, { ...session(), garages: [] }), false);
  assert.equal(canResumeWorkshopOperation(prepared, userId, { user: null, garages: [], registrationEnabled: true }), false);
  assert.equal(canResumeWorkshopOperation(prepared, null, session()), false);
});

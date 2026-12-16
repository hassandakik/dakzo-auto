import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import type { DatabaseClient } from '@dakzo/database';
import type { WorkshopHistoryPage, WorkshopInvoice, WorkshopMutationResult, WorkshopSnapshot } from '@dakzo/core';
import { createApiServer } from '../../src/server.ts';
import { newToken } from '../../src/security.ts';

const origin = 'http://127.0.0.1:5173';
const runId = randomUUID().replaceAll('-', '');
const password = `Workshop test only ${newToken()}`;
const email = (label: string) => `${label}.${runId}@example.invalid`;
type ErrorBody = { error?: { code: string; message: string } };
type AccountResponse = { user: { id: string }; garages: { id: string }[]; csrfToken: string };

class Client {
  base: string;
  cookie = '';
  csrf = '';
  userId = '';
  constructor(base: string) { this.base = base; }
  async call<T = WorkshopMutationResult>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(this.base + path, { method, headers: { ...(this.cookie ? { Cookie: this.cookie } : {}), ...(method !== 'GET' ? { Origin: origin, 'X-CSRF-Token': this.csrf } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json() as T & ErrorBody;
    const nextCookie = response.headers.get('set-cookie');
    if (nextCookie) this.cookie = nextCookie.split(';')[0]!;
    if ('user' in (data as object)) {
      const account = data as unknown as AccountResponse;
      this.csrf = account.csrfToken;
      this.userId = account.user?.id;
    }
    return { status: response.status, data };
  }
}

class PausingDatabase extends Database {
  gate?: { reached: () => void; released: Promise<void> };
  override withGarage<Result>(garageId: string, work: (client: DatabaseClient) => Promise<Result>): Promise<Result> {
    const gate = this.gate;
    this.gate = undefined;
    return super.withGarage(garageId, client => work(new Proxy(client, {
      get(target, key, receiver) {
        if (key !== 'query') return Reflect.get(target, key, receiver);
        return async (sql: string, values?: unknown[]) => {
          const result = await target.query(sql, values);
          if (gate && sql.startsWith('SELECT * FROM customers')) { gate.reached(); await gate.released; }
          return result;
        };
      },
    })));
  }
}

describe('persistent workshop HTTP operations with PostgreSQL', { concurrency: false, timeout: 120000 }, () => {
  let admin: Database;
  let runtime: Database;
  let pausedRuntime: PausingDatabase;
  let owner: Client;
  let manager: Client;
  let technician: Client;
  let outsider: Client;
  let garageId: string;
  let otherGarageId: string;
  let customerId: string;
  let vehicleId: string;
  let otherCustomerId: string;
  let otherVehicleId: string;
  let otherJobId: string;
  let pausedBase: string;
  const roleName = `dakzo_workshop_${runId.slice(0, 12)}`;
  const servers: Server[] = [];
  const unexpected: unknown[] = [];
  const basePath = (garage = garageId) => `/api/v1/garages/${garage}/workshop`;

  async function start(database: Database) {
    const server = createApiServer({ database, allowedOrigins: [origin], registrationEnabled: true, rateLimit: { ipLimit: 200, emailLimit: 100 }, onUnexpectedError: error => unexpected.push(error) });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  async function signup(base: string, label: string, invitation?: { garageId: string; token: string }) {
    const client = new Client(base);
    const result = await client.call<AccountResponse>('POST', '/api/v1/auth/register', { email: email(label), password, displayName: `Fixture ${label}`, ...(invitation ? { invitation } : { garageName: `Fixture ${label} garage` }) });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return { client, garageId: result.data.garages[0]!.id };
  }
  async function snapshot(client = owner, garage = garageId): Promise<WorkshopSnapshot> {
    const result = await client.call<WorkshopSnapshot>('GET', basePath(garage));
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }
  async function command(path: string, fields: Record<string, unknown>, method = 'POST', client = owner, garage = garageId): Promise<WorkshopMutationResult> {
    const result = await client.call(method, basePath(garage) + path, { operationId: randomUUID(), ...fields });
    assert.ok(result.status >= 200 && result.status < 300, `${result.status} ${JSON.stringify(result.data)}`);
    return result.data;
  }
  async function reject(path: string, fields: Record<string, unknown>, code: string, method = 'POST', client = owner, garage = garageId) {
    const result = await client.call(method, basePath(garage) + path, { operationId: randomUUID(), ...fields });
    assert.ok(result.status >= 400 && result.status < 500, `${result.status} ${JSON.stringify(result.data)}`);
    assert.equal(result.data.error?.code, code, JSON.stringify(result.data));
    return result;
  }
  async function job(client = owner, garage = garageId, vehicle = vehicleId) { return command('/jobs', { vehicleId: vehicle, complaint: 'Fixture complaint', notes: 'First line\nSecond line' }, 'POST', client, garage); }
  async function invoice(amount = 10000, issue = true) {
    const work = await job();
    const draft = await command('/invoices', { jobId: work.id, lines: [{ description: 'Fixture service', quantity: 1, unitPriceCents: amount }] });
    const doc = issue ? await command(`/invoices/${draft.id}/issue`, { version: draft.version }) : draft;
    return { job: work, invoice: doc };
  }
  async function currentInvoice(id: string): Promise<WorkshopInvoice> { return (await snapshot()).finance!.invoices.find(row => row.id === id)!; }

  before(async () => {
    const connectionString = process.env.TEST_DATABASE_URL;
    if (!connectionString) throw new Error('TEST_DATABASE_URL must name a disposable PostgreSQL test database.');
    admin = new Database(connectionString);
    await runMigrations(admin);
    const rolePassword = newToken();
    const creation = await admin.query<{ statement: string }>("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS statement", [roleName, rolePassword]);
    await admin.query(creation.rows[0]!.statement);
    await grantRuntimePrivileges(admin, roleName);
    const url = new URL(connectionString); url.username = roleName; url.password = rolePassword;
    runtime = new Database({ connectionString: url.toString(), application_name: roleName });
    pausedRuntime = new PausingDatabase(url.toString());
    const base = await start(runtime);
    pausedBase = await start(pausedRuntime);
    const own = await signup(base, 'owner'); owner = own.client; garageId = own.garageId;
    const other = await signup(base, 'outsider'); outsider = other.client; otherGarageId = other.garageId;
    for (const label of ['technician', 'manager'] as const) {
      const invitation = await owner.call<{ token: string }>('POST', `/api/v1/garages/${garageId}/invitations`, { email: email(label), role: label });
      assert.equal(invitation.status, 201);
      const created = await signup(base, label, { garageId, token: invitation.data.token });
      if (label === 'technician') technician = created.client; else manager = created.client;
    }
    customerId = (await command('/customers', { displayName: 'Fixture customer', email: 'customer@example.invalid', phone: '+1 555 0100', notes: 'Fixture notes' })).id;
    vehicleId = (await command('/vehicles', { customerId, make: 'Example', model: 'Workshop test', modelYear: 2019 })).id;
    otherCustomerId = (await command('/customers', { displayName: 'Other fixture customer' }, 'POST', outsider, otherGarageId)).id;
    otherVehicleId = (await command('/vehicles', { customerId: otherCustomerId, make: 'Other', model: 'Fixture', modelYear: 2020 }, 'POST', outsider, otherGarageId)).id;
    otherJobId = (await job(outsider, otherGarageId, otherVehicleId)).id;
  });

  after(async () => {
    for (const server of servers) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (runtime) await runtime.close();
    if (pausedRuntime) await pausedRuntime.close();
    if (admin) {
      const users = await admin.query<{ id: string }>('SELECT id FROM users WHERE email LIKE $1', [`%.${runId}@example.invalid`]);
      if (users.rows.length) {
        const ids = users.rows.map(row => row.id);
        await admin.query('DELETE FROM garages WHERE id IN (SELECT garage_id FROM garage_memberships WHERE user_id = ANY($1::uuid[]))', [ids]);
        await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]);
      }
      await admin.transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
        await client.query(`DROP OWNED BY "${roleName}"`);
        await client.query(`DROP ROLE "${roleName}"`);
      });
      await admin.close();
    }
  });

  test('authentication, exact origin, CSRF and garage boundaries apply to every workshop write', async () => {
    const anonymous = new Client(owner.base);
    assert.equal((await anonymous.call('GET', basePath())).status, 401);
    assert.equal((await outsider.call('GET', basePath())).status, 404);
    assert.equal((await owner.call('POST', basePath() + '/customers', { operationId: randomUUID(), displayName: 'No CSRF' }, { 'X-CSRF-Token': '' })).data.error?.code, 'csrf_invalid');
    assert.equal((await owner.call('POST', basePath() + '/customers', { operationId: randomUUID(), displayName: 'Bad origin' }, { Origin: 'https://elsewhere.example.invalid' })).data.error?.code, 'origin_not_allowed');
    await reject('/customers', { displayName: 'No injected garage', garageId: otherGarageId }, 'invalid_input');
    await reject('/vehicles', { customerId: otherCustomerId, make: 'Example', model: 'No link', modelYear: 2019 }, 'not_found');
    await reject('/invoices', { jobId: otherJobId, lines: [{ description: 'No link', quantity: 1, unitPriceCents: 1 }] }, 'not_found');
    assert.ok(!(await snapshot()).customers.some(row => row.id === otherCustomerId));
  });

  test('a mutation replay is durable, payload- and actor-bound, and has one audit event', async () => {
    const operationId = randomUUID();
    const first = await command('/customers', { operationId, displayName: 'زبون تجريبي', notes: 'First\nSecond' });
    const again = await command('/customers', { notes: 'First\nSecond', displayName: 'زبون تجريبي', operationId });
    assert.equal(first.id, again.id); assert.equal(first.replayed, false); assert.equal(again.replayed, true);
    await reject('/customers', { operationId, displayName: 'Different name' }, 'idempotency_conflict');
    await reject('/customers', { operationId, displayName: 'زبون تجريبي', notes: 'First\nSecond' }, 'idempotency_conflict', 'POST', manager);
    const persisted = await admin.query<{ count: string }>('SELECT count(*) FROM audit_events WHERE garage_id = $1 AND entity_id = $2', [garageId, first.id]);
    assert.equal(persisted.rows[0]!.count, '1');
    assert.equal((await snapshot()).customers.find(row => row.id === first.id)!.notes, 'First\nSecond');
  });

  test('optimistic versions prevent overwriting another edit and archive preserves linked history', async () => {
    const created = await command('/customers', { displayName: 'Versioned fixture' });
    const changed = await command(`/customers/${created.id}`, { version: created.version, displayName: 'First editor' }, 'PATCH');
    assert.equal(changed.version, 2);
    await reject(`/customers/${created.id}`, { version: created.version, displayName: 'Stale editor' }, 'version_conflict', 'PATCH');
    const archived = await command(`/customers/${created.id}/archive`, { version: changed.version, archived: true });
    await reject('/vehicles', { customerId: created.id, make: 'Example', model: 'Archived owner', modelYear: 2019 }, 'record_archived');
    await reject(`/customers/${created.id}`, { version: archived.version, displayName: 'Archived edit' }, 'record_archived', 'PATCH');
    const restored = await command(`/customers/${created.id}/archive`, { version: archived.version, archived: false });
    assert.equal(restored.version, 4);
    const main = (await snapshot()).customers.find(row => row.id === customerId)!;
    await reject(`/customers/${customerId}/archive`, { version: main.version, archived: true }, 'record_in_use');
  });

  test('appointment dates and job links are validated and concurrent check-in creates one job', async () => {
    await reject('/appointments', { vehicleId, startsAt: '2026-02-30T10:00:00Z', endsAt: '2026-03-01T12:00:00Z' }, 'invalid_input');
    await reject('/appointments', { vehicleId, startsAt: '2026-12-15T10:00:00Z', endsAt: '2026-12-15T09:00:00Z' }, 'invalid_input');
    const otherLocalVehicle = await command('/vehicles', { customerId, make: 'Example', model: 'Second vehicle', modelYear: 2021 });
    const work = await job();
    await reject('/appointments', { vehicleId: otherLocalVehicle.id, jobId: work.id, startsAt: '2026-12-15T10:00:00Z', endsAt: '2026-12-15T11:00:00Z' }, 'invalid_input');
    const booking = await command('/appointments', { vehicleId, startsAt: '2026-12-15T10:00:00+02:00', endsAt: '2026-12-15T11:00:00+02:00', service: 'Fixture appointment' });
    const beforeCount = (await snapshot()).jobs.length;
    const competing = await Promise.all([1, 2].map(() => owner.call('POST', basePath() + `/appointments/${booking.id}/check-in`, { operationId: randomUUID(), version: booking.version })));
    assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
    const current = await snapshot();
    const appointment = current.appointments.find(row => row.id === booking.id)!;
    assert.equal(appointment.status, 'checked_in'); assert.ok(appointment.jobId);
    assert.equal(current.jobs.length, beforeCount + 1);
    assert.equal(appointment.startsAt, '2026-12-15T08:00:00.000Z');
    await reject(`/appointments/${booking.id}`, { version: appointment.version, status: 'cancelled' }, 'invalid_state', 'PATCH');
  });

  test('a booked appointment can still be cancelled after its linked job is cancelled', async () => {
    const work = await job();
    const booking = await command('/appointments', { vehicleId, jobId: work.id, startsAt: '2026-12-16T10:00:00Z', endsAt: '2026-12-16T11:00:00Z' });
    await command(`/jobs/${work.id}`, { version: work.version, status: 'cancelled', reason: 'Fixture booking cancelled' }, 'PATCH');
    await command(`/appointments/${booking.id}`, { version: booking.version, status: 'cancelled' }, 'PATCH');
    assert.equal((await snapshot()).appointments.find(row => row.id === booking.id)!.status, 'cancelled');
  });

  test('stock receipts, concurrent issues and append-only corrections preserve an exact nonnegative balance', async () => {
    const part = await command('/parts', { sku: `STOCK-${randomUUID()}`, name: 'Fixture filter', unitPriceCents: 2500, minimumQuantity: 2 });
    const edited = await command(`/parts/${part.id}`, { version: part.version, name: 'Fixture filter edited' }, 'PATCH');
    assert.equal(edited.version, 2);
    const receipt = await command('/stock-movements', { partId: part.id, delta: 10, reason: 'Fixture receipt' });
    const work = await job();
    const operationId = randomUUID();
    const issue = await command('/stock-movements', { operationId, partId: part.id, jobId: work.id, delta: -6, reason: 'Fixture installation' });
    assert.equal((await command('/stock-movements', { operationId, partId: part.id, jobId: work.id, delta: -6, reason: 'Fixture installation' })).replayed, true);
    await reject(`/stock-movements/${receipt.id}/reverse`, { reason: 'Cannot erase used receipt' }, 'insufficient_stock');
    const competing = await Promise.all([1, 2].map(() => owner.call('POST', basePath() + '/stock-movements', { operationId: randomUUID(), partId: part.id, jobId: work.id, delta: -3, reason: 'Competing issue' })));
    assert.deepEqual(competing.map(result => result.status).sort(), [201, 409]);
    assert.equal((await snapshot()).parts.find(row => row.id === part.id)!.quantity, 1);
    const reversed = await command(`/stock-movements/${issue.id}/reverse`, { reason: 'Return unused fixture parts' });
    await reject(`/stock-movements/${issue.id}/reverse`, { reason: 'Duplicate return' }, 'movement_reversed');
    await reject(`/stock-movements/${reversed.id}/reverse`, { reason: 'Reverse reversal' }, 'invalid_state');
    const current = await snapshot();
    assert.equal(current.parts.find(row => row.id === part.id)!.quantity, 7);
    assert.equal(current.stockMovements.find(row => row.id === issue.id)!.reversedById, reversed.id);
    await reject(`/parts/${part.id}/archive`, { version: edited.version, archived: true }, 'record_in_use');
  });

  test('draft documents calculate totals on the server and reject stale line replacement', async () => {
    const work = await job();
    const draft = await command('/invoices', { jobId: work.id, lines: [{ description: 'Fixture service', quantity: 3, unitPriceCents: 1234 }] });
    assert.equal((await currentInvoice(draft.id)).totalCents, 3702);
    await reject(`/invoices/${draft.id}`, { version: draft.version, totalCents: 1, lines: [{ description: 'Invalid injected total', quantity: 1, unitPriceCents: 1 }] }, 'invalid_input', 'PATCH');
    const updated = await command(`/invoices/${draft.id}`, { version: draft.version, lines: [{ description: 'Updated fixture', quantity: 2, unitPriceCents: 2000 }] }, 'PATCH');
    await reject(`/invoices/${draft.id}`, { version: draft.version, lines: [{ description: 'Stale replacement', quantity: 1, unitPriceCents: 1 }] }, 'version_conflict', 'PATCH');
    const current = await currentInvoice(draft.id);
    assert.equal(current.version, updated.version); assert.equal(current.totalCents, 4000); assert.equal(current.lines[0]!.description, 'Updated fixture');
  });

  test('accepted estimates convert into one draft invoice and never move stock', async () => {
    const work = await job();
    const part = await command('/parts', { sku: `EST-${randomUUID()}`, name: 'Fixture estimated part', unitPriceCents: 1000 });
    await command('/stock-movements', { partId: part.id, delta: 5, reason: 'Fixture receipt' });
    const draft = await command('/estimates', { jobId: work.id, lines: [{ partId: part.id, description: 'Fixture estimate', quantity: 2, unitPriceCents: 1000 }] });
    await reject(`/estimates/${draft.id}/status`, { version: draft.version, status: 'accepted' }, 'invalid_state');
    const sent = await command(`/estimates/${draft.id}/status`, { version: draft.version, status: 'sent' });
    await reject(`/estimates/${draft.id}`, { version: sent.version, lines: [{ description: 'Cannot edit', quantity: 1, unitPriceCents: 1 }] }, 'document_immutable', 'PATCH');
    const accepted = await command(`/estimates/${draft.id}/status`, { version: sent.version, status: 'accepted' });
    const operationId = randomUUID();
    const converted = await command(`/estimates/${draft.id}/convert`, { operationId, version: accepted.version });
    const replay = await command(`/estimates/${draft.id}/convert`, { operationId, version: accepted.version });
    assert.equal(replay.id, converted.id); assert.equal(replay.replayed, true);
    await reject(`/estimates/${draft.id}/convert`, { version: accepted.version }, 'estimate_converted');
    await reject(`/estimates/${draft.id}/status`, { version: accepted.version, status: 'void', reason: 'Active converted invoice' }, 'estimate_converted');
    const state = await snapshot();
    assert.equal(state.parts.find(row => row.id === part.id)!.quantity, 5);
    assert.equal(state.finance!.invoices.find(row => row.id === converted.id)!.estimateId, draft.id);
    assert.equal(state.finance!.estimates.find(row => row.id === draft.id)!.convertedInvoiceId, converted.id);
  });

  test('issued invoices freeze customer and vehicle snapshots and retain immutable lines', async () => {
    const created = await invoice(4500);
    const original = await currentInvoice(created.invoice.id);
    const customer = (await snapshot()).customers.find(row => row.id === customerId)!;
    await command(`/customers/${customerId}`, { version: customer.version, displayName: `Renamed fixture ${randomUUID()}` }, 'PATCH');
    await reject(`/invoices/${original.id}`, { version: original.version, lines: [{ description: 'Forbidden edit', quantity: 1, unitPriceCents: 1 }] }, 'document_immutable', 'PATCH');
    const after = await currentInvoice(original.id);
    assert.deepEqual(after.customerSnapshot, original.customerSnapshot); assert.deepEqual(after.vehicleSnapshot, original.vehicleSnapshot);
    assert.deepEqual(after.lines, original.lines); assert.equal(after.totalCents, 4500);
    assert.ok(after.issuedAt); assert.equal(after.customerSnapshot!.id, customerId);
  });

  test('concurrent payments cannot overpay and concurrent identical retries write one receipt', async () => {
    const created = await invoice(10000);
    const competing = await Promise.all([7000, 5000].map(amountCents => owner.call('POST', basePath() + `/invoices/${created.invoice.id}/payments`, { operationId: randomUUID(), amountCents })));
    assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
    const paid = await currentInvoice(created.invoice.id);
    assert.ok(paid.paidCents === 7000 || paid.paidCents === 5000); assert.equal(paid.balanceCents, 10000 - paid.paidCents);
    const second = await invoice(7500);
    const operationId = randomUUID();
    const retries = await Promise.all([1, 2].map(() => owner.call('POST', basePath() + `/invoices/${second.invoice.id}/payments`, { operationId, amountCents: 7500, method: 'bank', reference: 'Fixture receipt' })));
    assert.deepEqual(retries.map(result => result.status), [200, 200]);
    assert.equal(retries[0]!.data.id, retries[1]!.data.id);
    assert.equal(retries.filter(result => result.data.replayed).length, 1);
    const state = await snapshot();
    assert.equal(state.finance!.payments.filter(row => row.invoiceId === second.invoice.id).length, 1);
    assert.equal(state.finance!.invoices.find(row => row.id === second.invoice.id)!.balanceCents, 0);
    await reject(`/invoices/${second.invoice.id}/payments`, { amountCents: 1 }, 'overpayment');
  });

  test('payment reversal is retained and must precede invoice void; replacement keeps a new number', async () => {
    const created = await invoice(6500);
    const payment = await command(`/invoices/${created.invoice.id}/payments`, { amountCents: 2000, method: 'cash' });
    await reject(`/invoices/${created.invoice.id}/void`, { version: created.invoice.version, reason: 'Wrong fixture document' }, 'invoice_has_payments');
    const operationId = randomUUID();
    const reversal = await command(`/payments/${payment.id}/reverse`, { operationId, reason: 'Wrong payment fixture' });
    assert.equal((await command(`/payments/${payment.id}/reverse`, { operationId, reason: 'Wrong payment fixture' })).replayed, true);
    await reject(`/payments/${payment.id}/reverse`, { reason: 'Second reversal' }, 'payment_reversed');
    assert.equal((await currentInvoice(created.invoice.id)).balanceCents, 6500);
    await command(`/invoices/${created.invoice.id}/void`, { version: created.invoice.version, reason: 'Wrong fixture document' });
    const state = await snapshot();
    const voided = state.finance!.invoices.find(row => row.id === created.invoice.id)!;
    assert.equal(voided.status, 'void'); assert.equal(voided.totalCents, 6500); assert.equal(voided.paidCents, 0); assert.equal(voided.balanceCents, 0);
    assert.equal(state.finance!.payments.find(row => row.id === payment.id)!.reversalId, reversal.id);
    assert.ok(state.finance!.paymentReversals.some(row => row.id === reversal.id && row.amountCents === 2000));
    await reject(`/invoices/${voided.id}/payments`, { amountCents: 1 }, 'invalid_state');
    const replacement = await command('/invoices', { jobId: created.job.id, lines: [{ description: 'Replacement', quantity: 1, unitPriceCents: 6000 }] });
    assert.notEqual((await currentInvoice(replacement.id)).reference, voided.reference);
  });

  test('job closure requires paid invoices and corrections require an explicit manager reopening', async () => {
    const created = await invoice(5000);
    await reject(`/jobs/${created.job.id}`, { version: created.job.version, status: 'closed' }, 'invalid_state', 'PATCH');
    const ready = await command(`/jobs/${created.job.id}`, { version: created.job.version, status: 'ready' }, 'PATCH', technician);
    await reject(`/jobs/${created.job.id}`, { version: ready.version, status: 'closed' }, 'permission_denied', 'PATCH', technician);
    await reject(`/jobs/${created.job.id}`, { version: ready.version, status: 'closed' }, 'job_unpaid', 'PATCH');
    const payment = await command(`/invoices/${created.invoice.id}/payments`, { amountCents: 5000 });
    const closed = await command(`/jobs/${created.job.id}`, { version: ready.version, status: 'closed' }, 'PATCH', manager);
    await reject(`/payments/${payment.id}/reverse`, { reason: 'Closed job payment' }, 'job_closed');
    await reject(`/invoices/${created.invoice.id}/void`, { version: created.invoice.version, reason: 'Closed job document' }, 'job_closed');
    await reject(`/jobs/${created.job.id}`, { version: closed.version, status: 'ready' }, 'job_closed', 'PATCH');
    const reopened = await command(`/jobs/${created.job.id}`, { version: closed.version, status: 'ready', reason: 'Correct a fixture payment' }, 'PATCH', manager);
    await command(`/payments/${payment.id}/reverse`, { reason: 'Correct a fixture payment' });
    await reject(`/jobs/${created.job.id}`, { version: reopened.version, status: 'closed' }, 'job_unpaid', 'PATCH');
  });

  test('job cancellation requires document and stock corrections and can be explicitly reopened', async () => {
    const created = await invoice(1000, false);
    const part = await command('/parts', { sku: `CANCEL-${randomUUID()}`, name: 'Cancellation fixture part', unitPriceCents: 1000 });
    await command('/stock-movements', { partId: part.id, delta: 3, reason: 'Fixture receipt' });
    const issued = await command('/stock-movements', { partId: part.id, jobId: created.job.id, delta: -1, reason: 'Fixture issue' });
    await reject(`/jobs/${created.job.id}`, { version: created.job.version, status: 'cancelled', reason: 'Cancelled service' }, 'job_has_invoices', 'PATCH');
    await command(`/invoices/${created.invoice.id}/void`, { version: created.invoice.version, reason: 'Cancelled service' });
    await reject(`/jobs/${created.job.id}`, { version: created.job.version, status: 'cancelled', reason: 'Cancelled service' }, 'job_has_stock', 'PATCH');
    await command(`/stock-movements/${issued.id}/reverse`, { reason: 'Return unused part' });
    const cancelled = await command(`/jobs/${created.job.id}`, { version: created.job.version, status: 'cancelled', reason: 'Cancelled service' }, 'PATCH');
    await reject(`/jobs/${created.job.id}`, { version: cancelled.version, status: 'inspection', reason: 'Restart service' }, 'permission_denied', 'PATCH', technician);
    const reopened = await command(`/jobs/${created.job.id}`, { version: cancelled.version, status: 'inspection', reason: 'Restart service' }, 'PATCH', manager);
    assert.equal((await snapshot()).jobs.find(row => row.id === created.job.id)!.version, reopened.version);
  });

  test('large reversed payment history cannot lose precision in the active balance', async () => {
    const created = await invoice(Number.MAX_SAFE_INTEGER);
    for (let iteration = 0; iteration < 2; iteration += 1) {
      const payment = await command(`/invoices/${created.invoice.id}/payments`, { amountCents: Number.MAX_SAFE_INTEGER });
      await command(`/payments/${payment.id}/reverse`, { reason: 'Large-value precision fixture' });
    }
    await command(`/invoices/${created.invoice.id}/payments`, { amountCents: 3 });
    const current = await currentInvoice(created.invoice.id);
    assert.equal(current.paidCents, 3);
    assert.equal(current.balanceCents, Number.MAX_SAFE_INTEGER - 3);
  });

  test('technician and viewer responses exclude finance, including history and operation replays after demotion', async () => {
    const state = await snapshot(technician);
    assert.equal(state.finance, null);
    assert.ok(state.history.events.every(event => !['estimates', 'invoices', 'payments', 'payment-reversals'].includes(event.entityType)));
    assert.ok(state.assignees.every(member => !Object.hasOwn(member, 'email')));
    assert.equal((await technician.call('GET', basePath() + '/history?entityType=invoices')).status, 403);
    await reject('/invoices', { jobId: otherJobId, lines: [{ description: 'Cannot access', quantity: 1, unitPriceCents: 1 }] }, 'permission_denied', 'POST', technician);
    const work = await job(); const operationId = randomUUID();
    await command(`/jobs/${work.id}`, { operationId, version: work.version, notes: 'Technician work' }, 'PATCH', technician);
    const changed = await owner.call('PATCH', `/api/v1/garages/${garageId}/members/${technician.userId}`, { role: 'viewer' }); assert.equal(changed.status, 200);
    await reject(`/jobs/${work.id}`, { operationId, version: work.version, notes: 'Technician work' }, 'permission_denied', 'PATCH', technician);
    assert.equal((await snapshot(technician)).finance, null);
    await owner.call('PATCH', `/api/v1/garages/${garageId}/members/${technician.userId}`, { role: 'technician' });
  });

  test('failed receipt persistence rolls back the financial document, lines, number and audit together', async () => {
    const work = await job(); const operationId = randomUUID();
    const trigger = `test_ops_receipt_${runId.slice(0, 12)}`;
    const beforeState = await snapshot();
    const beforeCounter = await admin.query<{ next_value: string }>("SELECT next_value FROM document_counters WHERE garage_id = $1 AND kind = 'invoice'", [garageId]);
    await admin.query(`CREATE FUNCTION public.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $test$ BEGIN IF NEW.operation_id = '${operationId}'::uuid THEN RAISE EXCEPTION 'Fixture write failure' USING ERRCODE = '23514'; END IF; RETURN NEW; END; $test$`);
    await admin.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON operation_receipts FOR EACH ROW EXECUTE FUNCTION public.${trigger}()`);
    try {
      await reject('/invoices', { operationId, jobId: work.id, lines: [{ description: 'Rollback fixture', quantity: 1, unitPriceCents: 100 }] }, 'invalid_state');
      const afterState = await snapshot();
      assert.equal(afterState.finance!.invoices.length, beforeState.finance!.invoices.length);
      assert.equal((await admin.query("SELECT next_value FROM document_counters WHERE garage_id = $1 AND kind = 'invoice'", [garageId])).rows[0]!.next_value, beforeCounter.rows[0]!.next_value);
      assert.equal((await admin.query('SELECT 1 FROM operation_receipts WHERE garage_id = $1 AND operation_id = $2', [garageId, operationId])).rowCount, 0);
      assert.equal(afterState.history.events.length, beforeState.history.events.length);
    } finally { await admin.query(`DROP TRIGGER ${trigger} ON operation_receipts`); await admin.query(`DROP FUNCTION public.${trigger}()`); }
  });

  test('snapshot SHARE locking prevents a concurrent write from mixing record generations', async () => {
    let reach!: () => void; const reached = new Promise<void>(resolve => { reach = resolve; });
    let release!: () => void; const released = new Promise<void>(resolve => { release = resolve; });
    pausedRuntime.gate = { reached: reach, released };
    const pausedClient = new Client(pausedBase); pausedClient.cookie = owner.cookie; pausedClient.csrf = owner.csrf;
    const reading = snapshot(pausedClient); await reached;
    const operationId = randomUUID();
    const writing = command('/customers', { operationId, displayName: 'Concurrent snapshot fixture' });
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const lock = await admin.query<{ count: string }>("SELECT count(*) FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM garages%FOR UPDATE'", [roleName]);
        if (lock.rows[0]!.count !== '0') { blocked = true; break; }
        await pause(20);
      }
      assert.equal(blocked, true, 'Concurrent mutation should wait for the snapshot garage SHARE lock');
    } finally { release(); }
    const [state, created] = await Promise.all([reading, writing]);
    assert.ok(!state.customers.some(row => row.id === created.id));
    assert.ok((await snapshot()).customers.some(row => row.id === created.id));
    assert.ok(state.vehicles.every(vehicle => state.customers.some(customer => customer.id === vehicle.customerId)));
  });

  test('history pagination keeps sub-millisecond events and excludes financial history from staff', async () => {
    await admin.query(`INSERT INTO audit_events (garage_id, actor_user_id, action, entity_type, entity_id, details, created_at)
      SELECT $1, $2, 'customers.pagination_fixture', 'customers', $3, jsonb_build_object('fixture', sequence), clock_timestamp() + sequence * interval '1 microsecond' FROM generate_series(1, 105) sequence`, [garageId, owner.userId, customerId]);
    const first = await owner.call<WorkshopHistoryPage>('GET', basePath() + `/history?entityType=customers&entityId=${customerId}`);
    assert.equal(first.status, 200); assert.equal(first.data.events.length, 100); assert.ok(first.data.nextCursor);
    const second = await owner.call<WorkshopHistoryPage>('GET', basePath() + `/history?entityType=customers&entityId=${customerId}&cursor=${first.data.nextCursor}`);
    const events = [...first.data.events, ...second.data.events].filter(event => event.action === 'customers.pagination_fixture');
    assert.equal(events.length, 105); assert.equal(new Set(events.map(event => event.id)).size, 105);
    assert.ok((await snapshot(technician)).history.events.every(event => !['estimates', 'invoices', 'payments', 'payment-reversals'].includes(event.entityType)));
  });

  test('valid large documents fit the bounded body while oversized requests fail cleanly', async () => {
    const work = await job();
    const lines = Array.from({ length: 50 }, (_, index) => ({ description: `Line ${index} ${'ش'.repeat(480)}`, quantity: 1, unitPriceCents: 1 }));
    const created = await command('/invoices', { jobId: work.id, lines });
    assert.equal((await currentInvoice(created.id)).totalCents, 50);
    const result = await owner.call('POST', basePath() + '/customers', { operationId: randomUUID(), displayName: 'Too large', notes: 'x'.repeat(140000) });
    assert.equal(result.status, 413); assert.equal(result.data.error?.code, 'body_too_large');
    assert.deepEqual(unexpected, []);
  });
});

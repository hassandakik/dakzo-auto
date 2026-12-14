import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { Database, grantRuntimePrivileges, loadMigrations, runMigrations } from '../src/index.ts';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for workshop database integration tests.');
const admin = new Database({ connectionString, max: 2 });
const suffix = randomBytes(8).toString('hex');
const role = `dakzo_workshop_${suffix}`;
const password = randomBytes(32).toString('hex');
const ownerId = randomUUID();
const garageA = randomUUID();
const garageB = randomUUID();
const vehicleA = randomUUID();
const vehicleB = randomUUID();
let runtime: Database | undefined;
let roleCreated = false;
let fixturesCreated = false;

const hasCode = (code: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === code;
const database = () => { assert.ok(runtime); return runtime; };
const scoped = (garageId: string, sql: string, values: unknown[] = []) => database().withGarage(garageId, client => client.query(sql, values));

async function createJob(garageId: string = garageA): Promise<string> {
  const id = randomUUID();
  await scoped(garageId, 'INSERT INTO public.jobs (id, garage_id, vehicle_id, reference) VALUES ($1, $2, $3, $4)',
    [id, garageId, garageId === garageA ? vehicleA : vehicleB, `TEST-${id}`]);
  return id;
}

async function createPart(garageId: string = garageA): Promise<string> {
  const id = randomUUID();
  await scoped(garageId, 'INSERT INTO public.parts (id, garage_id, sku, name) VALUES ($1, $2, $3, $4)', [id, garageId, `TEST-${id}`, 'Fictional test part']);
  return id;
}

async function createInvoice(options: { garageId?: string; jobId?: string; issue?: boolean; total?: number; estimateId?: string } = {}): Promise<string> {
  const garageId = options.garageId ?? garageA;
  const jobId = options.jobId ?? await createJob(garageId);
  const id = randomUUID();
  const total = options.total ?? 10000;
  await database().withGarage(garageId, async client => {
    await client.query('INSERT INTO public.invoices (id, garage_id, job_id, reference, total_cents, estimate_id) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, garageId, jobId, `TEST-${id}`, total, options.estimateId ?? null]);
    await client.query('INSERT INTO public.invoice_lines (garage_id, invoice_id, description, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)',
      [garageId, id, 'Fictional service', 1, total]);
    if (options.issue) await client.query("UPDATE public.invoices SET status = 'issued', issued_at = clock_timestamp(), customer_snapshot = $1, vehicle_snapshot = $2 WHERE id = $3",
      [JSON.stringify({ displayName: 'Fictional customer' }), JSON.stringify({ make: 'Demonstration', model: 'Fixture', modelYear: 2019 }), id]);
  });
  return id;
}

async function createPayment(invoiceId: string, amount = 10000, garageId: string = garageA): Promise<string> {
  const id = randomUUID();
  await scoped(garageId, 'INSERT INTO public.payments (id, garage_id, invoice_id, amount_cents, idempotency_key, recorded_by) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, garageId, invoiceId, amount, randomUUID(), ownerId]);
  return id;
}

async function reversePayment(paymentId: string, amount = 10000, garageId: string = garageA): Promise<string> {
  const id = randomUUID();
  await scoped(garageId, 'INSERT INTO public.payment_reversals (id, garage_id, payment_id, amount_cents, reason, idempotency_key, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, garageId, paymentId, amount, 'Fixture correction', randomUUID(), ownerId]);
  return id;
}

async function movement(partId: string, delta: number, jobId: string | null = null, reversesId: string | null = null, garageId: string = garageA): Promise<string> {
  const id = randomUUID();
  await scoped(garageId, 'INSERT INTO public.stock_movements (id, garage_id, part_id, delta, job_id, reverses_id, reason, idempotency_key, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    [id, garageId, partId, delta, jobId, reversesId, 'Fixture stock operation', randomUUID(), ownerId]);
  return id;
}

before(async () => {
  await runMigrations(admin);
  await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION`);
  roleCreated = true;
  await grantRuntimePrivileges(admin, role);
  const runtimeUrl = new URL(connectionString);
  runtimeUrl.username = role;
  runtimeUrl.password = password;
  runtime = new Database({ connectionString: runtimeUrl.href, max: 4 });
  await database().assertRuntimeRole();
  await admin.transaction(async client => {
    await client.query('INSERT INTO public.users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)',
      [ownerId, `workshop-${suffix}@example.invalid`, 'Fixture owner', 'fixture-only-not-a-login-password']);
    await client.query('INSERT INTO public.garages (id, name) VALUES ($1, $2), ($3, $4)', [garageA, 'Fictional workshop A', garageB, 'Fictional workshop B']);
    await client.query("INSERT INTO public.garage_memberships (garage_id, user_id, role) VALUES ($1, $2, 'owner'), ($3, $2, 'owner')", [garageA, ownerId, garageB]);
  });
  fixturesCreated = true;
  for (const [garageId, vehicleId] of [[garageA, vehicleA], [garageB, vehicleB]]) {
    await database().withGarage(garageId!, async client => {
      const customerId = randomUUID();
      await client.query('INSERT INTO public.customers (id, garage_id, display_name) VALUES ($1, $2, $3)', [customerId, garageId, 'Fictional customer']);
      await client.query('INSERT INTO public.vehicles (id, garage_id, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5, $6)',
        [vehicleId, garageId, customerId, 'Demonstration', 'Fixture', 2019]);
    });
  }
}, { timeout: 120000 });

after(async () => {
  try {
    await runtime?.close();
    if (fixturesCreated) {
      // Exercise complete fixture cleanup, including final-document lines.
      await admin.query('DELETE FROM public.garages WHERE id = ANY($1::uuid[])', [[garageA, garageB]]);
      await admin.query('DELETE FROM public.users WHERE id = $1', [ownerId]);
    }
    if (roleCreated) {
      await admin.query(`DROP OWNED BY "${role}"`);
      await admin.query(`DROP ROLE "${role}"`);
    }
  } finally { await admin.close(); }
});

test('the operations migration preserves existing documents and advances their numbering', { timeout: 120000 }, async () => {
  const name = `dakzo_upgrade_${suffix}`;
  let created = false;
  let legacy: Database | undefined;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(connectionString);
    url.pathname = `/${name}`;
    legacy = new Database(url.href);
    const migrations = await loadMigrations();
    await runMigrations(legacy, migrations.filter(value => value.version === '001'));
    const garageId = randomUUID(), customerId = randomUUID(), vehicleId = randomUUID(), jobId = randomUUID();
    await legacy.query('INSERT INTO public.garages (id, name) VALUES ($1, $2)', [garageId, 'Existing fictional workshop']);
    await legacy.query('INSERT INTO public.customers (id, garage_id, display_name) VALUES ($1, $2, $3)', [customerId, garageId, 'Existing fictional customer']);
    await legacy.query('INSERT INTO public.vehicles (id, garage_id, customer_id, make, model, model_year) VALUES ($1, $2, $3, $4, $5, $6)',
      [vehicleId, garageId, customerId, 'Demonstration', 'Existing fixture', 2019]);
    await legacy.query('INSERT INTO public.jobs (id, garage_id, vehicle_id, reference) VALUES ($1, $2, $3, $4)', [jobId, garageId, vehicleId, 'JOB-000042']);
    await legacy.query('INSERT INTO public.estimates (garage_id, job_id, reference) VALUES ($1, $2, $3)', [garageId, jobId, 'EST-000012']);
    await legacy.query('INSERT INTO public.invoices (garage_id, job_id, reference) VALUES ($1, $2, $3)', [garageId, jobId, 'INV-000009']);
    assert.deepEqual((await runMigrations(legacy)).applied, migrations.filter(value => value.version !== '001').map(value => value.version));
    const counters = await legacy.query<{ kind: string; next_value: string }>('SELECT kind, next_value FROM public.document_counters ORDER BY kind');
    assert.deepEqual(counters.rows, [{ kind: 'estimate', next_value: '12' }, { kind: 'invoice', next_value: '9' }, { kind: 'job', next_value: '42' }]);
    const next = await legacy.query<{ next_value: string }>("UPDATE public.document_counters SET next_value = next_value + 1 WHERE garage_id = $1 AND kind = 'job' RETURNING next_value", [garageId]);
    assert.equal(next.rows[0]!.next_value, '43');
    assert.equal((await legacy.query('SELECT id FROM public.jobs WHERE id = $1 AND reference = $2', [jobId, 'JOB-000042'])).rowCount, 1);
    assert.deepEqual((await runMigrations(legacy)).applied, []);
  } finally {
    await legacy?.close();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
  }
});

test('operation receipts are scoped, immutable and unique within each garage', async () => {
  const operationId = randomUUID();
  const insert = (garageId: string) => scoped(garageId, 'INSERT INTO public.operation_receipts (garage_id, operation_id, request_hash, response) VALUES ($1, $2, $3, $4)',
    [garageId, operationId, 'a'.repeat(64), JSON.stringify({ id: 'fixture-record' })]);
  await insert(garageA);
  assert.equal((await database().query('SELECT operation_id FROM public.operation_receipts')).rowCount, 0);
  assert.equal((await scoped(garageB, 'SELECT operation_id FROM public.operation_receipts WHERE operation_id = $1', [operationId])).rowCount, 0);
  await assert.rejects(insert(garageA), hasCode('23505'));
  await insert(garageB);
  await assert.rejects(scoped(garageA, 'UPDATE public.operation_receipts SET response = $1 WHERE operation_id = $2', ['{}', operationId]), hasCode('42501'));
  await assert.rejects(scoped(garageA, 'DELETE FROM public.operation_receipts WHERE operation_id = $1', [operationId]), hasCode('42501'));
});

test('document allocation is isolated and concurrent increments do not reuse a number', async () => {
  const allocate = () => scoped(garageA, "INSERT INTO public.document_counters (garage_id, kind, next_value) VALUES ($1, 'job', 1) ON CONFLICT (garage_id, kind) DO UPDATE SET next_value = public.document_counters.next_value + 1 RETURNING next_value", [garageA]);
  const results = await Promise.all([allocate(), allocate()]);
  assert.deepEqual(results.map(result => Number(result.rows[0]!.next_value)).sort(), [1, 2]);
  assert.equal((await scoped(garageB, 'SELECT kind FROM public.document_counters')).rowCount, 0);
  await assert.rejects(scoped(garageA, 'INSERT INTO public.document_counters (garage_id, kind, next_value) VALUES ($1, $2, $3)', [garageB, 'invoice', 1]), hasCode('42501'));
});

test('invoice issuance validates line totals and freezes every posted amount and line', async () => {
  const invoiceId = await createInvoice();
  await scoped(garageA, 'DELETE FROM public.invoice_lines WHERE invoice_id = $1', [invoiceId]);
  await scoped(garageA, 'INSERT INTO public.invoice_lines (garage_id, invoice_id, description, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)',
    [garageA, invoiceId, 'Replacement draft line', 2, 4000]);
  const issue = () => scoped(garageA, "UPDATE public.invoices SET status = 'issued', issued_at = clock_timestamp(), customer_snapshot = $1, vehicle_snapshot = $2 WHERE id = $3",
    [JSON.stringify({ displayName: 'Fictional customer' }), JSON.stringify({ model: 'Fixture' }), invoiceId]);
  await assert.rejects(issue(), hasCode('23514'));
  await scoped(garageA, 'UPDATE public.invoices SET total_cents = 8000 WHERE id = $1', [invoiceId]);
  await issue();
  await assert.rejects(scoped(garageA, 'UPDATE public.invoices SET total_cents = 9000 WHERE id = $1', [invoiceId]), hasCode('23514'));
  await assert.rejects(scoped(garageA, 'UPDATE public.invoices SET customer_snapshot = $1 WHERE id = $2', ['{}', invoiceId]), hasCode('23514'));
  await assert.rejects(scoped(garageA, 'UPDATE public.invoice_lines SET unit_price_cents = 5000 WHERE invoice_id = $1', [invoiceId]), hasCode('23514'));
  await assert.rejects(scoped(garageA, 'DELETE FROM public.invoice_lines WHERE invoice_id = $1', [invoiceId]), hasCode('23514'));
  await assert.rejects(scoped(garageA, 'INSERT INTO public.invoice_lines (garage_id, invoice_id, description, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)',
    [garageA, invoiceId, 'Unexpected extra line', 1, 100]), hasCode('23514'));
});

test('payments cannot overpay an invoice even when two independent connections race', async () => {
  const invoiceId = await createInvoice({ issue: true });
  const results = await Promise.allSettled([createPayment(invoiceId, 6000), createPayment(invoiceId, 6000)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.ok(rejected?.status === 'rejected' && hasCode('23514')(rejected.reason));
  const total = await scoped(garageA, 'SELECT sum(amount_cents)::text AS total FROM public.payments WHERE invoice_id = $1', [invoiceId]);
  assert.equal(total.rows[0]!.total, '6000');
  await assert.rejects(createPayment(await createInvoice(), 1), hasCode('23514'));
});

test('full payment reversals preserve the original payment and make voiding explicit', async () => {
  const invoiceId = await createInvoice({ issue: true });
  const paymentId = await createPayment(invoiceId);
  const voidInvoice = () => scoped(garageA, "UPDATE public.invoices SET status = 'void', void_reason = $1, voided_at = clock_timestamp() WHERE id = $2", ['Fixture correction', invoiceId]);
  await assert.rejects(voidInvoice(), hasCode('23514'));
  await assert.rejects(reversePayment(paymentId, 9999), hasCode('23514'));
  await assert.rejects(reversePayment(paymentId, 10000, garageB), hasCode('23503'));
  const reversalId = await reversePayment(paymentId);
  await assert.rejects(reversePayment(paymentId), hasCode('23505'));
  await assert.rejects(scoped(garageA, 'UPDATE public.payments SET amount_cents = 1 WHERE id = $1', [paymentId]), hasCode('42501'));
  await assert.rejects(scoped(garageA, 'DELETE FROM public.payment_reversals WHERE id = $1', [reversalId]), hasCode('42501'));
  await voidInvoice();
  const saved = await scoped(garageA, 'SELECT status, total_cents, customer_snapshot, void_reason FROM public.invoices WHERE id = $1', [invoiceId]);
  assert.equal(saved.rows[0]!.status, 'void');
  assert.equal(saved.rows[0]!.total_cents, '10000');
  assert.equal(saved.rows[0]!.customer_snapshot.displayName, 'Fictional customer');
  assert.equal((await scoped(garageA, 'SELECT id FROM public.payments WHERE id = $1', [paymentId])).rowCount, 1);
  await assert.rejects(createPayment(invoiceId, 1), hasCode('23514'));
  await assert.rejects(scoped(garageA, "UPDATE public.invoices SET status = 'draft' WHERE id = $1", [invoiceId]), hasCode('23514'));
});

test('stock corrections retain the exact original part and job and cannot be applied twice', async () => {
  const partId = await createPart(), anotherPart = await createPart(), jobId = await createJob();
  await movement(partId, 5);
  const issuedId = await movement(partId, -2, jobId);
  await assert.rejects(movement(partId, 1, jobId, issuedId), hasCode('23514'));
  await assert.rejects(movement(anotherPart, 2, jobId, issuedId), hasCode('23514'));
  await assert.rejects(movement(partId, 2, null, issuedId), hasCode('23514'));
  const reversedId = await movement(partId, 2, jobId, issuedId);
  await assert.rejects(movement(partId, 2, jobId, issuedId), hasCode('23505'));
  await assert.rejects(movement(partId, -2, jobId, reversedId), hasCode('23514'));
  const balance = await scoped(garageA, 'SELECT sum(delta)::text AS quantity FROM public.stock_movements WHERE part_id = $1', [partId]);
  assert.equal(balance.rows[0]!.quantity, '5');
  await assert.rejects(scoped(garageA, 'DELETE FROM public.stock_movements WHERE id = $1', [issuedId]), hasCode('42501'));
});

test('stock bounds remain valid during concurrent issues and unsafe receipts', async () => {
  const partId = await createPart(), jobId = await createJob();
  await movement(partId, 5);
  const results = await Promise.allSettled([movement(partId, -3, jobId), movement(partId, -3, jobId)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(results.some(result => result.status === 'rejected' && hasCode('23514')(result.reason)));
  await assert.rejects(movement(partId, Number.MAX_SAFE_INTEGER), hasCode('23514'));
  await assert.rejects(movement(partId, -1), hasCode('23514'));
  await assert.rejects(movement(partId, 1, jobId), hasCode('23514'));
  const balance = await scoped(garageA, 'SELECT sum(delta)::text AS quantity FROM public.stock_movements WHERE part_id = $1', [partId]);
  assert.equal(balance.rows[0]!.quantity, '2');
});

test('sent estimates freeze their lines and conversion is restricted to their accepted job once', async () => {
  const jobId = await createJob(), anotherJob = await createJob(), estimateId = randomUUID();
  await scoped(garageA, 'INSERT INTO public.estimates (id, garage_id, job_id, reference, total_cents) VALUES ($1, $2, $3, $4, $5)', [estimateId, garageA, jobId, `TEST-${estimateId}`, 10000]);
  await scoped(garageA, 'INSERT INTO public.estimate_lines (garage_id, estimate_id, description, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)', [garageA, estimateId, 'Fictional service', 1, 10000]);
  await assert.rejects(createInvoice({ jobId, estimateId }), hasCode('23514'));
  await scoped(garageA, "UPDATE public.estimates SET status = 'sent' WHERE id = $1", [estimateId]);
  await assert.rejects(scoped(garageA, 'DELETE FROM public.estimate_lines WHERE estimate_id = $1', [estimateId]), hasCode('23514'));
  await assert.rejects(scoped(garageA, 'UPDATE public.estimate_lines SET quantity = 2 WHERE estimate_id = $1', [estimateId]), hasCode('23514'));
  await scoped(garageA, "UPDATE public.estimates SET status = 'accepted' WHERE id = $1", [estimateId]);
  await assert.rejects(createInvoice({ jobId: anotherJob, estimateId }), hasCode('23514'));
  const invoiceId = await createInvoice({ jobId, estimateId });
  await assert.rejects(createInvoice({ jobId, estimateId }), hasCode('23505'));
  await assert.rejects(scoped(garageA, "UPDATE public.estimates SET status = 'void', void_reason = 'Fixture correction' WHERE id = $1", [estimateId]), hasCode('23514'));
  await scoped(garageA, "UPDATE public.invoices SET status = 'void', void_reason = 'Fixture correction', voided_at = clock_timestamp() WHERE id = $1", [invoiceId]);
  await scoped(garageA, "UPDATE public.estimates SET status = 'void', void_reason = 'Fixture correction' WHERE id = $1", [estimateId]);
});

test('closed jobs must reopen before payment and stock corrections', async () => {
  const jobId = await createJob(), partId = await createPart();
  await movement(partId, 1);
  const issueId = await movement(partId, -1, jobId);
  const invoiceId = await createInvoice({ jobId, issue: true });
  const paymentId = await createPayment(invoiceId);
  await scoped(garageA, "UPDATE public.jobs SET status = 'closed' WHERE id = $1", [jobId]);
  await assert.rejects(reversePayment(paymentId), hasCode('23514'));
  await assert.rejects(movement(partId, 1, jobId, issueId), hasCode('23514'));
  await scoped(garageA, "UPDATE public.jobs SET status = 'ready' WHERE id = $1", [jobId]);
  await reversePayment(paymentId);
  await movement(partId, 1, jobId, issueId);
});

test('a failed operation rolls back its receipt, payment and document counter together', async () => {
  const invoiceId = await createInvoice({ issue: true }), operationId = randomUUID(), paymentId = randomUUID();
  await assert.rejects(database().withGarage(garageA, async client => {
    await client.query("INSERT INTO public.document_counters (garage_id, kind, next_value) VALUES ($1, 'invoice', 1)", [garageA]);
    await client.query('INSERT INTO public.payments (id, garage_id, invoice_id, amount_cents, idempotency_key) VALUES ($1, $2, $3, $4, $5)', [paymentId, garageA, invoiceId, 100, operationId]);
    await client.query('INSERT INTO public.operation_receipts (garage_id, operation_id, request_hash, response) VALUES ($1, $2, $3, $4)', [garageA, operationId, 'b'.repeat(64), JSON.stringify({ id: paymentId })]);
    throw new Error('Deliberate operation failure');
  }), /Deliberate operation failure/);
  assert.equal((await scoped(garageA, 'SELECT operation_id FROM public.operation_receipts WHERE operation_id = $1', [operationId])).rowCount, 0);
  assert.equal((await scoped(garageA, 'SELECT id FROM public.payments WHERE id = $1', [paymentId])).rowCount, 0);
  assert.equal((await scoped(garageA, "SELECT kind FROM public.document_counters WHERE kind = 'invoice'")).rowCount, 0);
});

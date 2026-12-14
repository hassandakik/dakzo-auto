import type { Database, DatabaseClient } from '@dakzo/database';
import type { WorkshopEntity, WorkshopLineInput, WorkshopMutationResult, WorkshopRole } from '@dakzo/core';
import { ApiError, invalidInput, notFound } from './errors.ts';
import { hasPermission } from './permissions.ts';
import type { Permission } from './permissions.ts';
import type { JsonObject } from './validation.ts';
import { textField, uuidField } from './validation.ts';
import { number, string } from './workshop-data.ts';
import type { DbRow } from './workshop-data.ts';
import { loadHistory, loadWorkshop } from './workshop-queries.ts';
import type { HistoryQuery } from './workshop-queries.ts';
import { documentLines, enumField, failure, integer, maximumCents, nullableId, nullableText, operation, optionalEmail, optionalText, requestHash, requireChange, timestamp } from './workshop-validation.ts';

type MutableTable = 'customers' | 'vehicles' | 'jobs' | 'appointments' | 'parts' | 'estimates' | 'invoices';
type SimpleEntity = 'customers' | 'vehicles' | 'parts';
type Mutation = Omit<WorkshopMutationResult, 'replayed'>;
type Context = { client: DatabaseClient; actorId: string; garageId: string; role: WorkshopRole; operationId: string; version?: number };
const simpleFields = {
  customers: ['displayName', 'email', 'phone', 'notes'],
  vehicles: ['customerId', 'make', 'model', 'modelYear', 'vin', 'registrationNumber', 'notes'],
  parts: ['sku', 'name', 'unitPriceCents', 'minimumQuantity'],
} as const;
const simplePermission: Record<SimpleEntity, Permission> = { customers: 'customers:write', vehicles: 'vehicles:write', parts: 'inventory:write' };
const jobFields = ['vehicleId', 'assignedUserId', 'complaint', 'notes'] as const;
const appointmentFields = ['vehicleId', 'jobId', 'startsAt', 'endsAt', 'service'] as const;

export class WorkshopService {
  private database: Database;
  private now: () => Date;
  constructor(database: Database, options: { now?: () => Date } = {}) { this.database = database; this.now = options.now ?? (() => new Date()); }

  snapshot(actorId: string, garageId: string) {
    return this.database.withGarage(garageId, async client => {
      const role = await this.authorize(client, actorId, garageId, 'garage:read', false);
      return loadWorkshop(client, garageId, role, this.now());
    });
  }

  history(actorId: string, garageId: string, query: HistoryQuery) {
    return this.database.withGarage(garageId, async client => {
      const role = await this.authorize(client, actorId, garageId, 'garage:read', false);
      return loadHistory(client, garageId, role, query);
    });
  }

  private async authorize(client: DatabaseClient, actorId: string, garageId: string, permission: Permission, write: boolean): Promise<WorkshopRole> {
    // Membership changes and business mutations use this same lock order.
    const locked = await client.query(`SELECT id FROM garages WHERE id = $1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [garageId]);
    if (!locked.rowCount) throw notFound();
    const membership = await client.query<{ role: WorkshopRole }>('SELECT role FROM garage_memberships WHERE garage_id = $1 AND user_id = $2', [garageId, actorId]);
    const role = membership.rows[0]?.role;
    if (!role) throw notFound();
    if (!hasPermission(role, permission)) throw new ApiError(403, 'permission_denied', 'Your garage role does not allow this action.');
    return role;
  }

  private async mutate(actorId: string, garageId: string, route: string, body: JsonObject, permission: Permission, fields: readonly string[], versioned: boolean, work: (context: Context) => Promise<Mutation>): Promise<WorkshopMutationResult> {
    const request = operation(body, fields, versioned);
    const hash = requestHash(actorId, route, body);
    try {
      return await this.database.withGarage(garageId, async client => {
        const role = await this.authorize(client, actorId, garageId, permission, true);
        const found = await client.query<{ request_hash: string; response: Mutation }>('SELECT request_hash, response FROM operation_receipts WHERE garage_id = $1 AND operation_id = $2', [garageId, request.id]);
        const previous = found.rows[0];
        if (previous) {
          if (previous.request_hash !== hash) throw failure('idempotency_conflict', 'This operation identifier has already been used for a different request.');
          return { ...previous.response, replayed: true };
        }
        const result = await work({ client, actorId, garageId, role, operationId: request.id, version: request.version });
        await client.query('INSERT INTO operation_receipts (garage_id, operation_id, request_hash, response) VALUES ($1, $2, $3, $4::jsonb)', [garageId, request.id, hash, JSON.stringify(result)]);
        return { ...result, replayed: false };
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === '23505') throw failure('duplicate_record', 'A record with these identifying details already exists.');
      if (code === '23503') throw failure('record_in_use', 'The linked record is unavailable or is still in use.');
      if (code === '23514') throw failure('invalid_state', 'This change is inconsistent with the current record state.');
      throw error;
    }
  }

  private async get(client: DatabaseClient, garageId: string, table: MutableTable | 'payments' | 'stock_movements', id: string): Promise<DbRow> {
    const result = await client.query<DbRow>(`SELECT * FROM ${table} WHERE garage_id = $1 AND id = $2`, [garageId, id]);
    if (!result.rows[0]) throw notFound();
    return result.rows[0];
  }

  private checkVersion(row: DbRow, version: number | undefined): void {
    if (number(row, 'version') !== version) throw failure('version_conflict', 'This record changed. Refresh it before saving your changes.');
  }

  private active(row: DbRow): void {
    if (row.deleted_at) throw failure('record_archived', 'Restore the archived record before using it.');
  }

  private async activeVehicle(client: DatabaseClient, garageId: string, id: string): Promise<DbRow> {
    const vehicle = await this.get(client, garageId, 'vehicles', id);
    this.active(vehicle);
    this.active(await this.get(client, garageId, 'customers', string(vehicle, 'customer_id')));
    return vehicle;
  }

  private async activeJob(client: DatabaseClient, garageId: string, id: string): Promise<DbRow> {
    const job = await this.get(client, garageId, 'jobs', id);
    this.active(job);
    if (job.status === 'closed') throw failure('job_closed', 'Reopen this job before changing its records.');
    if (job.status === 'cancelled') throw failure('job_cancelled', 'Reopen this cancelled job before changing its records.');
    return job;
  }

  private async validateAssignee(client: DatabaseClient, garageId: string, userId: string | null): Promise<void> {
    if (!userId) return;
    const found = await client.query("SELECT 1 FROM garage_memberships WHERE garage_id = $1 AND user_id = $2 AND role IN ('owner', 'manager', 'technician')", [garageId, userId]);
    if (!found.rowCount) throw invalidInput('Choose an active owner, manager or technician in this garage.');
  }

  private async insert(client: DatabaseClient, garageId: string, table: MutableTable, fields: Record<string, unknown>): Promise<DbRow> {
    const names = Object.keys(fields);
    const result = await client.query<DbRow>(`INSERT INTO ${table} (garage_id, ${names.join(', ')}) VALUES ($1, ${names.map((_, index) => `$${index + 2}`).join(', ')}) RETURNING *`, [garageId, ...Object.values(fields)]);
    return result.rows[0]!;
  }

  private async update(client: DatabaseClient, garageId: string, table: MutableTable, id: string, fields: Record<string, unknown>): Promise<DbRow> {
    const names = Object.keys(fields);
    const result = await client.query<DbRow>(`UPDATE ${table} SET ${names.map((name, index) => `${name} = $${index + 3}`).join(', ')} WHERE garage_id = $1 AND id = $2 RETURNING *`, [garageId, id, ...Object.values(fields)]);
    if (!result.rows[0]) throw notFound();
    return result.rows[0];
  }

  private result(entity: WorkshopEntity, row: DbRow): Mutation { return { id: string(row, 'id'), entity, ...(row.version === undefined ? {} : { version: number(row, 'version') }) }; }

  private async audit(context: Context, action: string, entity: WorkshopEntity, id: string, details: Record<string, unknown>): Promise<void> {
    await context.client.query('INSERT INTO audit_events (garage_id, actor_user_id, action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [context.garageId, context.actorId, action, entity, id, JSON.stringify(details)]);
  }

  private async reference(client: DatabaseClient, garageId: string, kind: 'job' | 'estimate' | 'invoice'): Promise<string> {
    const result = await client.query<DbRow>(`
      INSERT INTO document_counters (garage_id, kind, next_value) VALUES ($1, $2, 1)
      ON CONFLICT (garage_id, kind) DO UPDATE SET next_value = document_counters.next_value + 1 RETURNING next_value
    `, [garageId, kind]);
    return `${{ job: 'JOB', estimate: 'EST', invoice: 'INV' }[kind]}-${String(number(result.rows[0]!, 'next_value')).padStart(6, '0')}`;
  }

  private simpleValues(entity: SimpleEntity, body: JsonObject, previous: DbRow = {}): Record<string, unknown> {
    const value = (key: string, column: string, fallback?: unknown) => Object.hasOwn(body, key) ? body[key] : previous[column] ?? fallback;
    if (entity === 'customers') return {
      display_name: textField(value('displayName', 'display_name'), 'Customer name', 160),
      email: optionalEmail(value('email', 'email')), phone: nullableText(value('phone', 'phone'), 'Phone', 80), notes: optionalText(value('notes', 'notes'), 'Notes'),
    };
    if (entity === 'vehicles') {
      const vin = nullableText(value('vin', 'vin'), 'VIN', 17)?.toUpperCase() ?? null;
      if (vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw invalidInput('VIN must contain 17 valid letters and digits.');
      return {
        customer_id: uuidField(value('customerId', 'customer_id')), make: textField(value('make', 'make'), 'Make', 80), model: textField(value('model', 'model'), 'Model', 120),
        model_year: integer(value('modelYear', 'model_year'), 'Model year', 1886, 2100), vin,
        registration_number: nullableText(value('registrationNumber', 'registration_number'), 'Registration number', 80), notes: optionalText(value('notes', 'notes'), 'Notes'),
      };
    }
    return { sku: textField(value('sku', 'sku'), 'Part SKU', 100), name: textField(value('name', 'name'), 'Part name', 160), unit_price_cents: integer(Object.hasOwn(body, 'unitPriceCents') ? body.unitPriceCents : previous.unit_price_cents === undefined ? undefined : number(previous, 'unit_price_cents'), 'Unit price'), minimum_quantity: integer(Object.hasOwn(body, 'minimumQuantity') ? body.minimumQuantity : previous.minimum_quantity === undefined ? 0 : number(previous, 'minimum_quantity'), 'Minimum quantity') };
  }

  createSimple(actorId: string, garageId: string, entity: SimpleEntity, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/${entity}`, body, simplePermission[entity], simpleFields[entity], false, async context => {
      const values = this.simpleValues(entity, body);
      if (entity === 'vehicles') this.active(await this.get(context.client, garageId, 'customers', values.customer_id as string));
      const row = await this.insert(context.client, garageId, entity, values);
      await this.audit(context, `${entity}.created`, entity, string(row, 'id'), { after: values });
      return this.result(entity, row);
    });
  }

  updateSimple(actorId: string, garageId: string, entity: SimpleEntity, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `PATCH/${entity}/${id}`, body, simplePermission[entity], simpleFields[entity], true, async context => {
      requireChange(body);
      const previous = await this.get(context.client, garageId, entity, id);
      this.checkVersion(previous, context.version); this.active(previous);
      const values = this.simpleValues(entity, body, previous);
      if (entity === 'vehicles') this.active(await this.get(context.client, garageId, 'customers', values.customer_id as string));
      const row = await this.update(context.client, garageId, entity, id, values);
      await this.audit(context, `${entity}.updated`, entity, id, { before: Object.fromEntries(Object.keys(values).map(key => [key, previous[key]])), after: values });
      return this.result(entity, row);
    });
  }

  archiveSimple(actorId: string, garageId: string, entity: SimpleEntity, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/${entity}/${id}/archive`, body, simplePermission[entity], ['archived'], true, async context => {
      if (typeof body.archived !== 'boolean') throw invalidInput('Specify whether to archive or restore this record.');
      const previous = await this.get(context.client, garageId, entity, id);
      this.checkVersion(previous, context.version);
      if (Boolean(previous.deleted_at) === body.archived) throw failure('invalid_state', 'This record already has that archive state.');
      if (body.archived) {
        if (entity === 'customers') {
          const linked = await context.client.query('SELECT 1 FROM vehicles WHERE garage_id = $1 AND customer_id = $2 AND deleted_at IS NULL LIMIT 1', [garageId, id]);
          if (linked.rowCount) throw failure('record_in_use', 'Archive this customer’s active vehicles first.');
        } else if (entity === 'vehicles') {
          const linked = await context.client.query(`SELECT 1 FROM jobs WHERE garage_id = $1 AND vehicle_id = $2 AND status NOT IN ('closed', 'cancelled')
            UNION ALL SELECT 1 FROM appointments WHERE garage_id = $1 AND vehicle_id = $2 AND status = 'booked' LIMIT 1`, [garageId, id]);
          if (linked.rowCount) throw failure('record_in_use', 'Finish or cancel this vehicle’s active jobs and appointments first.');
        } else {
          if (await this.stockQuantity(context.client, garageId, id) !== 0) throw failure('record_in_use', 'A part with stock remaining cannot be archived.');
          const linked = await context.client.query(`SELECT 1 FROM invoice_lines l JOIN invoices i ON i.garage_id = l.garage_id AND i.id = l.invoice_id WHERE l.garage_id = $1 AND l.part_id = $2 AND i.status = 'draft'
            UNION ALL SELECT 1 FROM estimate_lines l JOIN estimates e ON e.garage_id = l.garage_id AND e.id = l.estimate_id WHERE l.garage_id = $1 AND l.part_id = $2 AND e.status IN ('draft', 'sent', 'accepted') LIMIT 1`, [garageId, id]);
          if (linked.rowCount) throw failure('record_in_use', 'This part is still used by an active financial document.');
        }
      } else if (entity === 'vehicles') this.active(await this.get(context.client, garageId, 'customers', string(previous, 'customer_id')));
      const row = await this.update(context.client, garageId, entity, id, { deleted_at: body.archived ? this.now() : null });
      await this.audit(context, `${entity}.${body.archived ? 'archived' : 'restored'}`, entity, id, {});
      return this.result(entity, row);
    });
  }

  createJob(actorId: string, garageId: string, body: JsonObject) {
    return this.mutate(actorId, garageId, 'POST/jobs', body, 'jobs:write', jobFields, false, async context => {
      const row = await this.insertJob(context, uuidField(body.vehicleId), nullableId(body.assignedUserId), optionalText(body.complaint, 'Complaint'), optionalText(body.notes, 'Notes'));
      return this.result('jobs', row);
    });
  }

  private async insertJob(context: Context, vehicleId: string, assignedUserId: string | null, complaint: string, notes: string): Promise<DbRow> {
    await this.activeVehicle(context.client, context.garageId, vehicleId);
    await this.validateAssignee(context.client, context.garageId, assignedUserId);
    const reference = await this.reference(context.client, context.garageId, 'job');
    const row = await this.insert(context.client, context.garageId, 'jobs', { vehicle_id: vehicleId, assigned_user_id: assignedUserId, complaint, notes, reference });
    await this.audit(context, 'jobs.created', 'jobs', string(row, 'id'), { vehicleId, assignedUserId, complaint, notes, reference });
    return row;
  }

  updateJob(actorId: string, garageId: string, id: string, body: JsonObject) {
    const permission: Permission = body.status === 'closed' || body.status === 'cancelled' || body.reason !== undefined ? 'invoices:write' : body.vehicleId !== undefined ? 'vehicles:write' : 'jobs:write';
    return this.mutate(actorId, garageId, `PATCH/jobs/${id}`, body, permission, [...jobFields, 'status', 'reason'], true, async context => {
      requireChange(body);
      const previous = await this.get(context.client, garageId, 'jobs', id);
      this.checkVersion(previous, context.version); this.active(previous);
      const nextStatus = body.status === undefined ? string(previous, 'status') : enumField(body.status, 'job status', ['inspection', 'working', 'ready', 'closed', 'cancelled']);
      const previousStatus = string(previous, 'status');
      const finalStatus = ['closed', 'cancelled'].includes(previousStatus) || ['closed', 'cancelled'].includes(nextStatus);
      if (finalStatus && !hasPermission(context.role, 'invoices:write')) throw new ApiError(403, 'permission_denied', 'Only an owner or manager can close, cancel or reopen a job.');
      const reason = optionalText(body.reason, 'Reason', 500);
      if (previousStatus === 'closed' && (nextStatus !== 'ready' || !reason)) throw failure('job_closed', 'Reopen the closed job to ready with a reason before changing it.');
      if (previousStatus === 'cancelled' && (nextStatus !== 'inspection' || !reason)) throw failure('job_cancelled', 'Reopen the cancelled job to inspection with a reason before changing it.');
      if (nextStatus === 'closed') {
        if (previousStatus !== 'ready') throw failure('invalid_state', 'A job must be ready before it is closed.');
        const documents = await context.client.query<DbRow>(`
          SELECT i.status, i.total_cents, COALESCE((SELECT SUM(p.amount_cents::numeric) FROM payments p WHERE p.garage_id = i.garage_id AND p.invoice_id = i.id
          AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.garage_id = p.garage_id AND r.payment_id = p.id)),0) AS paid_cents
          FROM invoices i WHERE i.garage_id = $1 AND i.job_id = $2 AND i.status <> 'void'
        `, [garageId, id]);
        if (!documents.rows.length || documents.rows.some(document => document.status !== 'issued' || number(document, 'total_cents') !== number(document, 'paid_cents'))) throw failure('job_unpaid', 'Issue and settle all of this job’s invoices before closing it.');
      }
      if (nextStatus === 'cancelled') {
        if (!reason) throw invalidInput('Cancelling a job requires a reason.');
        const documents = await context.client.query("SELECT 1 FROM invoices WHERE garage_id = $1 AND job_id = $2 AND status <> 'void' UNION ALL SELECT 1 FROM estimates WHERE garage_id = $1 AND job_id = $2 AND status <> 'void' LIMIT 1", [garageId, id]);
        if (documents.rowCount) throw failure('job_has_invoices', 'Void this job’s financial documents before cancelling it.');
        const stock = await context.client.query('SELECT part_id FROM stock_movements WHERE garage_id = $1 AND job_id = $2 GROUP BY part_id HAVING SUM(delta::numeric) <> 0 LIMIT 1', [garageId, id]);
        if (stock.rowCount) throw failure('job_has_stock', 'Return the parts issued to this job before cancelling it.');
      }
      const vehicleId = body.vehicleId === undefined ? string(previous, 'vehicle_id') : uuidField(body.vehicleId);
      await this.activeVehicle(context.client, garageId, vehicleId);
      if (vehicleId !== previous.vehicle_id) {
        if (!hasPermission(context.role, 'vehicles:write')) throw new ApiError(403, 'permission_denied', 'Your role cannot change the vehicle linked to a job.');
        const linked = await context.client.query(`SELECT 1 FROM appointments WHERE garage_id = $1 AND job_id = $2
          UNION ALL SELECT 1 FROM estimates WHERE garage_id = $1 AND job_id = $2
          UNION ALL SELECT 1 FROM invoices WHERE garage_id = $1 AND job_id = $2
          UNION ALL SELECT 1 FROM stock_movements WHERE garage_id = $1 AND job_id = $2 LIMIT 1`, [garageId, id]);
        if (linked.rowCount) throw failure('record_in_use', 'A job with linked activity must retain its vehicle.');
      }
      const assigned = body.assignedUserId === undefined ? previous.assigned_user_id as string | null : nullableId(body.assignedUserId);
      if (body.assignedUserId !== undefined) await this.validateAssignee(context.client, garageId, assigned);
      const changes = { vehicle_id: vehicleId, assigned_user_id: assigned, complaint: body.complaint === undefined ? previous.complaint : optionalText(body.complaint, 'Complaint'), notes: body.notes === undefined ? previous.notes : optionalText(body.notes, 'Notes'), status: nextStatus };
      const row = await this.update(context.client, garageId, 'jobs', id, changes);
      await this.audit(context, 'jobs.updated', 'jobs', id, { before: Object.fromEntries(Object.keys(changes).map(key => [key, previous[key]])), after: changes, ...(reason ? { reason } : {}) });
      return this.result('jobs', row);
    });
  }

  private async appointmentValues(context: Context, body: JsonObject, previous: DbRow = {}): Promise<Record<string, unknown>> {
    const value = (key: string, column: string) => Object.hasOwn(body, key) ? body[key] : previous[column];
    const vehicleId = uuidField(value('vehicleId', 'vehicle_id'));
    const jobId = nullableId(value('jobId', 'job_id'));
    await this.activeVehicle(context.client, context.garageId, vehicleId);
    if (jobId) {
      const job = await this.activeJob(context.client, context.garageId, jobId);
      if (job.vehicle_id !== vehicleId) throw invalidInput('The appointment and linked job must have the same vehicle.');
    }
    const startsAt = timestamp(value('startsAt', 'starts_at') instanceof Date ? (value('startsAt', 'starts_at') as Date).toISOString() : value('startsAt', 'starts_at'), 'Start time');
    const endsAt = timestamp(value('endsAt', 'ends_at') instanceof Date ? (value('endsAt', 'ends_at') as Date).toISOString() : value('endsAt', 'ends_at'), 'End time');
    if (endsAt <= startsAt) throw invalidInput('The appointment end time must be after its start time.');
    return { vehicle_id: vehicleId, job_id: jobId, starts_at: startsAt, ends_at: endsAt, service: optionalText(value('service', 'service'), 'Service', 1000) };
  }

  createAppointment(actorId: string, garageId: string, body: JsonObject) {
    return this.mutate(actorId, garageId, 'POST/appointments', body, 'appointments:write', appointmentFields, false, async context => {
      const values = await this.appointmentValues(context, body);
      const row = await this.insert(context.client, garageId, 'appointments', values);
      await this.audit(context, 'appointments.created', 'appointments', string(row, 'id'), { after: values });
      return this.result('appointments', row);
    });
  }

  updateAppointment(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `PATCH/appointments/${id}`, body, 'appointments:write', [...appointmentFields, 'status'], true, async context => {
      requireChange(body);
      const previous = await this.get(context.client, garageId, 'appointments', id);
      this.checkVersion(previous, context.version); this.active(previous);
      if (previous.status !== 'booked') throw failure('invalid_state', 'Only booked appointments can be rescheduled or cancelled.');
      const status = body.status === undefined ? 'booked' : enumField(body.status, 'appointment status', ['booked', 'cancelled']);
      if (status === 'cancelled' && appointmentFields.some(field => Object.hasOwn(body, field))) throw invalidInput('Cancel an appointment as a separate action without changing its booking details.');
      // A linked job or vehicle may already be closed/archived. Cancellation
      // must still clean up the unchanged booking without reactivating a link.
      const changes = status === 'cancelled' ? { status } : { ...await this.appointmentValues(context, body, previous), status };
      const row = await this.update(context.client, garageId, 'appointments', id, changes);
      await this.audit(context, 'appointments.updated', 'appointments', id, { before: Object.fromEntries(Object.keys(changes).map(key => [key, previous[key]])), after: changes });
      return this.result('appointments', row);
    });
  }

  checkInAppointment(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/appointments/${id}/check-in`, body, 'appointments:write', [], true, async context => {
      const previous = await this.get(context.client, garageId, 'appointments', id);
      this.checkVersion(previous, context.version); this.active(previous);
      if (previous.status !== 'booked') throw failure('invalid_state', 'Only a booked appointment can be checked in.');
      await this.activeVehicle(context.client, garageId, string(previous, 'vehicle_id'));
      const job = previous.job_id ? await this.activeJob(context.client, garageId, string(previous, 'job_id')) : await this.insertJob(context, string(previous, 'vehicle_id'), null, string(previous, 'service'), '');
      if (job.vehicle_id !== previous.vehicle_id) throw invalidInput('The appointment and job must have the same vehicle.');
      const row = await this.update(context.client, garageId, 'appointments', id, { status: 'checked_in', job_id: job.id });
      await this.audit(context, 'appointments.checked_in', 'appointments', id, { jobId: job.id });
      return this.result('appointments', row);
    });
  }

  private async stockQuantity(client: DatabaseClient, garageId: string, partId: string): Promise<number> {
    const result = await client.query<DbRow>('SELECT COALESCE(SUM(delta::numeric), 0) AS quantity FROM stock_movements WHERE garage_id = $1 AND part_id = $2', [garageId, partId]);
    return number(result.rows[0]!, 'quantity');
  }

  createStockMovement(actorId: string, garageId: string, body: JsonObject) {
    return this.mutate(actorId, garageId, 'POST/stock-movements', body, 'inventory:write', ['partId', 'jobId', 'delta', 'reason'], false, async context => {
      const partId = uuidField(body.partId);
      const part = await this.get(context.client, garageId, 'parts', partId); this.active(part);
      const delta = integer(body.delta, 'Stock quantity', -maximumCents);
      if (!delta) throw invalidInput('A stock movement cannot have zero quantity.');
      const jobId = nullableId(body.jobId);
      if (delta < 0 && !jobId) throw invalidInput('An issue of stock must be linked to a job.');
      if (delta > 0 && jobId) throw invalidInput('Use the reversal action to return stock from a job.');
      if (jobId) await this.activeJob(context.client, garageId, jobId);
      const reason = textField(body.reason, 'Movement reason', 160);
      const available = await this.stockQuantity(context.client, garageId, partId);
      if (!Number.isSafeInteger(available + delta)) throw invalidInput('The stock balance would exceed the supported range.');
      if (available + delta < 0) throw failure('insufficient_stock', 'There is not enough stock for this issue.');
      const result = await context.client.query<DbRow>(`INSERT INTO stock_movements (garage_id, part_id, job_id, delta, reason, idempotency_key, recorded_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`, [garageId, partId, jobId, delta, reason, context.operationId, actorId]);
      const row = result.rows[0]!;
      await this.audit(context, 'stock.recorded', 'stock-movements', string(row, 'id'), { partId, jobId, delta, reason, beforeQuantity: available, afterQuantity: available + delta });
      return this.result('stock-movements', row);
    });
  }

  reverseStockMovement(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/stock-movements/${id}/reverse`, body, 'inventory:write', ['reason'], false, async context => {
      const previous = await this.get(context.client, garageId, 'stock_movements', id);
      if (previous.reverses_id) throw failure('invalid_state', 'A reversal cannot itself be reversed. Record a new movement instead.');
      const reversed = await context.client.query('SELECT 1 FROM stock_movements WHERE garage_id = $1 AND reverses_id = $2', [garageId, id]);
      if (reversed.rowCount) throw failure('movement_reversed', 'This stock movement has already been reversed.');
      const partId = string(previous, 'part_id');
      const part = await this.get(context.client, garageId, 'parts', partId); this.active(part);
      const jobId = previous.job_id as string | null;
      if (jobId) await this.activeJob(context.client, garageId, jobId);
      const reason = textField(body.reason, 'Reversal reason', 160);
      const delta = -number(previous, 'delta');
      const available = await this.stockQuantity(context.client, garageId, partId);
      if (!Number.isSafeInteger(available + delta)) throw invalidInput('The stock balance would exceed the supported range.');
      if (available + delta < 0) throw failure('insufficient_stock', 'The original receipt cannot be reversed because some of its stock has been used.');
      const result = await context.client.query<DbRow>(`INSERT INTO stock_movements (garage_id, part_id, job_id, delta, reason, idempotency_key, recorded_by, reverses_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [garageId, partId, jobId, delta, reason, context.operationId, actorId, id]);
      const row = result.rows[0]!;
      await this.audit(context, 'stock.reversed', 'stock-movements', string(row, 'id'), { reversesId: id, partId, jobId, delta, reason, beforeQuantity: available, afterQuantity: available + delta });
      return this.result('stock-movements', row);
    });
  }

  private async validateLineParts(client: DatabaseClient, garageId: string, lines: Required<WorkshopLineInput>[]): Promise<void> {
    for (const partId of new Set(lines.map(line => line.partId).filter((value): value is string => value !== null))) this.active(await this.get(client, garageId, 'parts', partId));
  }

  private async replaceLines(client: DatabaseClient, garageId: string, kind: 'estimate' | 'invoice', id: string, lines: Required<WorkshopLineInput>[]): Promise<void> {
    const table = kind === 'estimate' ? 'estimate_lines' : 'invoice_lines';
    const parent = kind === 'estimate' ? 'estimate_id' : 'invoice_id';
    await client.query(`DELETE FROM ${table} WHERE garage_id = $1 AND ${parent} = $2`, [garageId, id]);
    for (const [position, line] of lines.entries()) {
      await client.query(`INSERT INTO ${table} (garage_id, ${parent}, part_id, description, quantity, unit_price_cents, position) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [garageId, id, line.partId, line.description, line.quantity, line.unitPriceCents, position]);
    }
  }

  private async documentInput(context: Context, jobId: string, input: unknown) {
    await this.activeJob(context.client, context.garageId, jobId);
    const parsed = documentLines(input);
    await this.validateLineParts(context.client, context.garageId, parsed.lines);
    return parsed;
  }

  createDocument(actorId: string, garageId: string, kind: 'estimate' | 'invoice', body: JsonObject) {
    const entity = kind === 'estimate' ? 'estimates' : 'invoices';
    return this.mutate(actorId, garageId, `POST/${entity}`, body, 'invoices:write', ['jobId', 'lines'], false, async context => {
      const jobId = uuidField(body.jobId);
      const { lines, totalCents } = await this.documentInput(context, jobId, body.lines);
      const reference = await this.reference(context.client, garageId, kind);
      const row = await this.insert(context.client, garageId, entity, { job_id: jobId, reference, total_cents: totalCents });
      await this.replaceLines(context.client, garageId, kind, string(row, 'id'), lines);
      await this.audit(context, `${entity}.created`, entity, string(row, 'id'), { jobId, reference, totalCents, lines });
      return this.result(entity, row);
    });
  }

  updateDocument(actorId: string, garageId: string, kind: 'estimate' | 'invoice', id: string, body: JsonObject) {
    const entity = kind === 'estimate' ? 'estimates' : 'invoices';
    return this.mutate(actorId, garageId, `PATCH/${entity}/${id}`, body, 'invoices:write', ['lines'], true, async context => {
      const previous = await this.get(context.client, garageId, entity, id);
      this.checkVersion(previous, context.version);
      if (previous.status !== 'draft') throw failure('document_immutable', 'Only draft document lines can be edited.');
      const { lines, totalCents } = await this.documentInput(context, string(previous, 'job_id'), body.lines);
      const previousLines = (await context.client.query<DbRow>(`SELECT part_id, description, quantity, unit_price_cents, position FROM ${kind === 'estimate' ? 'estimate_lines' : 'invoice_lines'} WHERE garage_id = $1 AND ${kind === 'estimate' ? 'estimate_id' : 'invoice_id'} = $2 ORDER BY position, id`, [garageId, id])).rows;
      await this.replaceLines(context.client, garageId, kind, id, lines);
      const row = await this.update(context.client, garageId, entity, id, { total_cents: totalCents });
      await this.audit(context, `${entity}.updated`, entity, id, { beforeTotalCents: number(previous, 'total_cents'), totalCents, previousLines, lines });
      return this.result(entity, row);
    });
  }

  estimateStatus(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/estimates/${id}/status`, body, 'invoices:write', ['status', 'reason'], true, async context => {
      const previous = await this.get(context.client, garageId, 'estimates', id);
      this.checkVersion(previous, context.version);
      await this.activeJob(context.client, garageId, string(previous, 'job_id'));
      const status = enumField(body.status, 'estimate status', ['sent', 'accepted', 'declined', 'void']);
      const previousStatus = string(previous, 'status');
      const allowed: Record<string, readonly string[]> = { draft: ['sent', 'void'], sent: ['accepted', 'declined', 'void'], accepted: ['void'], declined: ['void'], void: [] };
      if (!allowed[previousStatus]?.includes(status)) throw failure('invalid_state', 'This estimate status change is not allowed.');
      const reason = status === 'void' ? textField(body.reason, 'Void reason', 500) : optionalText(body.reason, 'Reason', 500);
      if (status === 'void') {
        const converted = await context.client.query("SELECT 1 FROM invoices WHERE garage_id = $1 AND estimate_id = $2 AND status <> 'void'", [garageId, id]);
        if (converted.rowCount) throw failure('estimate_converted', 'Void the converted invoice before voiding this estimate.');
      }
      const row = await this.update(context.client, garageId, 'estimates', id, { status, void_reason: status === 'void' ? reason : '' });
      await this.audit(context, 'estimates.status_changed', 'estimates', id, { beforeStatus: previousStatus, status, ...(reason ? { reason } : {}) });
      return this.result('estimates', row);
    });
  }

  convertEstimate(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/estimates/${id}/convert`, body, 'invoices:write', [], true, async context => {
      const previous = await this.get(context.client, garageId, 'estimates', id);
      this.checkVersion(previous, context.version);
      if (previous.status !== 'accepted') throw failure('invalid_state', 'Accept the estimate before converting it to an invoice.');
      await this.activeJob(context.client, garageId, string(previous, 'job_id'));
      const exists = await context.client.query('SELECT 1 FROM invoices WHERE garage_id = $1 AND estimate_id = $2', [garageId, id]);
      if (exists.rowCount) throw failure('estimate_converted', 'This estimate already has a converted invoice.');
      const lines = (await context.client.query<DbRow>('SELECT * FROM estimate_lines WHERE garage_id = $1 AND estimate_id = $2 ORDER BY position, id', [garageId, id])).rows.map(row => ({ partId: row.part_id as string | null, description: string(row, 'description'), quantity: number(row, 'quantity'), unitPriceCents: number(row, 'unit_price_cents') }));
      const parsed = documentLines(lines);
      const row = await this.insert(context.client, garageId, 'invoices', { job_id: previous.job_id, estimate_id: id, reference: await this.reference(context.client, garageId, 'invoice'), total_cents: parsed.totalCents });
      await this.replaceLines(context.client, garageId, 'invoice', string(row, 'id'), lines);
      await this.audit(context, 'estimates.converted', 'estimates', id, { invoiceId: row.id });
      await this.audit(context, 'invoices.created_from_estimate', 'invoices', string(row, 'id'), { estimateId: id, jobId: previous.job_id, totalCents: parsed.totalCents, lines });
      return this.result('invoices', row);
    });
  }

  issueInvoice(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/invoices/${id}/issue`, body, 'invoices:write', [], true, async context => {
      const previous = await this.get(context.client, garageId, 'invoices', id);
      this.checkVersion(previous, context.version);
      if (previous.status !== 'draft') throw failure('document_immutable', 'Only a draft invoice can be issued.');
      const job = await this.activeJob(context.client, garageId, string(previous, 'job_id'));
      const vehicle = await this.activeVehicle(context.client, garageId, string(job, 'vehicle_id'));
      const customer = await this.get(context.client, garageId, 'customers', string(vehicle, 'customer_id'));
      const customerSnapshot = { id: customer.id, displayName: customer.display_name, email: customer.email, phone: customer.phone };
      const vehicleSnapshot = { id: vehicle.id, make: vehicle.make, model: vehicle.model, modelYear: vehicle.model_year, vin: vehicle.vin, registrationNumber: vehicle.registration_number };
      const row = await this.update(context.client, garageId, 'invoices', id, { status: 'issued', issued_at: this.now(), customer_snapshot: JSON.stringify(customerSnapshot), vehicle_snapshot: JSON.stringify(vehicleSnapshot) });
      await this.audit(context, 'invoices.issued', 'invoices', id, { totalCents: number(row, 'total_cents'), customerSnapshot, vehicleSnapshot });
      return this.result('invoices', row);
    });
  }

  private async paid(client: DatabaseClient, garageId: string, invoiceId: string): Promise<number> {
    // Sum active receipts directly. Gross reversed history may exceed JS's integer range.
    const result = await client.query<DbRow>(`SELECT COALESCE(SUM(p.amount_cents::numeric), 0) AS paid_cents FROM payments p WHERE p.garage_id = $1 AND p.invoice_id = $2
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.garage_id = p.garage_id AND r.payment_id = p.id)`, [garageId, invoiceId]);
    return number(result.rows[0]!, 'paid_cents');
  }

  voidInvoice(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/invoices/${id}/void`, body, 'invoices:write', ['reason'], true, async context => {
      const previous = await this.get(context.client, garageId, 'invoices', id);
      this.checkVersion(previous, context.version);
      if (previous.status === 'void') throw failure('invalid_state', 'This invoice has already been voided.');
      await this.activeJob(context.client, garageId, string(previous, 'job_id'));
      if (await this.paid(context.client, garageId, id) !== 0) throw failure('invoice_has_payments', 'Reverse all active payments before voiding this invoice.');
      const reason = textField(body.reason, 'Void reason', 500);
      const row = await this.update(context.client, garageId, 'invoices', id, { status: 'void', void_reason: reason, voided_at: this.now() });
      await this.audit(context, 'invoices.voided', 'invoices', id, { previousStatus: previous.status, reason, retainedTotalCents: number(previous, 'total_cents') });
      return this.result('invoices', row);
    });
  }

  createPayment(actorId: string, garageId: string, invoiceId: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/invoices/${invoiceId}/payments`, body, 'invoices:write', ['amountCents', 'method', 'reference'], false, async context => {
      const invoice = await this.get(context.client, garageId, 'invoices', invoiceId);
      if (invoice.status !== 'issued') throw failure('invalid_state', 'Payments can be recorded only for an issued invoice.');
      await this.activeJob(context.client, garageId, string(invoice, 'job_id'));
      const amountCents = integer(body.amountCents, 'Payment amount', 1);
      const method = body.method === undefined ? 'cash' : enumField(body.method, 'payment method', ['cash', 'card', 'bank', 'other']);
      const reference = optionalText(body.reference, 'Payment reference', 160);
      const balance = number(invoice, 'total_cents') - await this.paid(context.client, garageId, invoiceId);
      if (amountCents > balance) throw failure('overpayment', 'The payment exceeds the outstanding invoice balance.');
      const result = await context.client.query<DbRow>(`INSERT INTO payments (garage_id, invoice_id, amount_cents, idempotency_key, recorded_by, method, reference)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`, [garageId, invoiceId, amountCents, context.operationId, actorId, method, reference]);
      const row = result.rows[0]!;
      await this.audit(context, 'payments.recorded', 'payments', string(row, 'id'), { invoiceId, amountCents, method, reference, balanceCents: balance - amountCents });
      return this.result('payments', row);
    });
  }

  reversePayment(actorId: string, garageId: string, id: string, body: JsonObject) {
    return this.mutate(actorId, garageId, `POST/payments/${id}/reverse`, body, 'invoices:write', ['reason'], false, async context => {
      const payment = await this.get(context.client, garageId, 'payments', id);
      const reversed = await context.client.query('SELECT 1 FROM payment_reversals WHERE garage_id = $1 AND payment_id = $2', [garageId, id]);
      if (reversed.rowCount) throw failure('payment_reversed', 'This payment has already been reversed.');
      const invoice = await this.get(context.client, garageId, 'invoices', string(payment, 'invoice_id'));
      await this.activeJob(context.client, garageId, string(invoice, 'job_id'));
      const reason = textField(body.reason, 'Reversal reason', 500);
      const result = await context.client.query<DbRow>(`INSERT INTO payment_reversals (garage_id, payment_id, amount_cents, reason, idempotency_key, recorded_by)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`, [garageId, id, number(payment, 'amount_cents'), reason, context.operationId, actorId]);
      const row = result.rows[0]!;
      await this.audit(context, 'payments.reversed', 'payment-reversals', string(row, 'id'), { paymentId: id, invoiceId: invoice.id, amountCents: number(payment, 'amount_cents'), reason });
      return this.result('payment-reversals', row);
    });
  }
}

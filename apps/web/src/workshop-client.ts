import type {
  WorkshopAssignee, WorkshopAppointment, WorkshopCustomer, WorkshopCustomerSnapshot,
  WorkshopDocumentLine, WorkshopEntity, WorkshopEstimate, WorkshopEvent, WorkshopHistoryPage,
  WorkshopInvoice, WorkshopJob, WorkshopMutationResult, WorkshopPart, WorkshopPayment,
  WorkshopPaymentReversal, WorkshopRecord, WorkshopRole, WorkshopSnapshot, WorkshopStockMovement,
  WorkshopVehicle, WorkshopVehicleSnapshot,
} from '@dakzo/core';
import { AccountApi, AccountApiError } from './account-client.ts';
import type { AccountSession } from './account-client.ts';

const entities: readonly WorkshopEntity[] = ['customers', 'vehicles', 'jobs', 'appointments', 'parts', 'stock-movements', 'estimates', 'invoices', 'payments', 'payment-reversals'];
const roles: readonly WorkshopRole[] = ['owner', 'manager', 'technician', 'viewer'];
const financialEntities = new Set<WorkshopEntity>(['estimates', 'invoices', 'payments', 'payment-reversals']);
const bad = (): never => { throw new AccountApiError('invalid_response'); };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : bad();
const string = (value: unknown, max = 10000, empty = true): string => typeof value === 'string' && Array.from(value).length <= max && (empty || value.length > 0) ? value : bad();
const optionalText = (value: unknown, max = 10000): string | null => value === null ? null : string(value, max);
const id = (value: unknown): string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : bad();
const optionalId = (value: unknown): string | null => value === null ? null : id(value);
const integer = (value: unknown, minimum = 0): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : bad();
const timestamp = (value: unknown): string => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : bad();
const optionalTimestamp = (value: unknown): string | null => value === null ? null : timestamp(value);
const boolean = (value: unknown): boolean => typeof value === 'boolean' ? value : bad();
const memberOf = <T extends string>(value: unknown, allowed: readonly T[]): T => typeof value === 'string' && allowed.includes(value as T) ? value as T : bad();
const usd = (value: unknown): 'USD' => value === 'USD' ? 'USD' : bad();
const list = <T>(value: unknown, parse: (record: unknown) => T): T[] => Array.isArray(value) ? value.map(parse) : bad();
const unique = <T extends { id: string }>(rows: T[]): T[] => new Set(rows.map(row => row.id)).size === rows.length ? rows : bad();
const record = (value: Record<string, unknown>): WorkshopRecord => ({ id: id(value.id), version: integer(value.version, 1), createdAt: timestamp(value.createdAt), updatedAt: timestamp(value.updatedAt) });

function customer(value: unknown): WorkshopCustomer {
  const v = object(value);
  return { ...record(v), displayName: string(v.displayName, 160, false), email: optionalText(v.email, 254), phone: optionalText(v.phone, 80), notes: string(v.notes), archivedAt: optionalTimestamp(v.archivedAt) };
}
function vehicle(value: unknown): WorkshopVehicle {
  const v = object(value); const year = integer(v.modelYear, 1886); if (year > 2100) bad();
  const vin = optionalText(v.vin, 17); if (vin !== null && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) bad();
  return { ...record(v), customerId: id(v.customerId), make: string(v.make, 80, false), model: string(v.model, 120, false), modelYear: year, vin, registrationNumber: optionalText(v.registrationNumber, 80), notes: string(v.notes), archivedAt: optionalTimestamp(v.archivedAt) };
}
function job(value: unknown): WorkshopJob {
  const v = object(value);
  return { ...record(v), vehicleId: id(v.vehicleId), reference: string(v.reference, 80, false), status: memberOf(v.status, ['inspection', 'working', 'ready', 'closed', 'cancelled']), assignedUserId: optionalId(v.assignedUserId), complaint: string(v.complaint), notes: string(v.notes) };
}
function appointment(value: unknown): WorkshopAppointment {
  const v = object(value); const startsAt = timestamp(v.startsAt); const endsAt = timestamp(v.endsAt);
  if (Date.parse(endsAt) <= Date.parse(startsAt)) bad();
  return { ...record(v), vehicleId: id(v.vehicleId), jobId: optionalId(v.jobId), startsAt, endsAt, service: string(v.service), status: memberOf(v.status, ['booked', 'checked_in', 'cancelled']) };
}
function part(value: unknown): WorkshopPart {
  const v = object(value);
  return { ...record(v), sku: string(v.sku, 100, false), name: string(v.name, 160, false), unitPriceCents: integer(v.unitPriceCents), minimumQuantity: integer(v.minimumQuantity), quantity: integer(v.quantity), currency: usd(v.currency), archivedAt: optionalTimestamp(v.archivedAt) };
}
function movement(value: unknown): WorkshopStockMovement {
  const v = object(value); const delta = integer(v.delta, -Number.MAX_SAFE_INTEGER); if (!delta) bad();
  return { id: id(v.id), partId: id(v.partId), jobId: optionalId(v.jobId), delta, reason: string(v.reason, 160, false), reversesId: optionalId(v.reversesId), reversedById: optionalId(v.reversedById), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt) };
}
function line(value: unknown): WorkshopDocumentLine {
  const v = object(value); const quantity = integer(v.quantity, 1); const unitPriceCents = integer(v.unitPriceCents);
  if (!Number.isSafeInteger(quantity * unitPriceCents)) bad();
  return { id: id(v.id), partId: optionalId(v.partId), description: string(v.description, 500, false), quantity, unitPriceCents, position: integer(v.position) };
}
function documentLines(value: unknown, total: number): WorkshopDocumentLine[] {
  const lines = unique(list(value, line)); const sum = lines.reduce((amount, item) => amount + item.quantity * item.unitPriceCents, 0);
  if (!Number.isSafeInteger(sum) || sum !== total) bad();
  return lines;
}
function estimate(value: unknown): WorkshopEstimate {
  const v = object(value); const totalCents = integer(v.totalCents);
  return { ...record(v), jobId: id(v.jobId), reference: string(v.reference, 80, false), status: memberOf(v.status, ['draft', 'sent', 'accepted', 'declined', 'void']), currency: usd(v.currency), totalCents, lines: documentLines(v.lines, totalCents), convertedInvoiceId: optionalId(v.convertedInvoiceId), voidReason: string(v.voidReason) };
}
function customerSnapshot(value: unknown): WorkshopCustomerSnapshot | null {
  if (value === null) return null; const v = object(value);
  return { id: id(v.id), displayName: string(v.displayName, 160, false), email: optionalText(v.email, 254), phone: optionalText(v.phone, 80) };
}
function vehicleSnapshot(value: unknown): WorkshopVehicleSnapshot | null {
  if (value === null) return null; const v = object(value); const year = integer(v.modelYear, 1886); if (year > 2100) bad();
  return { id: id(v.id), make: string(v.make, 80, false), model: string(v.model, 120, false), modelYear: year, vin: optionalText(v.vin, 17), registrationNumber: optionalText(v.registrationNumber, 80) };
}
function invoice(value: unknown): WorkshopInvoice {
  const v = object(value); const status = memberOf(v.status, ['draft', 'issued', 'void']); const totalCents = integer(v.totalCents); const paidCents = integer(v.paidCents); const balanceCents = integer(v.balanceCents);
  if (paidCents > totalCents || balanceCents !== (status === 'void' ? 0 : totalCents - paidCents) || (status === 'void' && paidCents !== 0)) bad();
  const issuedAt = optionalTimestamp(v.issuedAt); const savedCustomer = customerSnapshot(v.customerSnapshot); const savedVehicle = vehicleSnapshot(v.vehicleSnapshot);
  if (status === 'issued' && (!issuedAt || !savedCustomer || !savedVehicle)) bad();
  return { ...record(v), jobId: id(v.jobId), estimateId: optionalId(v.estimateId), reference: string(v.reference, 80, false), status, currency: usd(v.currency), totalCents, paidCents, balanceCents, lines: documentLines(v.lines, totalCents), customerSnapshot: savedCustomer, vehicleSnapshot: savedVehicle, issuedAt, voidedAt: optionalTimestamp(v.voidedAt), voidReason: string(v.voidReason) };
}
function payment(value: unknown): WorkshopPayment {
  const v = object(value);
  return { id: id(v.id), invoiceId: id(v.invoiceId), amountCents: integer(v.amountCents, 1), currency: usd(v.currency), method: memberOf(v.method, ['cash', 'card', 'bank', 'other']), reference: string(v.reference, 160), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt), reversalId: optionalId(v.reversalId) };
}
function reversal(value: unknown): WorkshopPaymentReversal {
  const v = object(value);
  return { id: id(v.id), paymentId: id(v.paymentId), invoiceId: id(v.invoiceId), amountCents: integer(v.amountCents, 1), reason: string(v.reason, 500, false), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt) };
}
function assignee(value: unknown): WorkshopAssignee {
  const v = object(value);
  return { userId: id(v.userId), displayName: string(v.displayName, 120, false), role: memberOf(v.role, roles) };
}
function event(value: unknown): WorkshopEvent {
  const v = object(value);
  return { id: id(v.id), actorUserId: optionalId(v.actorUserId), actorName: optionalText(v.actorName, 120), action: string(v.action, 120, false), entityType: memberOf(v.entityType, entities), entityId: id(v.entityId), details: object(v.details), createdAt: timestamp(v.createdAt) };
}
export function parseWorkshopHistory(value: unknown, canReadFinance: boolean): WorkshopHistoryPage {
  const v = object(value); const events = unique(list(v.events, event));
  if (!canReadFinance && events.some(entry => financialEntities.has(entry.entityType))) bad();
  return { events, nextCursor: optionalText(v.nextCursor, 1000) };
}

export function parseWorkshopSnapshot(value: unknown, garageId: string): WorkshopSnapshot {
  const v = object(value); if (id(v.garageId) !== garageId) bad();
  const role = memberOf(v.role, roles); const permissions = list(v.permissions, entry => string(entry, 100, false));
  const canReadFinance = (role === 'owner' || role === 'manager') && permissions.includes('invoices:read');
  if ((v.finance !== null) !== canReadFinance) bad();
  const financeObject = v.finance === null ? null : object(v.finance);
  const result: WorkshopSnapshot = {
    garageId, role, permissions, capturedAt: timestamp(v.capturedAt),
    customers: unique(list(v.customers, customer)), vehicles: unique(list(v.vehicles, vehicle)), jobs: unique(list(v.jobs, job)),
    appointments: unique(list(v.appointments, appointment)), parts: unique(list(v.parts, part)), stockMovements: unique(list(v.stockMovements, movement)), assignees: list(v.assignees, assignee),
    finance: financeObject ? { estimates: unique(list(financeObject.estimates, estimate)), invoices: unique(list(financeObject.invoices, invoice)), payments: unique(list(financeObject.payments, payment)), paymentReversals: unique(list(financeObject.paymentReversals, reversal)) } : null,
    history: parseWorkshopHistory(v.history, canReadFinance),
  };
  if (new Set(result.assignees.map(person => person.userId)).size !== result.assignees.length) bad();
  const customers = new Set(result.customers.map(item => item.id)); const vehicles = new Set(result.vehicles.map(item => item.id));
  const jobs = new Map(result.jobs.map(item => [item.id, item])); const parts = new Set(result.parts.map(item => item.id));
  if (result.vehicles.some(item => !customers.has(item.customerId)) || result.jobs.some(item => !vehicles.has(item.vehicleId))) bad();
  if (result.appointments.some(item => !vehicles.has(item.vehicleId) || (item.jobId !== null && jobs.get(item.jobId)?.vehicleId !== item.vehicleId))) bad();
  if (result.stockMovements.some(item => !parts.has(item.partId) || (item.jobId !== null && !jobs.has(item.jobId)))) bad();
  if (result.finance) {
    const invoices = new Map(result.finance.invoices.map(item => [item.id, item])); const payments = new Map(result.finance.payments.map(item => [item.id, item]));
    if ([...result.finance.estimates, ...result.finance.invoices].some(item => !jobs.has(item.jobId) || item.lines.some(entry => entry.partId !== null && !parts.has(entry.partId)))) bad();
    if (result.finance.payments.some(item => !invoices.has(item.invoiceId))) bad();
    if (result.finance.paymentReversals.some(item => payments.get(item.paymentId)?.invoiceId !== item.invoiceId || payments.get(item.paymentId)?.amountCents !== item.amountCents)) bad();
    for (const document of result.finance.invoices) {
      const totalPaid = result.finance.payments.filter(item => item.invoiceId === document.id && item.reversalId === null).reduce((sum, item) => sum + item.amountCents, 0);
      if (!Number.isSafeInteger(totalPaid) || totalPaid !== document.paidCents) bad();
    }
  }
  return result;
}

export function parseWorkshopMutation(value: unknown): WorkshopMutationResult {
  const v = object(value);
  return { id: id(v.id), entity: memberOf(v.entity, entities), ...(v.version === undefined ? {} : { version: integer(v.version, 1) }), replayed: boolean(v.replayed) };
}

/** A cached response belongs to one user, garage and observed membership scope. */
export function workshopScopeIdentity(session: AccountSession | null, garageId: string | undefined): string {
  const garage = session?.garages.find(item => item.id === garageId);
  if (!session?.user || !garage) return '';
  return [session.user.id, garage.id, garage.role, [...garage.permissions].sort().join(',')].join(':');
}
export function snapshotMatchesScope(snapshot: WorkshopSnapshot | null, capturedScope: string, currentScope: string, garageId: string | undefined): snapshot is WorkshopSnapshot {
  return !!snapshot && !!capturedScope && capturedScope === currentScope && snapshot.garageId === garageId;
}

export type PreparedWorkshopOperation = Readonly<{ garageId: string; path: string; method: 'POST' | 'PATCH'; body: Readonly<Record<string, unknown> & { operationId: string }> }>;
function freeze(value: unknown): void {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
}
export function prepareWorkshopOperation(garageId: string, path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>, operationId = globalThis.crypto.randomUUID()): PreparedWorkshopOperation {
  id(garageId); id(operationId);
  if (!/^\/(customers|vehicles|jobs|appointments|parts|stock-movements|estimates|invoices|payments)(?:\/[0-9a-f-]{36}(?:\/(archive|check-in|reverse|status|convert|issue|void|payments))?)?$/.test(path) || Object.hasOwn(body, 'operationId')) throw new AccountApiError('invalid_operation');
  const copy = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  const operation = { garageId, path, method, body: { ...copy, operationId } };
  freeze(operation);
  return operation;
}
export function canResumeWorkshopOperation(operation: PreparedWorkshopOperation, originalUserId: string | null, session: AccountSession | null): boolean {
  return !!originalUserId && session?.user?.id === originalUserId && session.garages.some(garage => garage.id === operation.garageId);
}
export function shouldRetainWorkshopOperation(error: unknown, alreadyUncertain: boolean): boolean {
  return hasUncertainOutcome(error) || alreadyUncertain && error instanceof AccountApiError && [401, 403, 404, 429].includes(error.status);
}
export function hasUncertainOutcome(error: unknown): boolean {
  return !(error instanceof AccountApiError) || error.code === 'invalid_response' || error.status === 0 || error.status >= 500;
}

/** This client never stores workshop records or queued operations in browser storage. */
export class WorkshopApi {
  private readonly account: AccountApi;
  constructor(account: AccountApi) { this.account = account; }
  async snapshot(garageId: string, signal?: AbortSignal): Promise<WorkshopSnapshot> {
    id(garageId);
    return parseWorkshopSnapshot(await this.account.request('/garages/' + encodeURIComponent(garageId) + '/workshop', 'GET', undefined, signal), garageId);
  }
  async history(garageId: string, canReadFinance: boolean, options: { cursor?: string; entityType?: WorkshopEntity; entityId?: string } = {}, signal?: AbortSignal): Promise<WorkshopHistoryPage> {
    id(garageId); const params = new URLSearchParams();
    if (options.cursor) params.set('cursor', options.cursor);
    if (options.entityType) params.set('entityType', options.entityType);
    if (options.entityId) params.set('entityId', id(options.entityId));
    const suffix = params.size ? '?' + params.toString() : '';
    return parseWorkshopHistory(await this.account.request('/garages/' + encodeURIComponent(garageId) + '/workshop/history' + suffix, 'GET', undefined, signal), canReadFinance);
  }
  async mutate(operation: PreparedWorkshopOperation): Promise<WorkshopMutationResult> {
    return parseWorkshopMutation(await this.account.request('/garages/' + encodeURIComponent(operation.garageId) + '/workshop' + operation.path, operation.method, operation.body));
  }
}

export function parseWorkshopMoney(value: string): number | null {
  const normalized = value.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const cents = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

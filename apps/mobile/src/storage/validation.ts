import type { WorkshopEntity, WorkshopSnapshot } from '@dakzo/core';
import type { CachedAccount, DraftEntity, DraftInput, DraftValues, LocalGarage, StorageIdentity } from './types.ts';

export class LocalStorageError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = 'LocalStorageError'; this.code = code; }
}
export function fail(code = 'invalid_local_data'): never { throw new LocalStorageError(code); }
export const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail();
export const uuid = (value: unknown): string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : fail();
export const text = (value: unknown, maximum: number, empty = false): string => typeof value === 'string' && Array.from(value).length <= maximum && (empty || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ? value : fail();
export const integer = (value: unknown, minimum = 0): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : fail();
export const timestamp = (value: unknown): string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : fail();
const optionalText = (value: unknown, maximum: number) => value === null ? null : text(value, maximum, true);
const optionalId = (value: unknown) => value === null ? null : uuid(value);
const optionalDate = (value: unknown) => value === null ? null : timestamp(value);
const choice = <T extends string>(value: unknown, choices: readonly T[]): T => typeof value === 'string' && choices.includes(value as T) ? value as T : fail();
const list = <T>(value: unknown, parse: (item: unknown) => T): T[] => Array.isArray(value) ? value.map(parse) : fail();
const unique = <T>(items: T[], getId: (item: T) => string): T[] => new Set(items.map(getId)).size === items.length ? items : fail();
const roles = ['owner', 'manager', 'technician', 'viewer'] as const;
const entityTypes: readonly WorkshopEntity[] = ['customers', 'vehicles', 'jobs', 'appointments', 'parts', 'stock-movements', 'estimates', 'invoices', 'payments', 'payment-reversals'];
export const financialEntities = new Set(['estimates', 'invoices', 'payments', 'payment-reversals']);
export const draftEntities: readonly DraftEntity[] = ['customers', 'vehicles', 'appointments', 'jobs'];
export const writePermission: Record<DraftEntity, string> = { customers: 'customers:write', vehicles: 'vehicles:write', appointments: 'appointments:write', jobs: 'jobs:write' };
export const relatedFields: Partial<Record<DraftEntity, Record<string, DraftEntity>>> = { vehicles: { customerId: 'customers' }, jobs: { vehicleId: 'vehicles' }, appointments: { vehicleId: 'vehicles', jobId: 'jobs' } };

export function normalizeIdentity(value: StorageIdentity): StorageIdentity {
  const userId = uuid(value.userId);
  let address: URL;
  try { address = new URL(value.origin); } catch { return fail('invalid_origin'); }
  if (!['https:', 'http:'].includes(address.protocol) || address.username || address.password || address.search || address.hash || !['', '/'].includes(address.pathname)) return fail('invalid_origin');
  return Object.freeze({ origin: address.origin, userId });
}

export function validateAccount(value: unknown, identity: StorageIdentity): CachedAccount {
  const account = object(value); const user = object(account.user);
  if (uuid(user.id) !== identity.userId) fail('scope_mismatch');
  const garages: LocalGarage[] = unique(list(account.garages, item => {
    const garage = object(item);
    if (garage.currency !== 'USD') fail();
    const permissions = list(garage.permissions, permission => text(permission, 100));
    if (permissions.some(permission => !/^[a-z-]+:[a-z-]+$/.test(permission))) fail();
    return { id: uuid(garage.id), name: text(garage.name, 160), currency: 'USD' as const, role: choice(garage.role, roles), permissions: [...new Set(permissions)].sort() };
  }), garage => garage.id);
  const expiresAt = timestamp(account.expiresAt); const verifiedAt = timestamp(account.verifiedAt);
  if (Date.parse(expiresAt) <= Date.parse(verifiedAt) || Date.parse(expiresAt) - Date.parse(verifiedAt) > 8 * 60 * 60_000 + 5000) fail('invalid_session_expiry');
  const selectedGarageId = account.selectedGarageId === null || account.selectedGarageId === undefined ? null : uuid(account.selectedGarageId);
  if (selectedGarageId && !garages.some(garage => garage.id === selectedGarageId)) fail('scope_mismatch');
  // Whitelist properties: extra authentication fields in a session response are never serialized.
  return { user: { id: identity.userId, email: text(user.email, 254), displayName: text(user.displayName, 120), locale: choice(user.locale, ['en', 'ar', 'fr']) }, garages, expiresAt, verifiedAt, selectedGarageId };
}

const record = (value: Record<string, unknown>) => ({ id: uuid(value.id), version: integer(value.version, 1), createdAt: timestamp(value.createdAt), updatedAt: timestamp(value.updatedAt) });
const customer = (item: unknown) => { const v = object(item); return { ...record(v), displayName: text(v.displayName, 160), email: optionalText(v.email, 254), phone: optionalText(v.phone, 80), notes: text(v.notes, 4000, true), archivedAt: optionalDate(v.archivedAt) }; };
const vehicle = (item: unknown) => {
  const v = object(item); const modelYear = integer(v.modelYear, 1886); const vin = optionalText(v.vin, 17);
  if (modelYear > 2100 || vin !== null && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) fail();
  return { ...record(v), customerId: uuid(v.customerId), make: text(v.make, 80), model: text(v.model, 120), modelYear, vin, registrationNumber: optionalText(v.registrationNumber, 80), notes: text(v.notes, 4000, true), archivedAt: optionalDate(v.archivedAt) };
};
const job = (item: unknown) => { const v = object(item); return { ...record(v), vehicleId: uuid(v.vehicleId), reference: text(v.reference, 80), status: choice(v.status, ['inspection', 'working', 'ready', 'closed', 'cancelled']), assignedUserId: optionalId(v.assignedUserId), complaint: text(v.complaint, 4000, true), notes: text(v.notes, 4000, true) }; };
const appointment = (item: unknown) => {
  const v = object(item); const startsAt = timestamp(v.startsAt); const endsAt = timestamp(v.endsAt); if (Date.parse(endsAt) <= Date.parse(startsAt)) fail();
  return { ...record(v), vehicleId: uuid(v.vehicleId), jobId: optionalId(v.jobId), startsAt, endsAt, service: text(v.service, 1000, true), status: choice(v.status, ['booked', 'checked_in', 'cancelled']) };
};
const part = (item: unknown) => { const v = object(item); if (v.currency !== 'USD') fail(); return { ...record(v), sku: text(v.sku, 100), name: text(v.name, 160), unitPriceCents: integer(v.unitPriceCents), minimumQuantity: integer(v.minimumQuantity), quantity: integer(v.quantity), currency: 'USD' as const, archivedAt: optionalDate(v.archivedAt) }; };
const movement = (item: unknown) => {
  const v = object(item); const delta = integer(v.delta, -Number.MAX_SAFE_INTEGER); if (!delta) fail();
  return { id: uuid(v.id), partId: uuid(v.partId), jobId: optionalId(v.jobId), delta, reason: text(v.reason, 160), reversesId: optionalId(v.reversesId), reversedById: optionalId(v.reversedById), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt) };
};
const lines = (value: unknown, total: number) => {
  const rows = unique(list(value, item => { const v = object(item); return { id: uuid(v.id), partId: optionalId(v.partId), description: text(v.description, 500), quantity: integer(v.quantity, 1), unitPriceCents: integer(v.unitPriceCents), position: integer(v.position) }; }), item => item.id);
  const sum = rows.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
  if (!Number.isSafeInteger(sum) || sum !== total || rows.length > 50) fail();
  return rows;
};
const estimate = (item: unknown) => { const v = object(item); const totalCents = integer(v.totalCents); if (v.currency !== 'USD') fail(); return { ...record(v), jobId: uuid(v.jobId), reference: text(v.reference, 80), status: choice(v.status, ['draft', 'sent', 'accepted', 'declined', 'void']), currency: 'USD' as const, totalCents, lines: lines(v.lines, totalCents), convertedInvoiceId: optionalId(v.convertedInvoiceId), voidReason: text(v.voidReason, 500, true) }; };
const invoice = (item: unknown) => {
  const v = object(item); const totalCents = integer(v.totalCents); const paidCents = integer(v.paidCents); const balanceCents = integer(v.balanceCents); const status = choice(v.status, ['draft', 'issued', 'void']);
  if (v.currency !== 'USD' || paidCents > totalCents || balanceCents !== (status === 'void' ? 0 : totalCents - paidCents) || status === 'void' && paidCents !== 0) fail();
  const c = v.customerSnapshot === null ? null : object(v.customerSnapshot); const savedCustomer = c && { id: uuid(c.id), displayName: text(c.displayName, 160), email: optionalText(c.email, 254), phone: optionalText(c.phone, 80) };
  const a = v.vehicleSnapshot === null ? null : object(v.vehicleSnapshot); const savedVehicle = a && { id: uuid(a.id), make: text(a.make, 80), model: text(a.model, 120), modelYear: integer(a.modelYear, 1886), vin: optionalText(a.vin, 17), registrationNumber: optionalText(a.registrationNumber, 80) };
  const issuedAt = optionalDate(v.issuedAt); if (status === 'issued' && (!issuedAt || !savedCustomer || !savedVehicle)) fail();
  return { ...record(v), jobId: uuid(v.jobId), estimateId: optionalId(v.estimateId), reference: text(v.reference, 80), status, currency: 'USD' as const, totalCents, paidCents, balanceCents, lines: lines(v.lines, totalCents), customerSnapshot: savedCustomer, vehicleSnapshot: savedVehicle, issuedAt, voidedAt: optionalDate(v.voidedAt), voidReason: text(v.voidReason, 500, true) };
};
const payment = (item: unknown) => { const v = object(item); if (v.currency !== 'USD') fail(); return { id: uuid(v.id), invoiceId: uuid(v.invoiceId), amountCents: integer(v.amountCents, 1), currency: 'USD' as const, method: choice(v.method, ['cash', 'card', 'bank', 'other']), reference: text(v.reference, 160, true), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt), reversalId: optionalId(v.reversalId) }; };
const reversal = (item: unknown) => { const v = object(item); return { id: uuid(v.id), paymentId: uuid(v.paymentId), invoiceId: uuid(v.invoiceId), amountCents: integer(v.amountCents, 1), reason: text(v.reason, 500), recordedBy: optionalId(v.recordedBy), recordedAt: timestamp(v.recordedAt) }; };

export function validateSnapshot(value: unknown, garage: LocalGarage): WorkshopSnapshot {
  const v = object(value);
  if (uuid(v.garageId) !== garage.id) fail('scope_mismatch');
  const permissions = [...new Set(list(v.permissions, item => text(item, 100)))].sort();
  if (v.role !== garage.role || JSON.stringify(permissions) !== JSON.stringify([...garage.permissions].sort())) fail('access_changed');
  const financeAllowed = garage.permissions.includes('invoices:read');
  const finance = !financeAllowed || v.finance === null ? null : object(v.finance);
  if (financeAllowed && !finance) fail();
  const history = object(v.history);
  const snapshot: WorkshopSnapshot = {
    garageId: garage.id, role: garage.role, permissions, capturedAt: timestamp(v.capturedAt),
    customers: unique(list(v.customers, customer), item => item.id), vehicles: unique(list(v.vehicles, vehicle), item => item.id), jobs: unique(list(v.jobs, job), item => item.id), appointments: unique(list(v.appointments, appointment), item => item.id), parts: unique(list(v.parts, part), item => item.id), stockMovements: unique(list(v.stockMovements, movement), item => item.id),
    assignees: unique(list(v.assignees, item => { const a = object(item); return { userId: uuid(a.userId), displayName: text(a.displayName, 120), role: choice(a.role, roles) }; }), item => item.userId),
    finance: finance ? { estimates: unique(list(finance.estimates, estimate), item => item.id), invoices: unique(list(finance.invoices, invoice), item => item.id), payments: unique(list(finance.payments, payment), item => item.id), paymentReversals: unique(list(finance.paymentReversals, reversal), item => item.id) } : null,
    history: { events: unique(list(history.events, item => { const e = object(item); return { id: uuid(e.id), actorUserId: optionalId(e.actorUserId), actorName: optionalText(e.actorName, 120), action: text(e.action, 120), entityType: choice(e.entityType, entityTypes), entityId: uuid(e.entityId), details: object(e.details), createdAt: timestamp(e.createdAt) }; }), item => item.id).filter(event => financeAllowed || !financialEntities.has(event.entityType)), nextCursor: optionalId(history.nextCursor) },
  };
  const has = (entity: { id: string }[], id: string) => entity.some(item => item.id === id);
  if (snapshot.vehicles.some(item => !has(snapshot.customers, item.customerId)) || snapshot.jobs.some(item => !has(snapshot.vehicles, item.vehicleId)) || snapshot.appointments.some(item => !has(snapshot.vehicles, item.vehicleId) || item.jobId !== null && !snapshot.jobs.some(job => job.id === item.jobId && job.vehicleId === item.vehicleId)) || snapshot.stockMovements.some(item => !has(snapshot.parts, item.partId) || item.jobId !== null && !has(snapshot.jobs, item.jobId))) fail('invalid_relationship');
  if (snapshot.finance) {
    const f = snapshot.finance;
    if ([...f.estimates, ...f.invoices].some(item => !has(snapshot.jobs, item.jobId) || item.lines.some(line => line.partId !== null && !has(snapshot.parts, line.partId))) || f.payments.some(item => !has(f.invoices, item.invoiceId)) || f.paymentReversals.some(item => !f.payments.some(payment => payment.id === item.paymentId && payment.invoiceId === item.invoiceId && payment.amountCents === item.amountCents))) fail('invalid_relationship');
  }
  return snapshot;
}

export const localReference = (value: string): string | null => value.startsWith('local:') ? uuid(value.slice(6)) : null;
const fieldReference = (value: unknown): string => typeof value === 'string' && value.startsWith('local:') ? 'local:' + uuid(value.slice(6)) : uuid(value);
function calendarDate(value: unknown): string {
  const date = timestamp(value); const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(date);
  if (!match) fail();
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const calendar = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 1886 || year > 2100 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day || calendar.getUTCHours() !== hour || calendar.getUTCMinutes() !== minute || calendar.getUTCSeconds() !== second || Number(match[8] ?? 0) > 23 || Number(match[9] ?? 0) > 59) fail('invalid_date');
  return date;
}

export function validateDraftInput(input: DraftInput): DraftInput & { garageId: string; recordId: string | null; baseVersion: number | null } {
  const entity = choice(input.entity, draftEntities); const kind = choice(input.kind, ['create', 'update']);
  const values = object(input.values); const clean: DraftValues = {};
  const fields: Record<DraftEntity, readonly string[]> = { customers: ['displayName', 'email', 'phone', 'notes'], vehicles: ['customerId', 'make', 'model', 'modelYear', 'vin', 'registrationNumber', 'notes'], appointments: ['vehicleId', 'jobId', 'startsAt', 'endsAt', 'service', ...(kind === 'update' ? ['status'] : [])], jobs: ['vehicleId', 'assignedUserId', 'complaint', 'notes', ...(kind === 'update' ? ['status'] : [])] };
  if (!Object.keys(values).length || Object.keys(values).some(key => !fields[entity].includes(key))) fail('invalid_draft');
  for (const [key, value] of Object.entries(values)) {
    if (relatedFields[entity]?.[key]) clean[key] = key === 'jobId' && value === null ? null : fieldReference(value);
    else if (key === 'assignedUserId') clean[key] = value === null ? null : uuid(value);
    else if (key === 'modelYear') { const year = integer(value, 1886); if (year > 2100) fail('invalid_draft'); clean[key] = year; }
    else if (key === 'startsAt' || key === 'endsAt') clean[key] = calendarDate(value);
    else if (key === 'status') clean[key] = choice(value, entity === 'jobs' ? ['inspection', 'working', 'ready'] : ['cancelled']);
    else if (key === 'vin') { const vin = value === null ? null : text(value, 17).toUpperCase(); if (vin !== null && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) fail('invalid_draft'); clean[key] = vin; }
    else if (key === 'email') { const email = value === null ? null : text(value, 254).trim(); if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('invalid_draft'); clean[key] = email; }
    else if (['phone', 'registrationNumber'].includes(key)) clean[key] = value === null ? null : text(value, 80, true).trim();
    else if (['notes', 'complaint', 'service'].includes(key)) clean[key] = text(value, key === 'service' ? 1000 : 4000, true);
    else clean[key] = text(value, key === 'make' ? 80 : key === 'model' ? 120 : 160).trim();
  }
  const required: Record<DraftEntity, readonly string[]> = { customers: ['displayName'], vehicles: ['customerId', 'make', 'model', 'modelYear'], jobs: ['vehicleId'], appointments: ['vehicleId', 'startsAt', 'endsAt'] };
  if (kind === 'create' && required[entity].some(key => clean[key] === undefined)) fail('invalid_draft');
  if (clean.startsAt && clean.endsAt && Date.parse(String(clean.endsAt)) <= Date.parse(String(clean.startsAt))) fail('invalid_date');
  if (kind === 'create' && (input.recordId != null || input.baseVersion != null)) fail('invalid_draft');
  return { ...(input.id ? { id: uuid(input.id) } : {}), garageId: uuid(input.garageId), entity, kind, recordId: kind === 'update' ? uuid(input.recordId) : null, baseVersion: kind === 'update' ? integer(input.baseVersion, 1) : null, values: clean };
}

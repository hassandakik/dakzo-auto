import type { WorkshopAppointment, WorkshopAssignee, WorkshopCustomer, WorkshopCustomerSnapshot, WorkshopDocumentLine, WorkshopEstimate, WorkshopEvent, WorkshopInvoice, WorkshopJob, WorkshopPart, WorkshopPayment, WorkshopPaymentReversal, WorkshopStockMovement, WorkshopVehicle, WorkshopVehicleSnapshot } from '@dakzo/core';

export type DbRow = Record<string, unknown>;
export const string = (row: DbRow, key: string): string => {
  const value = row[key];
  if (typeof value !== 'string') throw new Error('Stored workshop text is invalid.');
  return value;
};
export const nullable = (row: DbRow, key: string): string | null => row[key] === null || row[key] === undefined ? null : string(row, key);
export const number = (row: DbRow, key: string): number => {
  const value = Number(row[key]);
  if (row[key] === null || row[key] === undefined || !Number.isSafeInteger(value)) throw new Error('Stored workshop integer is outside the supported range.');
  return value;
};
export const iso = (row: DbRow, key: string): string => {
  const value = row[key];
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error('Stored workshop timestamp is invalid.');
  return value.toISOString();
};
const optionalIso = (row: DbRow, key: string) => row[key] === null || row[key] === undefined ? null : iso(row, key);
const record = (row: DbRow) => ({ id: string(row, 'id'), version: number(row, 'version'), createdAt: iso(row, 'created_at'), updatedAt: iso(row, 'updated_at') });

export const customerView = (row: DbRow): WorkshopCustomer => ({ ...record(row), displayName: string(row, 'display_name'), email: nullable(row, 'email'), phone: nullable(row, 'phone'), notes: string(row, 'notes'), archivedAt: optionalIso(row, 'deleted_at') });
export const vehicleView = (row: DbRow): WorkshopVehicle => ({ ...record(row), customerId: string(row, 'customer_id'), make: string(row, 'make'), model: string(row, 'model'), modelYear: number(row, 'model_year'), vin: nullable(row, 'vin'), registrationNumber: nullable(row, 'registration_number'), notes: string(row, 'notes'), archivedAt: optionalIso(row, 'deleted_at') });
export const jobView = (row: DbRow): WorkshopJob => ({ ...record(row), vehicleId: string(row, 'vehicle_id'), reference: string(row, 'reference'), status: string(row, 'status') as WorkshopJob['status'], assignedUserId: nullable(row, 'assigned_user_id'), complaint: string(row, 'complaint'), notes: string(row, 'notes') });
export const appointmentView = (row: DbRow): WorkshopAppointment => ({ ...record(row), vehicleId: string(row, 'vehicle_id'), jobId: nullable(row, 'job_id'), startsAt: iso(row, 'starts_at'), endsAt: iso(row, 'ends_at'), service: string(row, 'service'), status: string(row, 'status') as WorkshopAppointment['status'] });
export const partView = (row: DbRow): WorkshopPart => ({ ...record(row), sku: string(row, 'sku'), name: string(row, 'name'), unitPriceCents: number(row, 'unit_price_cents'), minimumQuantity: number(row, 'minimum_quantity'), quantity: number(row, 'quantity'), currency: 'USD', archivedAt: optionalIso(row, 'deleted_at') });
export const stockView = (row: DbRow): WorkshopStockMovement => ({ id: string(row, 'id'), partId: string(row, 'part_id'), jobId: nullable(row, 'job_id'), delta: number(row, 'delta'), reason: string(row, 'reason'), reversesId: nullable(row, 'reverses_id'), reversedById: nullable(row, 'reversed_by_id'), recordedBy: nullable(row, 'recorded_by'), recordedAt: iso(row, 'recorded_at') });
export const lineView = (row: DbRow): WorkshopDocumentLine => ({ id: string(row, 'id'), partId: nullable(row, 'part_id'), description: string(row, 'description'), quantity: number(row, 'quantity'), unitPriceCents: number(row, 'unit_price_cents'), position: number(row, 'position') });
export const estimateView = (row: DbRow, lines: WorkshopDocumentLine[]): WorkshopEstimate => ({ ...record(row), jobId: string(row, 'job_id'), reference: string(row, 'reference'), status: string(row, 'status') as WorkshopEstimate['status'], currency: 'USD', totalCents: number(row, 'total_cents'), lines, convertedInvoiceId: nullable(row, 'converted_invoice_id'), voidReason: string(row, 'void_reason') });

function snapshot<T extends { id: string }>(value: unknown): T | null {
  return value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' ? value as T : null;
}
export const invoiceView = (row: DbRow, lines: WorkshopDocumentLine[]): WorkshopInvoice => {
  const totalCents = number(row, 'total_cents');
  const paidCents = number(row, 'paid_cents');
  return { ...record(row), jobId: string(row, 'job_id'), estimateId: nullable(row, 'estimate_id'), reference: string(row, 'reference'), status: string(row, 'status') as WorkshopInvoice['status'], currency: 'USD', totalCents, paidCents, balanceCents: row.status === 'void' ? 0 : totalCents - paidCents, lines, customerSnapshot: snapshot<WorkshopCustomerSnapshot>(row.customer_snapshot), vehicleSnapshot: snapshot<WorkshopVehicleSnapshot>(row.vehicle_snapshot), issuedAt: optionalIso(row, 'issued_at'), voidedAt: optionalIso(row, 'voided_at'), voidReason: string(row, 'void_reason') };
};
export const paymentView = (row: DbRow): WorkshopPayment => ({ id: string(row, 'id'), invoiceId: string(row, 'invoice_id'), amountCents: number(row, 'amount_cents'), currency: 'USD', method: string(row, 'method') as WorkshopPayment['method'], reference: string(row, 'reference'), recordedBy: nullable(row, 'recorded_by'), recordedAt: iso(row, 'recorded_at'), reversalId: nullable(row, 'reversal_id') });
export const reversalView = (row: DbRow): WorkshopPaymentReversal => ({ id: string(row, 'id'), paymentId: string(row, 'payment_id'), invoiceId: string(row, 'invoice_id'), amountCents: number(row, 'amount_cents'), reason: string(row, 'reason'), recordedBy: nullable(row, 'recorded_by'), recordedAt: iso(row, 'recorded_at') });
export const assigneeView = (row: DbRow): WorkshopAssignee => ({ userId: string(row, 'user_id'), displayName: string(row, 'display_name'), role: string(row, 'role') as WorkshopAssignee['role'] });
export const eventView = (row: DbRow): WorkshopEvent => ({ id: string(row, 'id'), actorUserId: nullable(row, 'actor_user_id'), actorName: nullable(row, 'actor_name'), action: string(row, 'action'), entityType: string(row, 'entity_type') as WorkshopEvent['entityType'], entityId: string(row, 'entity_id'), details: row.details as Record<string, unknown>, createdAt: iso(row, 'created_at') });

export function groupLines(rows: DbRow[], key: string): Map<string, WorkshopDocumentLine[]> {
  const groups = new Map<string, WorkshopDocumentLine[]>();
  for (const row of rows) {
    const id = string(row, key);
    const list = groups.get(id) ?? [];
    list.push(lineView(row));
    groups.set(id, list);
  }
  return groups;
}

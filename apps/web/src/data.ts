import { applyStockMovements, calculateInvoiceTotals } from '@dakzo/core';
import type { DiagnosticScan, InvoiceLine, Payment } from '@dakzo/core';
import { dictionaries, type TranslationKey } from './i18n.ts';

export type Section = 'dashboard' | 'appointments' | 'vehicles' | 'jobs' | 'diagnostics' | 'coding' | 'inventory' | 'invoices' | 'account';
export type JobStatus = 'inspection' | 'working' | 'ready' | 'closed';
export type Customer = { id: string; name: string | null; number: string };
export type Vehicle = { id: string; model: string; year: number; customerId: string };
export type DemoLine = InvoiceLine & { labelKey?: TranslationKey; partId?: string };
export type Job = { id: string; reference: string; vehicleId: string; status: JobStatus; complaint: string; complaintKey?: TranslationKey; technician: number; notes: string; lines: DemoLine[] };
export type DemoPayment = Payment & { recordedAt: string };
export type Invoice = { id: string; reference: string; jobId: string; issuedAt: string; lines: DemoLine[]; payments: DemoPayment[] };
export type Part = { id: string; sku: string; nameKey: TranslationKey; initialQuantity: number; minimum: number; unitPriceCents: number };
export type Movement = { id: string; partId: string; delta: number; jobId: string | null; recordedAt: string };
export type Appointment = { id: string; vehicleId: string; date: string; time: string; service: string; serviceKey?: TranslationKey; status: 'booked' | 'checkedIn' | 'cancelled'; jobId: string | null };
export type DemoScan = { id: string; jobId: string; raw: DiagnosticScan };
export type Workspace = { version: 1; customers: Customer[]; vehicles: Vehicle[]; jobs: Job[]; invoices: Invoice[]; parts: Part[]; movements: Movement[]; appointments: Appointment[]; scans: DemoScan[]; nextJobNumber: number; nextInvoiceNumber: number };

export const storageKey = 'dakzo-auto-workshop-demo-v1';
export const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
export const uniqueId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function createWorkspace(): Workspace {
  const created = new Date().toISOString();
  return {
    version: 1,
    customers: [1, 2, 3].map(n => ({ id: `customer-${n}`, name: null, number: String(n).padStart(2, '0') })),
    vehicles: [
      { id: 'vehicle-1', model: 'Mercedes-Benz A220', year: 2019, customerId: 'customer-1' },
      { id: 'vehicle-2', model: 'Volkswagen Golf', year: 2017, customerId: 'customer-2' },
      { id: 'vehicle-3', model: 'Nissan Qashqai', year: 2021, customerId: 'customer-3' },
    ],
    jobs: [
      { id: 'job-1', reference: 'JOB-001', vehicleId: 'vehicle-1', status: 'inspection', complaint: '', complaintKey: 'demoComplaint1', technician: 1, notes: '', lines: [{ id: 'service-job-1', description: 'Diagnostic assessment', labelKey: 'assessment', quantity: 1, unitPriceCents: 4500 }] },
      { id: 'job-2', reference: 'JOB-002', vehicleId: 'vehicle-2', status: 'working', complaint: '', complaintKey: 'demoComplaint2', technician: 2, notes: '', lines: [{ id: 'service-job-2', description: 'Diagnostic assessment', labelKey: 'assessment', quantity: 1, unitPriceCents: 4500 }] },
      { id: 'job-3', reference: 'JOB-003', vehicleId: 'vehicle-3', status: 'ready', complaint: '', complaintKey: 'demoComplaint3', technician: 1, notes: '', lines: [{ id: 'service-job-3', description: 'Completed inspection', labelKey: 'completedInspection', quantity: 1, unitPriceCents: 6500 }] },
    ],
    invoices: [
      { id: 'invoice-1', reference: 'INV-DEMO-001', jobId: 'job-3', issuedAt: created, lines: [{ id: 'service-job-3', description: 'Completed inspection', labelKey: 'completedInspection', quantity: 1, unitPriceCents: 6500 }], payments: [{ id: 'payment-1', amountCents: 2000, recordedAt: created }] },
    ],
    parts: [
      { id: 'part-1', sku: 'DEMO-CF01', nameKey: 'partCabin', initialQuantity: 12, minimum: 4, unitPriceCents: 2900 },
      { id: 'part-2', sku: 'DEMO-WB02', nameKey: 'partWiper', initialQuantity: 3, minimum: 5, unitPriceCents: 2400 },
      { id: 'part-3', sku: 'DEMO-IK03', nameKey: 'partKit', initialQuantity: 8, minimum: 3, unitPriceCents: 1500 },
    ],
    movements: [],
    appointments: [
      { id: 'appointment-1', vehicleId: 'vehicle-1', date: today(), time: '10:30', service: '', serviceKey: 'assessment', status: 'checkedIn', jobId: 'job-1' },
      { id: 'appointment-2', vehicleId: 'vehicle-2', date: today(), time: '13:00', service: '', serviceKey: 'demoComplaint2', status: 'booked', jobId: 'job-2' },
      { id: 'appointment-3', vehicleId: 'vehicle-3', date: today(), time: '15:15', service: '', serviceKey: 'completedInspection', status: 'booked', jobId: 'job-3' },
    ],
    scans: [], nextJobNumber: 4, nextInvoiceNumber: 2,
  };
}

export function availableQuantity(state: Workspace, part: Part) {
  return applyStockMovements(part.initialQuantity, state.movements.filter(m => m.partId === part.id));
}

export function parseUsd(value: string): number | null {
  const normalized = value.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function hasUniqueIds(records: { id: string }[]) {
  return records.every(r => typeof r?.id === 'string' && r.id.length > 0) && new Set(records.map(r => r.id)).size === records.length;
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(new Date(value).getTime());
}

function validKey(value: unknown) {
  return value === undefined || (typeof value === 'string' && Object.hasOwn(dictionaries.en, value));
}

function validLines(lines: DemoLine[], data: Workspace) {
  return Array.isArray(lines) && hasUniqueIds(lines) && lines.every(line => typeof line.description === 'string' && validKey(line.labelKey) && (line.partId === undefined || data.parts.some(part => part.id === line.partId)));
}

export function loadWorkspace(): { data: Workspace; storageAvailable: boolean; recovered: boolean } {
  let raw: string | null;
  try {
    raw = localStorage.getItem(storageKey);
  } catch {
    return { data: createWorkspace(), storageAvailable: false, recovered: false };
  }
  if (!raw) return { data: createWorkspace(), storageAvailable: true, recovered: false };
  try {
    const data = JSON.parse(raw) as Workspace;
    if (data.version !== 1 || !['customers', 'vehicles', 'jobs', 'invoices', 'parts', 'movements', 'appointments', 'scans'].every(key => Array.isArray(data[key as keyof Workspace]))) throw new Error('Invalid saved workspace');
    if (![data.customers, data.vehicles, data.jobs, data.invoices, data.parts, data.movements, data.appointments, data.scans].every(list => hasUniqueIds(list))) throw new Error('Invalid record identity');
    if (!data.vehicles.length || !data.jobs.length || !data.customers.length) throw new Error('Missing demonstration records');
    if (![data.nextJobNumber, data.nextInvoiceNumber].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid numbering');
    for (const customer of data.customers) {
      if ((customer.name !== null && typeof customer.name !== 'string') || typeof customer.number !== 'string') throw new Error('Invalid customer');
    }
    for (const vehicle of data.vehicles) {
      if (typeof vehicle.model !== 'string' || !Number.isInteger(vehicle.year) || vehicle.year < 2013 || vehicle.year > 2027 || !data.customers.some(c => c.id === vehicle.customerId)) throw new Error('Invalid vehicle');
    }
    for (const job of data.jobs) {
      if (!['inspection', 'working', 'ready', 'closed'].includes(job.status) || !data.vehicles.some(v => v.id === job.vehicleId) || typeof job.reference !== 'string' || !Number.isSafeInteger(job.technician) || typeof job.notes !== 'string' || typeof job.complaint !== 'string' || !validKey(job.complaintKey) || !validLines(job.lines, data)) throw new Error('Invalid job');
      calculateInvoiceTotals(job.lines);
    }
    for (const invoice of data.invoices) {
      if (!data.jobs.some(j => j.id === invoice.jobId) || typeof invoice.reference !== 'string' || !validDate(invoice.issuedAt) || !validLines(invoice.lines, data) || !Array.isArray(invoice.payments) || !hasUniqueIds(invoice.payments) || !invoice.payments.every(payment => validDate(payment.recordedAt))) throw new Error('Invalid invoice');
      calculateInvoiceTotals(invoice.lines, invoice.payments);
    }
    for (const part of data.parts) {
      if (!['partCabin', 'partWiper', 'partKit'].includes(part.nameKey) || typeof part.sku !== 'string' || !Number.isSafeInteger(part.unitPriceCents) || part.unitPriceCents < 0 || !Number.isSafeInteger(part.minimum) || part.minimum < 0) throw new Error('Invalid part');
      availableQuantity(data, part);
    }
    for (const movement of data.movements) {
      if (!data.parts.some(part => part.id === movement.partId) || (movement.jobId !== null && !data.jobs.some(job => job.id === movement.jobId)) || !validDate(movement.recordedAt)) throw new Error('Invalid stock movement');
    }
    for (const appointment of data.appointments) {
      if (!data.vehicles.some(v => v.id === appointment.vehicleId) || !/^\d{4}-\d{2}-\d{2}$/.test(appointment.date) || !validDate(appointment.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(appointment.time) || typeof appointment.service !== 'string' || !validKey(appointment.serviceKey) || !['booked', 'checkedIn', 'cancelled'].includes(appointment.status) || (appointment.jobId !== null && !data.jobs.some(job => job.id === appointment.jobId && job.vehicleId === appointment.vehicleId))) throw new Error('Invalid appointment');
    }
    for (const scan of data.scans) {
      const result = scan.raw;
      if (!data.jobs.some(job => job.id === scan.jobId) || result?.source !== 'simulation' || result.scope !== 'standard-obd-demo' || typeof result.id !== 'string' || !validDate(result.capturedAt) || typeof result.disclaimer !== 'string' || !result.vehicle || typeof result.vehicle.id !== 'string' || typeof result.vehicle.displayName !== 'string' || !Number.isSafeInteger(result.vehicle.modelYear) || result.vehicle.vin !== null || !Array.isArray(result.faults) || !result.faults.every(fault => fault && typeof fault.code === 'string' && typeof fault.description === 'string' && ['stored', 'pending'].includes(fault.status)) || !Array.isArray(result.readings) || !hasUniqueIds(result.readings) || !result.readings.every(reading => typeof reading.label === 'string' && typeof reading.unit === 'string' && typeof reading.value === 'number' && Number.isFinite(reading.value))) throw new Error('Invalid scan');
    }
    return { data, storageAvailable: true, recovered: false };
  } catch {
    return { data: createWorkspace(), storageAvailable: true, recovered: true };
  }
}

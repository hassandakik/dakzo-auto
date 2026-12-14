/** Persistent workshop API contracts. Currency is always USD and amounts are integer cents. */
export type WorkshopRole = 'owner' | 'manager' | 'technician' | 'viewer';
export type WorkshopJobStatus = 'inspection' | 'working' | 'ready' | 'closed' | 'cancelled';
export type WorkshopAppointmentStatus = 'booked' | 'checked_in' | 'cancelled';
export type WorkshopEstimateStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'void';
export type WorkshopInvoiceStatus = 'draft' | 'issued' | 'void';
export type WorkshopPaymentMethod = 'cash' | 'card' | 'bank' | 'other';
export type WorkshopEntity = 'customers' | 'vehicles' | 'jobs' | 'appointments' | 'parts' | 'stock-movements' | 'estimates' | 'invoices' | 'payments' | 'payment-reversals';

export type WorkshopRecord = { id: string; version: number; createdAt: string; updatedAt: string };
export type WorkshopCustomer = WorkshopRecord & { displayName: string; email: string | null; phone: string | null; notes: string; archivedAt: string | null };
export type WorkshopVehicle = WorkshopRecord & { customerId: string; make: string; model: string; modelYear: number; vin: string | null; registrationNumber: string | null; notes: string; archivedAt: string | null };
export type WorkshopJob = WorkshopRecord & { vehicleId: string; reference: string; status: WorkshopJobStatus; assignedUserId: string | null; complaint: string; notes: string };
export type WorkshopAppointment = WorkshopRecord & { vehicleId: string; jobId: string | null; startsAt: string; endsAt: string; service: string; status: WorkshopAppointmentStatus };
export type WorkshopPart = WorkshopRecord & { sku: string; name: string; unitPriceCents: number; minimumQuantity: number; quantity: number; currency: 'USD'; archivedAt: string | null };
export type WorkshopStockMovement = { id: string; partId: string; jobId: string | null; delta: number; reason: string; reversesId: string | null; reversedById: string | null; recordedBy: string | null; recordedAt: string };
export type WorkshopDocumentLine = { id: string; partId: string | null; description: string; quantity: number; unitPriceCents: number; position: number };
export type WorkshopLineInput = { partId?: string | null; description: string; quantity: number; unitPriceCents: number };
export type WorkshopEstimate = WorkshopRecord & { jobId: string; reference: string; status: WorkshopEstimateStatus; currency: 'USD'; totalCents: number; lines: WorkshopDocumentLine[]; convertedInvoiceId: string | null; voidReason: string };
export type WorkshopCustomerSnapshot = { id: string; displayName: string; email: string | null; phone: string | null };
export type WorkshopVehicleSnapshot = { id: string; make: string; model: string; modelYear: number; vin: string | null; registrationNumber: string | null };
export type WorkshopInvoice = WorkshopRecord & { jobId: string; estimateId: string | null; reference: string; status: WorkshopInvoiceStatus; currency: 'USD'; totalCents: number; paidCents: number; balanceCents: number; lines: WorkshopDocumentLine[]; customerSnapshot: WorkshopCustomerSnapshot | null; vehicleSnapshot: WorkshopVehicleSnapshot | null; issuedAt: string | null; voidedAt: string | null; voidReason: string };
export type WorkshopPayment = { id: string; invoiceId: string; amountCents: number; currency: 'USD'; method: WorkshopPaymentMethod; reference: string; recordedBy: string | null; recordedAt: string; reversalId: string | null };
export type WorkshopPaymentReversal = { id: string; paymentId: string; invoiceId: string; amountCents: number; reason: string; recordedBy: string | null; recordedAt: string };
export type WorkshopAssignee = { userId: string; displayName: string; role: WorkshopRole };
export type WorkshopEvent = { id: string; actorUserId: string | null; actorName: string | null; action: string; entityType: WorkshopEntity; entityId: string; details: Record<string, unknown>; createdAt: string };
export type WorkshopHistoryPage = { events: WorkshopEvent[]; nextCursor: string | null };

export type WorkshopSnapshot = {
  garageId: string;
  role: WorkshopRole;
  permissions: string[];
  capturedAt: string;
  customers: WorkshopCustomer[];
  vehicles: WorkshopVehicle[];
  jobs: WorkshopJob[];
  appointments: WorkshopAppointment[];
  parts: WorkshopPart[];
  stockMovements: WorkshopStockMovement[];
  assignees: WorkshopAssignee[];
  /** null means the current role cannot read financial documents. */
  finance: null | { estimates: WorkshopEstimate[]; invoices: WorkshopInvoice[]; payments: WorkshopPayment[]; paymentReversals: WorkshopPaymentReversal[] };
  history: WorkshopHistoryPage;
};

/** Retain operationId when retrying an identical mutation. A changed request needs a new ID. */
export type WorkshopOperation = { operationId: string };
export type WorkshopVersionedOperation = WorkshopOperation & { version: number };
export type WorkshopMutationResult = { id: string; entity: WorkshopEntity; version?: number; replayed: boolean };
export type WorkshopCustomerInput = { displayName: string; email?: string | null; phone?: string | null; notes?: string };
export type WorkshopVehicleInput = { customerId: string; make: string; model: string; modelYear: number; vin?: string | null; registrationNumber?: string | null; notes?: string };
export type WorkshopJobInput = { vehicleId: string; assignedUserId?: string | null; complaint?: string; notes?: string };
export type WorkshopAppointmentInput = { vehicleId: string; jobId?: string | null; startsAt: string; endsAt: string; service?: string };
export type WorkshopPartInput = { sku: string; name: string; unitPriceCents: number; minimumQuantity?: number };

/*
Base: /api/v1/garages/:garageId/workshop. GET base returns WorkshopSnapshot.
GET /history?cursor=... returns WorkshopHistoryPage; optionally entityType and entityId.
All writes require the existing session cookie and X-CSRF-Token.

POST /customers  WorkshopOperation & WorkshopCustomerInput
PATCH /customers/:id  WorkshopVersionedOperation & Partial<WorkshopCustomerInput>
POST /customers/:id/archive  WorkshopVersionedOperation & { archived: boolean }
Vehicles and parts use the same create/edit/archive forms with their input types.

POST /jobs  WorkshopOperation & WorkshopJobInput
PATCH /jobs/:id  WorkshopVersionedOperation & Partial<WorkshopJobInput> & { status?: WorkshopJobStatus; reason?: string }
POST /appointments  WorkshopOperation & WorkshopAppointmentInput
PATCH /appointments/:id  WorkshopVersionedOperation & Partial<WorkshopAppointmentInput> & { status?: WorkshopAppointmentStatus }
POST /appointments/:id/check-in  WorkshopVersionedOperation (creates/uses a linked job)

POST /stock-movements  WorkshopOperation & { partId: string; jobId?: string | null; delta: number; reason: string }
POST /stock-movements/:id/reverse  WorkshopOperation & { reason: string }
Negative movements must name an active job. Positive movements without a job receive stock.
Returns/corrections reverse a complete existing movement. A corrected quantity is a new movement.
Billing does not move stock; stock is recorded through these movement routes.

POST /estimates  WorkshopOperation & { jobId: string; lines: WorkshopLineInput[] }
PATCH /estimates/:id  WorkshopVersionedOperation & { lines: WorkshopLineInput[] }
POST /estimates/:id/status  WorkshopVersionedOperation & { status: WorkshopEstimateStatus; reason?: string }
POST /estimates/:id/convert  WorkshopVersionedOperation (accepted estimate -> draft invoice once)

POST /invoices  WorkshopOperation & { jobId: string; lines: WorkshopLineInput[] }
PATCH /invoices/:id  WorkshopVersionedOperation & { lines: WorkshopLineInput[] }
POST /invoices/:id/issue  WorkshopVersionedOperation
POST /invoices/:id/void  WorkshopVersionedOperation & { reason: string }
POST /invoices/:id/payments  WorkshopOperation & { amountCents: number; method?: WorkshopPaymentMethod; reference?: string }
POST /payments/:id/reverse  WorkshopOperation & { reason: string }

An issued invoice is immutable except voiding after all payments are reversed. A closed job must
be explicitly reopened to ready by an owner/manager before financial or stock corrections.
Cancelled jobs may reopen to inspection with a reason. Cancel appointments with only status,
version and operationId, preserving their booking details even if a linked job is no longer active.
Closing/cancelling/reopening jobs is owner/manager-only. Technicians may update work and notes.
*/

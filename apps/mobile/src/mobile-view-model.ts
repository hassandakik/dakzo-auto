import type { WorkshopSnapshot } from '@dakzo/core';
import type { DraftEntity, DraftValues, LocalDraft } from './storage/types.ts';
import { MobileApiError } from './errors.ts';

export type RecordRow = {
  id: string; version: number | null; values: DraftValues;
  draft: LocalDraft | null; archived: boolean; server: boolean;
};
export type ConflictReview = Readonly<{ id: string; version: number; values: Readonly<Record<string, unknown>> }>;

/** The version and server values are captured together when review is opened. */
export function captureConflictReview(snapshot: WorkshopSnapshot | null, entity: DraftEntity, recordId: string | undefined): ConflictReview | null {
  const record = snapshot?.[entity].find(item => item.id === recordId);
  return record ? Object.freeze({ id: record.id, version: record.version, values: Object.freeze({ ...record }) }) : null;
}

export function reviewedConflictVersion(snapshot: WorkshopSnapshot | null, entity: DraftEntity, review: ConflictReview | null | undefined): number {
  const current = snapshot?.[entity].find(item => item.id === review?.id);
  if (!review || !current) throw new MobileApiError('refresh_before_review');
  if (current.version !== review.version) throw new MobileApiError('version_conflict');
  return review.version;
}

/** The projection is a labelled device view. It never changes a committed snapshot. */
export function projectRecords(snapshot: WorkshopSnapshot | null, drafts: LocalDraft[], entity: DraftEntity): RecordRow[] {
  const rows: RecordRow[] = (snapshot?.[entity] ?? []).map(record => ({
    id: record.id, version: record.version, values: { ...record } as unknown as DraftValues,
    draft: null, archived: 'archivedAt' in record && record.archivedAt !== null, server: true,
  }));
  for (const draft of drafts.filter(item => item.entity === entity && !item.accessBlocked)) {
    const id = draft.kind === 'create' ? draft.result?.id ?? draft.localId! : draft.recordId!;
    const row = rows.find(item => item.id === id);
    if (draft.state === 'applied' && row && (draft.kind === 'create' || !draft.result?.version || row.version! >= draft.result.version)) continue;
    if (row) { row.values = { ...row.values, ...draft.values }; row.draft = draft; if (draft.state === 'applied' && draft.result?.version) row.version = draft.result.version; }
    else if (draft.kind === 'create') rows.push({ id, version: draft.result?.version ?? null, values: { ...draft.values }, draft, archived: false, server: draft.state === 'applied' });
  }
  return rows;
}

export function recordLabel(entity: DraftEntity, values: DraftValues): string {
  if (entity === 'customers') return String(values.displayName ?? '');
  if (entity === 'vehicles') return [values.make, values.model, values.modelYear].filter(Boolean).join(' ');
  if (entity === 'jobs') return String(values.reference ?? values.complaint ?? '');
  return String(values.service ?? '');
}

export function relatedLabel(rows: RecordRow[], drafts: LocalDraft[], reference: unknown, entity: DraftEntity): string {
  const resolved = drafts.find(draft => draft.localId === reference)?.result?.id ?? reference;
  const row = rows.find(item => item.id === resolved);
  return row ? recordLabel(entity, row.values) : '';
}

export function localDateInput(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Rejects invalid calendar dates and DST gaps rather than normalizing the user's entry. */
export function localDateToIso(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) throw new MobileApiError('invalid_date');
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (year < 1886 || year > 2100 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) throw new MobileApiError('invalid_date');
  return date.toISOString();
}

export function valuesForForm(entity: DraftEntity, input: Record<string, string>, kind: 'create' | 'update', technician = false): DraftValues {
  const optional = (field: string) => input[field]?.trim() || null;
  if (entity === 'customers') return { displayName: input.displayName?.trim() ?? '', email: optional('email'), phone: optional('phone'), notes: input.notes ?? '' };
  if (entity === 'vehicles') return { customerId: input.customerId ?? '', make: input.make?.trim() ?? '', model: input.model?.trim() ?? '', modelYear: Number(input.modelYear), vin: optional('vin')?.toUpperCase() ?? null, registrationNumber: optional('registrationNumber'), notes: input.notes ?? '' };
  if (entity === 'jobs') return { ...(technician && kind === 'update' ? {} : { vehicleId: input.vehicleId ?? '', assignedUserId: optional('assignedUserId') }), complaint: input.complaint ?? '', notes: input.notes ?? '', ...(kind === 'update' ? { status: input.status ?? 'inspection' } : {}) };
  return { vehicleId: input.vehicleId ?? '', jobId: optional('jobId'), startsAt: localDateToIso(input.startsAt ?? ''), endsAt: localDateToIso(input.endsAt ?? ''), service: input.service ?? '' };
}

import type { DiagnosticSession, WorkshopSnapshot } from '@dakzo/core';

export type ServiceTimelineEntry =
  | { kind: 'scan'; id: string; timestamp: string; record: DiagnosticSession }
  | { kind: 'job'; id: string; timestamp: string; record: WorkshopSnapshot['jobs'][number] }
  | { kind: 'appointment'; id: string; timestamp: string; record: WorkshopSnapshot['appointments'][number] };

/** Use the authorized garage snapshot plus only validated, scoped, saved scan pages. */
export function vehicleServiceTimeline(data: Pick<WorkshopSnapshot, 'garageId' | 'jobs' | 'appointments' | 'permissions'>, vehicleId: string, scans: readonly DiagnosticSession[]): ServiceTimelineEntry[] {
  if (!vehicleId) return [];
  const entries: ServiceTimelineEntry[] = [];
  if (data.permissions.includes('jobs:read')) for (const record of data.jobs) {
    if (record.vehicleId === vehicleId) entries.push({ kind: 'job', id: record.id, timestamp: record.createdAt, record });
  }
  if (data.permissions.includes('appointments:read')) for (const record of data.appointments) {
    if (record.vehicleId === vehicleId) entries.push({ kind: 'appointment', id: record.id, timestamp: record.startsAt, record });
  }
  if (data.permissions.includes('diagnostics:read')) for (const record of scans) {
    if (record.garageId === data.garageId && record.vehicleId === vehicleId) entries.push({ kind: 'scan', id: record.id, timestamp: record.capture.startedAt, record });
  }
  return entries.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp) || a.kind.localeCompare(b.kind, 'en') || a.id.localeCompare(b.id, 'en'));
}

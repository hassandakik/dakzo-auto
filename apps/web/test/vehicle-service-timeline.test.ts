import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiagnosticSession, WorkshopSnapshot } from '@dakzo/core';
import { vehicleServiceTimeline } from '../src/vehicle-service-timeline.ts';
import { capture } from '../../../packages/core/tests/obd-fixtures.ts';

test('timeline orders persisted sources and never includes other vehicles, garages or revoked categories', () => {
  const c = capture();
  const vehicleId = c.vehicle.id, timestamp = c.startedAt, garageId = 'garage';
  const scan: DiagnosticSession = { id: c.id, garageId, vehicleId, jobId: null, capturedBy: 'actor', capturedByName: 'Technician', receivedAt: timestamp, capture: c };
  const job = { id: 'j1', reference: 'JOB-1', vehicleId, createdAt: '2026-12-13T08:00:00Z', updatedAt: timestamp, status: 'inspection' as const, notes: '', complaint: '', version: 1, assignedUserId: null };
  const appointment = { id: 'a1', vehicleId, startsAt: '2026-12-15T08:00:00Z', endsAt: '2026-12-15T09:00:00Z', service: 'Inspection', jobId: job.id, status: 'booked' as const, createdAt: timestamp, updatedAt: timestamp, version: 1 };
  const snapshot: Pick<WorkshopSnapshot,'garageId' | 'jobs' | 'appointments' | 'permissions'> = { garageId, jobs: [job, { ...job, id: 'foreign', vehicleId: 'other' }], appointments: [appointment], permissions: ['jobs:read','appointments:read','diagnostics:read'] };
  const scans = [scan, { ...scan, id: 'foreign', garageId: 'other' }];
  assert.deepEqual(vehicleServiceTimeline(snapshot, vehicleId, scans).map(row => [row.kind, row.id]), [['appointment','a1'],['scan',scan.id],['job','j1']]);
  assert.deepEqual(vehicleServiceTimeline({ ...snapshot, permissions: ['jobs:read'] }, vehicleId, scans).map(row => row.id), ['j1']);
  assert.deepEqual(vehicleServiceTimeline(snapshot, '', scans), []);
});

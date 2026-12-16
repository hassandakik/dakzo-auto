import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnosticText, getObdPidDefinition } from '@dakzo/core';
import type { DiagnosticSession } from '@dakzo/core';
import { diagnosticReport, reportLabels } from '../src/diagnostic-report.ts';
import { capture, fixtureVin, query } from '../../../packages/core/tests/obd-fixtures.ts';

test('fixture report localizes labels, preserves decoded measurements and omits identifiers and raw frames', () => {
  const original = capture([query('010C', [0x41, 0x0c, 0x1a, 0xf8])]);
  const input: DiagnosticSession = { id: original.id, vehicleId: original.vehicle.id, jobId: null, garageId: 'synthetic-private-garage', capturedBy: 'private-user-id', capturedByName: 'Private name', receivedAt: original.startedAt, capture: { ...original, vehicle: { ...original.vehicle, vin: fixtureVin } } };
  for (const locale of ['en', 'fr', 'ar'] as const) {
    const output = diagnosticReport(input, locale);
    assert.ok(reportLabels[locale].save.length > 0);
    assert.ok(output.includes(diagnosticText(locale, 'fixtureHelp')));
    assert.ok(output.includes(getObdPidDefinition('0C').label[locale]));
    assert.ok(output.includes('rpm'));
    for (const raw of [input.id, input.vehicleId, input.garageId, input.capturedBy, input.capturedByName, fixtureVin, original.queries[0]!.lines[0]!]) assert.ok(!output.includes(raw));
  }
});

test('before and after compares only reported fault groups for the same vehicle and provenance', async () => {
  const { compareDiagnostics } = await import('../src/diagnostic-report.ts');
  const old = capture([query('03', [0x43, 1, 4, 0x20])]);
  const next = { ...capture([query('03', [0x43, 0])]), id: '99999999-9999-4999-8999-999999999999', startedAt: '2026-12-15T08:00:00.000Z' };
  const session = (c: typeof old): DiagnosticSession => ({ id: c.id, capture: c, vehicleId: c.vehicle.id, jobId: null, garageId: 'garage', capturedBy: 'actor', capturedByName: 'Technician', receivedAt: c.startedAt });
  const result = compareDiagnostics(session(old), session(next));
  assert.deepEqual(result?.changes, [{ ecuId: '7E8', status: 'stored', before: ['P0420'], after: [] }]);
  assert.ok(result?.unavailable);
  assert.equal(compareDiagnostics(session(old), { ...session(next), garageId: 'elsewhere' }), null);
  assert.equal(compareDiagnostics(session(old), { ...session(next), vehicleId: 'other-car' }), null);
  assert.equal(compareDiagnostics(session(old), session({ ...next, source: 'live' })), null);
  assert.equal(compareDiagnostics(session(old), session({ ...next, queries: [] })), null);
  assert.equal(compareDiagnostics(session(next), session(old)), null);
});

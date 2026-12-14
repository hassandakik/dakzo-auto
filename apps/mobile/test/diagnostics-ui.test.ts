import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeObdQuery, getObdFaultDefinition } from '@dakzo/core';
import type { LocalDiagnostic, ObdCapture } from '@dakzo/core';
import type { DiagnosticUiState } from '../src/diagnostics/contracts.ts';
import { diagnosticDate, diagnosticDisplayText, diagnosticFaultGroups, diagnosticNumber, diagnosticsUi } from '../src/diagnostics/diagnostics-ui.ts';
import { DIAGNOSTIC_TEXT_KEYS, diagnosticIssueKey, diagnosticProtocolText, diagnosticText } from '../src/diagnostics/diagnostics-i18n.ts';
import { canFrames, capture, query } from '../../../packages/core/tests/obd-fixtures.ts';

const garageId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const jobId = '55555555-5555-4555-8555-555555555555';
function record(input: ObdCapture = capture()): LocalDiagnostic {
  return { garageId, capturedBy: userId, capture: { ...input, source: 'vehicle' }, uploadState: 'local', operationId: '66666666-6666-4666-8666-666666666666', errorCode: null, serverSession: null };
}
function state(): DiagnosticUiState {
  const saved = record();
  return { phase: 'idle', vehicles: [saved.capture.vehicle], jobs: [{ id: jobId, vehicleId: saved.capture.vehicle.id, reference: 'JOB-TEST' }], vehicleId: saved.capture.vehicle.id, jobId: null, protocol: 'can11-500', records: [saved], selectedRecordId: saved.capture.id, activeCapture: null, currentRequest: null, issue: null, readAccess: true, runAccess: true, adapterReady: true, offline: false };
}

test('a viewer can read and refresh observations without capture or upload authority', () => {
  const viewer = diagnosticsUi({ ...state(), runAccess: false });
  assert.equal(viewer.canSelect, true); assert.equal(viewer.canRefresh, true);
  assert.equal(viewer.canCapture, false); assert.equal(viewer.canUpload, false);
  const revoked = diagnosticsUi({ ...state(), readAccess: false });
  assert.equal(revoked.canSelect, false); assert.equal(revoked.canRefresh, false);
  assert.equal(revoked.canCapture, false); assert.equal(revoked.canUpload, false);
});

test('offline capture remains available while shared operations wait for connectivity', () => {
  const offline = diagnosticsUi({ ...state(), offline: true });
  assert.equal(offline.canCapture, true); assert.equal(offline.canReload, true);
  assert.equal(offline.canUpload, false); assert.equal(offline.canRefresh, false);
  assert.equal(diagnosticsUi({ ...state(), adapterReady: false }).canCapture, false);
  assert.equal(diagnosticsUi({ ...state(), vehicleId: null }).canCapture, false);
  assert.equal(diagnosticsUi({ ...state(), vehicleId: garageId }).canCapture, false);
});

test('a mismatched job blocks capture and only matching vehicle jobs are offered', () => {
  const input = state(); input.jobs.push({ id: userId, vehicleId: garageId, reference: 'OTHER' });
  assert.deepEqual(diagnosticsUi(input).jobs.map(job => job.id), [jobId]);
  assert.equal(diagnosticsUi({ ...input, jobId }).canCapture, true);
  assert.equal(diagnosticsUi({ ...input, jobId: userId }).canCapture, false);
  const filtered = diagnosticsUi({ ...input, vehicleId: garageId });
  assert.equal(filtered.records.length, 0); assert.equal(filtered.record, null);
});

test('active operations cannot overlap and cancellation remains explicit', () => {
  for (const phase of ['loading', 'running', 'uploading'] as const) {
    const ui = diagnosticsUi({ ...state(), phase });
    assert.equal(ui.canCapture, false, phase); assert.equal(ui.canUpload, false, phase);
    assert.equal(ui.canRefresh, false, phase); assert.equal(ui.canSelect, false, phase);
    assert.equal(ui.canCancel, phase === 'running', phase);
  }
  assert.equal(diagnosticsUi(state()).canCancel, false);
});

test('only saved terminal vehicle observations are offered for explicit upload', () => {
  for (const uploadState of ['local', 'uncertain', 'rejected'] as const) {
    const input = state(); input.records[0]!.uploadState = uploadState;
    assert.equal(diagnosticsUi(input).canUpload, true, uploadState);
  }
  for (const uploadState of ['sending', 'sent'] as const) {
    const input = state(); input.records[0]!.uploadState = uploadState;
    assert.equal(diagnosticsUi(input).canUpload, false, uploadState);
  }
  const fixture = state(); fixture.records[0]!.capture.source = 'fixture';
  assert.equal(diagnosticsUi(fixture).canUpload, false);
  const running = state(); running.records[0]!.capture.outcome = 'running';
  assert.equal(diagnosticsUi(running).canUpload, false);
});

test('fault presentation distinguishes valid zero, no data, negative, pending and unqueried per ECU', () => {
  const stored = query('03', [0x43, 0]); stored.lines.push(...canFrames([0x7f, 3, 0x11], '7E9'));
  const input = capture([stored, { request: '07', capturedAt: stored.capturedAt, lines: ['NO DATA'] }, query('0A', [0x7f, 10, 0x78], '7E9')]);
  const first = diagnosticFaultGroups(input, '7E8', decodeObdQuery);
  assert.deepEqual(first.map(group => [group.status, group.state, group.codes]), [['stored', 'reported', []], ['pending', 'noData', []], ['permanent', 'noEcuResponse', []]]);
  const second = diagnosticFaultGroups(input, '7E9', decodeObdQuery);
  assert.equal(second[0]!.state, 'negativeResponse'); assert.equal(second[2]!.state, 'responsePending');
  assert.ok(diagnosticFaultGroups(capture([]), '7E8', decodeObdQuery).every(group => group.state === 'notRequested'));
  assert.equal(diagnosticFaultGroups(capture([{ request: '03', capturedAt: stored.capturedAt, lines: ['malformed'] }]), '7E8', decodeObdQuery)[0]!.state, 'invalidResponse');
});

test('a malformed ECU does not erase another ECU’s valid faults and unknown definitions stay unknown', () => {
  const stored = query('03', [0x43, 1, 0x12, 0x34]);
  stored.lines.push(...canFrames([0x43, 2, 1, 1], '7E9'));
  const valid = diagnosticFaultGroups(capture([stored]), '7E8', decodeObdQuery)[0]!;
  assert.equal(valid.state, 'reported'); assert.deepEqual(valid.codes, ['P1234']);
  assert.equal(getObdFaultDefinition('P1234'), null);
  assert.equal(diagnosticFaultGroups(capture([stored]), '7E9', decodeObdQuery)[0]!.state, 'invalidResponse');
});

test('all diagnostic copy is localized and unknown native errors never enter display text', () => {
  for (const locale of ['en', 'fr', 'ar'] as const) for (const key of DIAGNOSTIC_TEXT_KEYS) assert.ok(diagnosticText(locale, key).trim().length > 0, locale + ':' + key);
  assert.notEqual(diagnosticText('en', 'unknownCode'), diagnosticText('fr', 'unknownCode'));
  assert.match(diagnosticText('ar', 'physicalPending'), /[\u0600-\u06ff]/);
  assert.equal(diagnosticIssueKey('native stack trace / credential / secret'), 'errorUnknown');
  assert.equal(diagnosticIssueKey('fixture_not_allowed'), 'errorFixture');
  assert.equal(diagnosticText('en', diagnosticIssueKey('native stack trace')).includes('stack'), false);
  assert.ok(diagnosticProtocolText('fr', 'can29-250').includes('250'));
});

test('display formatting strips controls, bounds hostile labels and preserves real zero values', () => {
  assert.equal(diagnosticDisplayText('\u202EOBD\nTest\u2069'), 'OBDTest');
  assert.equal(diagnosticDisplayText('a'.repeat(300)).length, 160);
  assert.equal(diagnosticDisplayText(''), '—');
  assert.equal(diagnosticNumber(0, 'en'), '0');
  assert.equal(diagnosticNumber(NaN, 'en'), '—');
  assert.equal(diagnosticDate('not a date', 'ar'), '—');
});

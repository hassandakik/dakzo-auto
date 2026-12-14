import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateObdCapture, ObdCaptureValidationError } from '../src/obd-validation.ts';
import { canFrames, capture, query } from './obd-fixtures.ts';
import type { ObdCapture, ObdRequest } from '../src/obd-contracts.ts';

describe('diagnostic capture validation', () => {
  it('returns detached canonical fields, UUIDs, timestamps, VIN and adapter identity', () => {
    const input = capture();
    input.id = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    input.vehicle.make = '  Fixture  '; input.vehicle.vin = 'dakz0aut0test0001';
    input.startedAt = '2026-12-14T10:00:00+02:00'; input.endedAt = '2026-12-14T10:00:02+02:00';
    input.queries[0]!.capturedAt = '2026-12-14T10:00:01+02:00'; input.queries[0]!.lines[0] = `  ${input.queries[0]!.lines[0]}  `;
    input.adapter.manufacturer = 'obd solutions llc';
    const valid = validateObdCapture(input);
    assert.equal(valid.id, input.id.toLowerCase()); assert.equal(valid.vehicle.make, 'Fixture'); assert.equal(valid.vehicle.vin, 'DAKZ0AUT0TEST0001');
    assert.equal(valid.startedAt, '2026-12-14T08:00:00.000Z'); assert.equal(valid.adapter.manufacturer, 'OBD Solutions, LLC');
    assert.notEqual(valid, input); assert.notEqual(valid.vehicle, input.vehicle); assert.notEqual(valid.queries, input.queries); assert.notEqual(valid.queries[0]?.lines, input.queries[0]?.lines);
    input.queries[0]!.lines[0] = 'CHANGED'; input.vehicle.make = 'Changed';
    assert.notEqual(valid.queries[0]?.lines[0], 'CHANGED'); assert.equal(valid.vehicle.make, 'Fixture');
    assert.deepEqual(validateObdCapture(JSON.parse(JSON.stringify(valid))), valid);
  });

  it('rejects unknown keys and supplied qualification claims at every level', () => {
    const valid = capture();
    for (const value of [
      { ...valid, qualified: true }, { ...valid, physicalQualification: 'verified' },
      { ...valid, vehicle: { ...valid.vehicle, compatible: true } },
      { ...valid, adapter: { ...valid.adapter, authenticated: true } },
      { ...valid, queries: [{ ...valid.queries[0], decoded: { codes: [] } }] },
      { ...valid, queries: [{ ...valid.queries[0], qualification: 'verified' }] },
      { ...valid, protocol: 'uds-can' }, { ...valid, profile: 'all-makes-v1' }, { ...valid, schemaVersion: 2 },
      { ...valid, source: 'simulation' }, { ...valid, issue: 'verified' }, { ...valid, outcome: 'healthy' },
    ]) assert.throws(() => validateObdCapture(value), ObdCaptureValidationError);
    const inherited = Object.assign(Object.create({ qualified: true }), valid);
    assert.throws(() => validateObdCapture(inherited), ObdCaptureValidationError);
    assert.throws(() => validateObdCapture({ ...valid, [Symbol('qualified')]: true }), ObdCaptureValidationError);
  });

  it('requires terminal captures by default and coherent running/end/issue states', () => {
    const running: ObdCapture = { ...capture(), outcome: 'running', endedAt: null, queries: [] };
    assert.throws(() => validateObdCapture(running), /outcome.running/);
    assert.equal(validateObdCapture(running, { allowRunning: true }).outcome, 'running');
    assert.throws(() => validateObdCapture({ ...running, endedAt: capture().endedAt }, { allowRunning: true }), /endedAt.outcome/);
    assert.throws(() => validateObdCapture({ ...running, issue: 'cancelled' }, { allowRunning: true }), /issue.outcome/);
    assert.throws(() => validateObdCapture({ ...capture(), endedAt: null }), /endedAt.outcome/);
    assert.throws(() => validateObdCapture({ ...capture(), issue: 'no_vehicle_response' }), /issue.outcome/);
    assert.equal(validateObdCapture({ ...capture(), outcome: 'failed', issue: 'no_vehicle_response', queries: [] }).issue, 'no_vehicle_response');
  });

  it('rejects calendar rollover, missing zones and timestamps outside their capture', () => {
    for (const invalid of ['2026-02-30T08:00:00Z', '2026-13-14T08:00:00Z', '2026-12-14T24:00:00Z', '2026-12-14T08:60:00Z', '2026-12-14T08:00:60Z', '2026-12-14T08:00:00', '2026-12-14', 'not a time', '2026-12-14T08:00:00+24:00']) assert.throws(() => validateObdCapture({ ...capture(), startedAt: invalid }), ObdCaptureValidationError);
    assert.throws(() => validateObdCapture({ ...capture(), endedAt: '2026-12-14T07:00:00.000Z' }), /endedAt.order/);
    const early = capture(); early.queries[0]!.capturedAt = '2026-12-14T07:59:59.999Z';
    assert.throws(() => validateObdCapture(early), /capturedAt.order/);
    const late = capture(); late.queries[0]!.capturedAt = '2026-12-14T08:00:02.001Z';
    assert.throws(() => validateObdCapture(late), /capturedAt.order/);
    const reversed = capture([query('0100', [0x41, 0, 0, 0, 0, 0]), query('03', [0x43, 0])]);
    reversed.queries[0]!.capturedAt = '2026-12-14T08:00:01.001Z';
    assert.throws(() => validateObdCapture(reversed), /capturedAt.order/);
  });

  it('restricts capture identifiers and verified adapter profile fields', () => {
    const base = capture();
    for (const value of [
      { ...base, id: '../other-capture' }, { ...base, jobId: '' },
      { ...base, vehicle: { ...base.vehicle, id: 'other', modelYear: 2019 } },
      { ...base, vehicle: { ...base.vehicle, modelYear: NaN } },
      { ...base, vehicle: { ...base.vehicle, vin: 'INVALID-VIN' } },
      { ...base, vehicle: { ...base.vehicle, make: 'bad\nvalue' } },
      { ...base, adapter: { ...base.adapter, model: 'ELM327 clone' } },
      { ...base, adapter: { ...base.adapter, chip: 'STN2120' } },
      { ...base, adapter: { ...base.adapter, manufacturer: 'Unknown' } },
      { ...base, adapter: { ...base.adapter, firmware: '5.10' } },
      { ...base, adapter: { ...base.adapter, elmCompatibility: 'ELM327\r04' } },
    ]) assert.throws(() => validateObdCapture(value), ObdCaptureValidationError);
  });

  it('accepts malformed received evidence but never executable or duplicate request identifiers', () => {
    const errorEvidence = { ...capture([{ request: '03', capturedAt: '2026-12-14T08:00:01.000Z', lines: ['CAN ERROR'] }]), outcome: 'failed' as const, issue: 'adapter_error' as const };
    assert.equal(validateObdCapture(errorEvidence).queries[0]?.lines[0], 'CAN ERROR');
    const base = capture();
    for (const request of ['04', '08', '2701', 'ATSH7E0', '03\r04', '010c', '020C01']) {
      assert.throws(() => validateObdCapture({ ...base, queries: [{ ...base.queries[0], request }] }), /request/);
    }
    assert.throws(() => validateObdCapture({ ...base, queries: [...base.queries, ...base.queries] }), /request/);
  });

  it('bounds query count, line count, individual lines and aggregate bytes', () => {
    const base = capture();
    assert.throws(() => validateObdCapture({ ...base, queries: Array(65).fill(base.queries[0]) }), /queries/);
    for (const lines of [[], Array(641).fill('NO DATA'), ['A'.repeat(161)], ['7E8\n04'], [' '], ['NO DÄTA'], Array(300).fill('A'.repeat(120))]) assert.throws(() => validateObdCapture({ ...base, queries: [{ ...base.queries[0], lines }] }), /lines/);
    const requests: ObdRequest[] = ['0100', '0101', '0104', '0105', '010B', '010C', '010D', '010F', '0110', '0111', '011F', '012F'];
    const queries = requests.map(request => ({ request, capturedAt: '2026-12-14T08:00:01.000Z', lines: Array(250).fill('A'.repeat(120)) }));
    assert.throws(() => validateObdCapture({ ...base, queries }), /capture.bytes/);
  });

  it('rejects sparse arrays, extra array properties and accessor payloads', () => {
    const base = capture();
    assert.throws(() => validateObdCapture({ ...base, queries: Array(1) }), ObdCaptureValidationError);
    assert.throws(() => validateObdCapture({ ...base, queries: [{ ...base.queries[0], lines: Array(1) }] }), ObdCaptureValidationError);
    assert.throws(() => validateObdCapture({ ...base, queries: Object.assign([...base.queries], { qualified: true }) }), ObdCaptureValidationError);
    const dangerous = { ...base };
    Object.defineProperty(dangerous, 'source', { enumerable: true, get() { throw new Error('Accessor must not run'); } });
    assert.throws(() => validateObdCapture(dangerous), ObdCaptureValidationError);
  });

  it('reserves room in running checkpoints for immutable interruption metadata', () => {
    const requests: ObdRequest[] = ['0100', '0101', '0104', '0105', '010B', '010C', '010D', '010F', '0110'];
    const terminal = capture(requests.map(request => ({ request, capturedAt: '2026-12-14T08:00:01.000Z', lines: ['A'] })));
    terminal.outcome = 'failed'; terminal.issue = 'invalid_response';
    const target = 256 * 1024 - 64;
    for (const item of terminal.queries) {
      while (JSON.stringify(terminal).length + 153 <= target && item.lines.reduce((sum, line) => sum + line.length + 1, 0) + 151 <= 32 * 1024) item.lines.push('A'.repeat(150));
    }
    const gap = target - JSON.stringify(terminal).length;
    terminal.queries[0]!.lines[0] += 'A'.repeat(gap);
    assert.equal(JSON.stringify(validateObdCapture(terminal)).length, target);
    const running: ObdCapture = { ...terminal, outcome: 'running', issue: null, endedAt: null };
    assert.throws(() => validateObdCapture(running, { allowRunning: true }), /capture.bytes/);
    terminal.queries[0]!.lines.pop();
    const accepted = validateObdCapture({ ...terminal, outcome: 'running', issue: null, endedAt: null }, { allowRunning: true });
    assert.equal(validateObdCapture({ ...accepted, outcome: 'interrupted', issue: 'process_interrupted', endedAt: terminal.endedAt }).outcome, 'interrupted');
  });

  it('complete requires initial support and successful recorded responses without inventing a full-profile guarantee', () => {
    const discovery = query('0100', [0x41, 0, 0, 0, 0, 0]);
    assert.equal(validateObdCapture(capture([discovery])).outcome, 'complete', 'A short historical capture can be complete without claiming every profile query ran.');
    for (const queries of [
      [], [query('010C', [0x41, 0x0c, 1, 0])],
      [{ ...discovery, lines: ['NO DATA'] }], [{ ...discovery, lines: ['malformed'] }],
      [discovery, { ...query('03', [0x43, 0]), lines: ['NO DATA'] }],
      [discovery, query('03', [0x7f, 3, 0x11])], [discovery, query('03', [0x7f, 3, 0x78])],
      [discovery, { ...query('03', [0x43, 0]), lines: [...canFrames([0x43, 0]), 'NO DATA'] }],
      [discovery, { ...query('03', [0x43, 0]), lines: [...canFrames([0x43, 0]), 'CAN ERROR'] }],
    ]) assert.throws(() => validateObdCapture(capture(queries)), /outcome.complete/);
  });

  it('complete rejects missing advertised PID and fault-service responders', () => {
    const discovery = query('0100', [0x41, 0, 0, 0x10, 0, 0]);
    discovery.lines.push(...canFrames([0x41, 0, 0, 0x10, 0, 0], '7E9'));
    assert.throws(() => validateObdCapture(capture([discovery, query('010C', [0x41, 0x0c, 1, 0])])), /outcome.complete.missing_ecu/);
    assert.throws(() => validateObdCapture(capture([discovery, query('03', [0x43, 0])])), /outcome.complete.missing_ecu/);
    const reading = query('010C', [0x41, 0x0c, 1, 0]); reading.lines.push(...canFrames([0x41, 0x0c, 2, 0], '7E9'));
    assert.equal(validateObdCapture(capture([discovery, reading])).outcome, 'complete');
    const unsupported = query('0100', [0x41, 0, 0, 0x10, 0, 0]); unsupported.lines.push(...canFrames([0x41, 0, 0, 0, 0, 0], '7E9'));
    assert.equal(validateObdCapture(capture([unsupported, query('010C', [0x41, 0x0c, 1, 0])])).outcome, 'complete');
  });

  it('complete freeze-frame readings require replies only from ECUs with a recorded trigger', () => {
    const discovery = query('0100', [0x41, 0, 0, 0, 0, 0]);
    const support = query('020000', [0x42, 0, 0, 0x40, 0x10, 0, 0]); support.lines.push(...canFrames([0x42, 0, 0, 0x40, 0x10, 0, 0], '7E9'));
    const trigger = query('020200', [0x42, 2, 0, 4, 0x20]); trigger.lines.push(...canFrames([0x42, 2, 0, 0, 0], '7E9'));
    assert.equal(validateObdCapture(capture([discovery, support, trigger, query('020C00', [0x42, 0x0c, 0, 1, 0])])).outcome, 'complete');
  });

  it('incomplete outcomes retain empty, no-data and malformed evidence for review', () => {
    for (const outcome of ['failed', 'partial', 'interrupted'] as const) for (const queries of [[], [{ ...query('03', [0x43, 0]), lines: ['NO DATA'] }], [{ ...query('03', [0x43, 0]), lines: ['malformed'] }]]) {
      const input = { ...capture(queries), outcome, issue: 'invalid_response' as const };
      assert.deepEqual(validateObdCapture(input).queries, input.queries);
    }
  });
});

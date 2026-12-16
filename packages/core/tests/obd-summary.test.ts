import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { summarizeObdCapture, getObdPidSupport } from '../src/obd-summary.ts';
import { getObdFaultDefinition, getObdPidDefinition, OBD_PID_CATALOG } from '../src/obd-catalog.ts';
import { canFrames, capture, fixtureVin, query, vinPayload } from './obd-fixtures.ts';

describe('per-ECU diagnostic summaries', () => {
  it('keeps valid empty, missing, negative and pending groups distinct from faults', () => {
    const stored = query('03', [0x43, 0]);
    stored.lines.push(...canFrames([0x7f, 3, 0x11], '7E9'));
    const summary = summarizeObdCapture(capture([
      stored, { request: '07', capturedAt: stored.capturedAt, lines: ['NO DATA'] }, query('0A', [0x7f, 10, 0x78], '7E9'),
    ]));
    assert.deepEqual(summary.ecus[0]?.faultGroups.map(group => [group.status, group.result, group.codes]), [['stored', 'ok', []], ['pending', 'unavailable', []], ['permanent', 'unavailable', []]]);
    assert.equal(summary.ecus[1]?.faultGroups[0]?.result, 'unavailable');
    assert.equal(summary.ecus[1]?.issues[1]?.pending, true);
    assert.equal(summary.queries[1]?.status, 'no_data'); assert.equal(summary.queries[2]?.pending, true); assert.equal(summary.faultCount, 0);
    assert.equal(summarizeObdCapture(capture()).ecus[0]?.faultGroups[0]?.result, 'not_requested');
  });

  it('preserves same code in different ECU/status groups and support boundaries', () => {
    const faults = query('03', [0x43, 1, 4, 0x20]); faults.lines.push(...canFrames([0x43, 1, 4, 0x20], '7E9'));
    const support = query('0100', [0x41, 0, 0x80, 0, 0, 0]); support.lines.push(...canFrames([0x41, 0, 0, 0, 0, 0], '7E9'));
    const summary = summarizeObdCapture(capture([support, faults, query('07', [0x47, 1, 4, 0x20])]));
    assert.equal(summary.faultCount, 3);
    assert.equal(getObdPidSupport(summary.ecus[0]!, '01', 1), 'supported'); assert.equal(getObdPidSupport(summary.ecus[1]!, '01', 1), 'unsupported');
    assert.equal(getObdPidSupport(summary.ecus[0]!, '01', 0x42), 'unknown'); assert.equal(getObdPidSupport(summary.ecus[0]!, '02', 1), 'unknown');
    assert.equal(summary.ecus[0]?.faults[1]?.status, 'pending'); assert.equal(summary.ecus[1]?.faults[0]?.status, 'stored');
  });

  it('shows freeze readings only after that ECU reported a nonzero triggering code', () => {
    const reading = query('020C00', [0x42, 0x0c, 0, 0x1a, 0xf8]);
    const absent = summarizeObdCapture(capture([query('020200', [0x42, 2, 0, 0, 0]), reading]));
    assert.equal(absent.ecus[0]?.freezeFrame.status, 'none'); assert.deepEqual(absent.ecus[0]?.freezeFrame.readings, []);
    const unavailable = summarizeObdCapture(capture([reading]));
    assert.equal(unavailable.ecus[0]?.freezeFrame.status, 'unavailable'); assert.equal(unavailable.readingCount, 0);
    const wrongOrder = summarizeObdCapture(capture([reading, query('020200', [0x42, 2, 0, 4, 0x20])]));
    assert.equal(wrongOrder.ecus[0]?.freezeFrame.readings.length, 0);
    const trigger = query('020200', [0x42, 2, 0, 4, 0x20]);
    const valid = summarizeObdCapture(capture([trigger, reading, query('010C', [0x41, 0x0c, 0, 0])]));
    assert.equal(valid.ecus[0]?.freezeFrame.triggerCode, 'P0420'); assert.equal(valid.ecus[0]?.freezeFrame.readings[0]?.value, 1726);
    assert.equal(valid.ecus[0]?.readings[0]?.value, 0); assert.equal(valid.readingCount, 2);
    const otherEcu = summarizeObdCapture(capture([trigger, query('020C00', [0x42, 0x0c, 0, 0x1a, 0xf8], '7E9')]));
    assert.deepEqual(otherEcu.ecus[1]?.freezeFrame.readings, []);
  });

  it('reports VIN agreement, mismatch and conflicting ECUs without changing vehicle records', () => {
    const input = capture([query('0902', vinPayload())]);
    assert.equal(summarizeObdCapture(input).vinAssociation.status, 'not_recorded');
    input.vehicle.vin = fixtureVin; assert.equal(summarizeObdCapture(input).vinAssociation.status, 'matches');
    input.vehicle.vin = 'DAKZ0AUT0TEST0002'; assert.equal(summarizeObdCapture(input).vinAssociation.status, 'mismatch');
    input.queries[0]!.lines.push(...canFrames(vinPayload('DAKZ0AUT0TEST0002'), '7E9'));
    const conflicting = summarizeObdCapture(input);
    assert.equal(conflicting.vinAssociation.status, 'conflicting'); assert.equal(conflicting.vinAssociation.reportedVins.length, 2);
    assert.equal(input.vehicle.vin, 'DAKZ0AUT0TEST0002'); assert.equal(summarizeObdCapture(capture()).vinAssociation.status, 'not_reported');
  });

  it('preserves fixture provenance and cannot claim vehicle qualification', () => {
    for (const source of ['fixture', 'vehicle'] as const) {
      const input = capture([query('010C', [0x41, 0x0c, 1, 0])]); input.source = source;
      const summary = summarizeObdCapture(input);
      assert.equal(summary.source, source); assert.equal(summary.scope, 'standard-emissions');
      assert.equal(summary.coverage.physicalQualification, 'unverified'); assert.equal(summary.coverage.qualifiedVehicleConfigurations, 0);
      assert.equal(summary.ecus[0]?.ecuId, '7E8'); assert.equal(Object.hasOwn(summary.ecus[0]!, 'moduleName'), false);
    }
  });

  it('attributes an absent supported PID response only to its expected ECU', () => {
    const support = query('0100', [0x41, 0, 0, 0x10, 0, 0]);
    support.lines.push(...canFrames([0x41, 0, 0, 0x10, 0, 0], '7E9'), ...canFrames([0x41, 0, 0, 0, 0, 0], '7EA'));
    const result = summarizeObdCapture(capture([support, query('010C', [0x41, 0x0c, 1, 0])]));
    assert.deepEqual(result.ecus[0]?.issues, []);
    assert.deepEqual(result.ecus[1]?.issues, [{ request: '010C', status: 'no_response', negativeCode: null, pending: false, issue: 'no_vehicle_response' }]);
    assert.deepEqual(result.ecus[2]?.issues, []);
  });

  it('never shows valid empty fault groups from globally contradictory evidence', () => {
    const invalid = query('03', [0x43, 0]); invalid.lines.push('NO DATA');
    const summary = summarizeObdCapture({ ...capture([invalid]), outcome: 'failed', issue: 'invalid_response' });
    assert.equal(summary.ecus[0]?.faultGroups[0]?.result, 'unavailable'); assert.equal(summary.ecus[0]?.issues[0]?.status, 'invalid_response');
  });
});

describe('reviewed localized OBD catalog', () => {
  it('provides independent readable English, French and Arabic labels for every implemented PID', () => {
    assert.equal(OBD_PID_CATALOG.length, 14);
    for (const entry of OBD_PID_CATALOG) for (const locale of ['en', 'fr', 'ar'] as const) assert.ok(getObdPidDefinition(entry.pid).label[locale].length > 0);
    assert.equal(getObdPidDefinition('42').unit, 'V');
    assert.throws(() => { (getObdPidDefinition('42').label as Record<string, string>).en = 'Corrupted'; }, TypeError);
  });

  it('returns short primary-sourced meanings and leaves uncatalogued codes undefined', () => {
    for (const code of ['P0133', 'P0171', 'P0300', 'P0420']) for (const locale of ['en', 'fr', 'ar'] as const) {
      const definition = getObdFaultDefinition(code, locale);
      assert.equal(definition?.code, code); assert.ok(definition?.title); assert.ok(definition?.guidance); assert.ok(definition?.sources[0]?.startsWith('https://'));
    }
    for (const code of ['P1234', 'U0100', 'UNKNOWN', '__proto__', 'constructor', 'p0420']) assert.equal(getObdFaultDefinition(code), null);
  });
});

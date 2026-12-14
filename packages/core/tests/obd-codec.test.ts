import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeObdQuery, isObdCommand, isObdRequest, OBD_QUERY_LIMITS } from '../src/obd-codec.ts';
import { canFrames, fixtureVin, vinPayload } from './obd-fixtures.ts';
import type { ObdRequest } from '../src/obd-contracts.ts';

describe('closed read-only OBD command profile', () => {
  it('permits only reviewed identifiers, with no raw string extension', () => {
    for (const request of ['0100', '0101', '010C', '015C', '020000', '022000', '024000', '020200', '020C00', '025C00', '03', '07', '0A', '0900', '0902']) assert.ok(isObdRequest(request));
    for (const command of ['STP33', 'STP34', 'STP35', 'STP36', 'STPR', 'STFA', 'STCAF0', 'STCSEGR0', 'ATH1', 'ATCAF1', 'ATSTFF']) assert.ok(isObdCommand(command));
    for (const value of ['04', '08', '1003', '2701', '2E1234', '3101', 'ATSP0', 'STP31', 'STP32', 'STPX', 'ATMA', 'ATSH7E0', '010C\r04', '010c', '020100', '020C01', '0160', '0904', '0100 1', '', null, 3, {}, ['03']]) {
      assert.equal(isObdRequest(value), false); assert.equal(isObdCommand(value), false);
    }
  });
});

describe('CAN ISO-TP and standard OBD decoding', () => {
  it('decodes reviewed numeric PIDs with precise scales and only MIL/count from status', () => {
    const cases: [ObdRequest, number[], number, string][] = [
      ['0104', [128], 128 * 100 / 255, '%'], ['0105', [80], 40, '°C'], ['010B', [101], 101, 'kPa'],
      ['010C', [0x1a, 0xf8], 1726, 'rpm'], ['010D', [54], 54, 'km/h'], ['010F', [65], 25, '°C'],
      ['0110', [1, 244], 5, 'g/s'], ['0111', [255], 100, '%'], ['011F', [1, 44], 300, 's'],
      ['012F', [0], 0, '%'], ['0142', [0x36, 0xb0], 14, 'V'], ['0146', [0], -40, '°C'], ['015C', [140], 100, '°C'],
    ];
    for (const [request, bytes, value, unit] of cases) {
      const decoded = decodeObdQuery(request, canFrames([0x41, Number.parseInt(request.slice(2), 16), ...bytes]), 'can11-500');
      assert.equal(decoded.status, 'received');
      assert.deepEqual(decoded.ecus[0]?.data, { kind: 'reading', pid: request.slice(2), value, unit, frame: null });
    }
    assert.deepEqual(decodeObdQuery('0101', canFrames([0x41, 1, 0x83, 0xff, 0xff, 0xff]), 'can11-500').ecus[0]?.data, { kind: 'status', mil: true, dtcCount: 3 });
  });

  it('keeps bitmaps separated by ECU, service and page', () => {
    const result = decodeObdQuery('0100', [...canFrames([0x41, 0, 0x80, 0, 0, 1], '7E8'), ...canFrames([0x41, 0, 0x40, 0, 0, 0], '7E9')], 'can11-500');
    assert.deepEqual(result.ecus.map(ecu => ecu.data), [
      { kind: 'support', service: '01', page: 0, pids: [1, 32], frame: null },
      { kind: 'support', service: '01', page: 0, pids: [2], frame: null },
    ]);
    assert.deepEqual(decodeObdQuery('0140', canFrames([0x41, 0x40, 0x40, 0, 0, 0]), 'can11-500').ecus[0]?.data, { kind: 'support', service: '01', page: 64, pids: [66], frame: null });
    assert.deepEqual(decodeObdQuery('020000', canFrames([0x42, 0, 0, 0x40, 0, 0, 0]), 'can11-500').ecus[0]?.data, { kind: 'support', service: '02', page: 0, pids: [2], frame: 0 });
  });

  it('distinguishes no response from a valid empty fault response and negative ECU replies', () => {
    const noData = decodeObdQuery('03', ['NO DATA'], 'can11-500');
    assert.equal(noData.status, 'no_data'); assert.equal(noData.issue, 'no_vehicle_response'); assert.deepEqual(noData.ecus, []);
    const empty = decodeObdQuery('03', canFrames([0x43, 0]), 'can11-500');
    assert.equal(empty.status, 'received'); assert.deepEqual(empty.ecus[0]?.data, { kind: 'faults', codes: [], status: 'stored' });
    const mixed = decodeObdQuery('03', [...canFrames([0x43, 0]), ...canFrames([0x7f, 3, 0x11], '7E9')], 'can11-500');
    assert.equal(mixed.ecus[1]?.status, 'negative_response'); assert.equal(mixed.ecus[1]?.negativeCode, 0x11); assert.equal(mixed.ecus[1]?.data, null);
    assert.equal(decodeObdQuery('03', ['NO DATA', ...canFrames([0x43, 0])], 'can11-500').status, 'invalid_response');
  });

  it('decodes CAN count-based stored, pending and permanent fault codes', () => {
    for (const [request, sid, status] of [['03', 0x43, 'stored'], ['07', 0x47, 'pending'], ['0A', 0x4a, 'permanent']] as const) {
      const result = decodeObdQuery(request, canFrames([sid, 2, 0x04, 0x20, 0xc1, 0x00]), 'can11-500');
      assert.deepEqual(result.ecus[0]?.data, { kind: 'faults', codes: ['P0420', 'U0100'], status });
    }
    for (const payload of [[0x43, 2, 0x04, 0x20], [0x43, 1, 0, 0], [0x43, 2, 4, 0x20, 4, 0x20], [0x43, 0, 0, 0]]) assert.equal(decodeObdQuery('03', canFrames(payload), 'can11-500').status, 'invalid_response');
  });

  it('reassembles a full 255-code reply through consecutive-frame sequence wraps', () => {
    const payload = [0x43, 255];
    for (let code = 1; code <= 255; code++) payload.push(0, code);
    const frames = canFrames(payload);
    assert.equal(frames.length, 74); assert.ok(frames.some(frame => frame.startsWith('7E8 20 ')));
    const decoded = decodeObdQuery('03', frames, 'can11-500');
    assert.equal(decoded.status, 'received');
    const data = decoded.ecus[0]?.data;
    assert.equal(data?.kind, 'faults'); if (data?.kind === 'faults') { assert.equal(data.codes.length, 255); assert.equal(data.codes[254], 'P00FF'); }
    const maximumResponders = Array.from({ length: 8 }, (_, index) => canFrames(payload, `18DAF1${index.toString(16).padStart(2, '0')}`, true)).flat();
    const maximum = decodeObdQuery('03', maximumResponders, 'can29-500');
    assert.equal(maximum.status, 'received'); assert.equal(maximum.ecus.length, 8); assert.ok(maximum.ecus.every(ecu => ecu.data?.kind === 'faults' && ecu.data.codes.length === 255));
  });

  it('attributes interleaved multiframe VINs to the correct ECU', () => {
    const a = canFrames(vinPayload(), '7E8'); const b = canFrames(vinPayload('DAKZ0AUT0TEST0002'), '7E9');
    const lines = a.flatMap((line, index) => [line, b[index]!]);
    const result = decodeObdQuery('0902', lines, 'can11-500');
    assert.deepEqual(result.ecus.map(ecu => [ecu.ecuId, ecu.data]), [
      ['7E8', { kind: 'vin', vin: fixtureVin }], ['7E9', { kind: 'vin', vin: 'DAKZ0AUT0TEST0002' }],
    ]);
  });

  it('accepts documented 29-bit header forms and both bitrate selections', () => {
    for (const protocol of ['can29-500', 'can29-250'] as const) for (const split of [true, false]) {
      const decoded = decodeObdQuery('0902', canFrames(vinPayload(), '18DAF110', split), protocol);
      assert.equal(decoded.status, 'received'); assert.equal(decoded.ecus[0]?.ecuId, '18DAF110');
    }
    assert.equal(decodeObdQuery('03', canFrames([0x43, 0]), 'can11-250').status, 'received');
  });

  it('preserves response pending until a final per-ECU response arrives', () => {
    const pending = canFrames([0x7f, 9, 0x78]);
    const waiting = decodeObdQuery('0902', pending, 'can11-500');
    assert.equal(waiting.ecus[0]?.pending, true); assert.equal(waiting.issue, 'response_pending');
    const complete = decodeObdQuery('0902', [...pending, ...pending, ...canFrames(vinPayload())], 'can11-500');
    assert.equal(complete.ecus[0]?.pending, false); assert.equal(complete.ecus[0]?.status, 'ok');
    const rejected = decodeObdQuery('0902', [...pending, ...canFrames([0x7f, 9, 0x31])], 'can11-500');
    assert.equal(rejected.ecus[0]?.pending, false); assert.equal(rejected.ecus[0]?.negativeCode, 0x31);
  });

  it('validates echoed service, PID, frame and expected widths', () => {
    for (const payload of [[0x42, 0x0c, 0, 1, 0], [0x41, 0x0d, 1, 0], [0x41, 0x0c, 1], [0x7f, 3, 0x11]]) assert.equal(decodeObdQuery('010C', canFrames(payload), 'can11-500').status, 'invalid_response');
    assert.deepEqual(decodeObdQuery('020200', canFrames([0x42, 2, 0, 4, 0x20]), 'can11-500').ecus[0]?.data, { kind: 'freeze_dtc', code: 'P0420', frame: 0 });
    assert.deepEqual(decodeObdQuery('020200', canFrames([0x42, 2, 0, 0, 0]), 'can11-500').ecus[0]?.data, { kind: 'freeze_dtc', code: null, frame: 0 });
    assert.equal(decodeObdQuery('020C00', canFrames([0x42, 0x0c, 1, 1, 0]), 'can11-500').status, 'invalid_response');
    assert.deepEqual(decodeObdQuery('020C00', canFrames([0x42, 0x0c, 0, 1, 0]), 'can11-500').ecus[0]?.data, { kind: 'reading', pid: '0C', value: 64, unit: 'rpm', frame: 0 });
    assert.equal(decodeObdQuery('0902', canFrames(vinPayload().slice(0, -1)), 'can11-500').status, 'invalid_response');
    assert.equal(decodeObdQuery('0902', canFrames(vinPayload('DAKZOAUT0TEST0001')), 'can11-500').status, 'invalid_response');
  });

  it('rejects truncation, missing, duplicate, out-of-order and orphan frames', () => {
    const frames = canFrames(vinPayload());
    for (const lines of [frames.slice(0, -1), frames.slice(1), [frames[0]!, frames[2]!, frames[1]!], [frames[0]!, frames[1]!, frames[1]!, frames[2]!], [frames[0]!, frames[0]!, ...frames.slice(1)], [...canFrames([0x49, 2]), ...frames]]) {
      assert.equal(decodeObdQuery('0902', lines, 'can11-500').status, 'invalid_response');
    }
    for (const line of ['7E8 00 00 00 00 00 00 00 00', '7E8 08 41 00 00 00 00 00 00', '7E8 10 07 49 02 01 00 00 00', '7E8 12 01 43 FF 00 01 00 02', '7E8 30 00 00 00 00 00 00 00']) assert.equal(decodeObdQuery('0902', [line], 'can11-500').status, 'invalid_response');
  });

  it('rejects headerless, DLC, mixed-width, arbitrary and non-ASCII data', () => {
    for (const line of ['43 00', '7E8 8 02 43 00 00 00 00 00 00', '7E0 02 43 00 00 00 00 00 00', '18DAF110 02 43 00 00 00 00 00 00', '7E8 02 43 00 00 00 00 00 GG', '7E8 02 43 00 00 00 00 00 00 extra', '7E8\t02 43 00 00 00 00 00 00', 'BUFFER FÜLL', '0100', '0: 43 00', '']) assert.equal(decodeObdQuery('03', [line], 'can11-500').status, 'invalid_response');
    assert.equal(decodeObdQuery('03', canFrames([0x43, 0]), 'can29-500').status, 'invalid_response');
    assert.throws(() => decodeObdQuery('04' as ObdRequest, [], 'can11-500'), /Unsupported OBD request/);
  });

  it('bounds frames, responders and aggregate wire bytes without returning partial success', () => {
    assert.equal(decodeObdQuery('03', Array(OBD_QUERY_LIMITS.lines + 1).fill('NO DATA'), 'can11-500').status, 'invalid_response');
    assert.equal(decodeObdQuery('03', Array(300).fill('A'.repeat(120)), 'can11-500').issue, 'response_bounds');
    const lines = Array.from({ length: 9 }, (_, index) => canFrames([0x43, 0], `18DAF1${index.toString(16).padStart(2, '0')}`)).flat();
    const decoded = decodeObdQuery('03', lines, 'can29-500');
    assert.equal(decoded.status, 'invalid_response'); assert.equal(decoded.issue, 'too_many_responders'); assert.equal(decoded.ecus.length, 8);
  });

  it('recognizes adapter failures without hex-scrubbing their text', () => {
    for (const error of ['CAN ERROR', 'BUS ERROR', 'DATA ERROR', '<DATA ERROR', '<RX ERROR', 'FC RX TIMEOUT', 'LV RESET', 'STOPPED', 'BUFFER FULL', 'UART RX OVERFLOW', 'UNABLE TO CONNECT', 'OUT OF MEMORY', '?']) {
      const decoded = decodeObdQuery('03', [error], 'can11-500'); assert.equal(decoded.status, 'adapter_error'); assert.equal(decoded.ecus.length, 0);
    }
  });

  it('suppresses every positive claim under a global envelope contradiction while retaining payload evidence', () => {
    for (const extra of ['NO DATA', 'CAN ERROR', 'unframed text', '18DAF110 02 43 00 00 00 00 00 00']) {
      const result = decodeObdQuery('03', [...canFrames([0x43, 0]), extra], 'can11-500');
      assert.notEqual(result.status, 'received'); assert.equal(result.ecus[0]?.status, 'invalid_response');
      assert.equal(result.ecus[0]?.data, null); assert.deepEqual(result.ecus[0]?.payload, [0x43, 0]);
    }
  });

  it('salvages a valid neighboring ECU only when the malformed evidence has a known ECU owner', () => {
    const result = decodeObdQuery('03', [...canFrames([0x43, 0]), ...canFrames([0x43, 2, 4, 0x20], '7E9')], 'can11-500');
    assert.equal(result.status, 'invalid_response'); assert.equal(result.issue, 'invalid_ecu_response');
    assert.deepEqual(result.ecus[0]?.data, { kind: 'faults', codes: [], status: 'stored' }); assert.equal(result.ecus[1]?.data, null);
  });
});

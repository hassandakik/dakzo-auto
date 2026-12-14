import test from 'node:test';
import assert from 'node:assert/strict';
import { isObdRequest, summarizeObdCapture } from '@dakzo/core';
import type { ObdCapture, ObdCommand, ObdProtocol, ObdRequest } from '@dakzo/core';
import { AdapterError } from '../src/adapter/contracts.ts';
import type { AdapterReply, DiagnosticCommandSession } from '../src/adapter/contracts.ts';
import { finishCapture, ObdEngineError, runObdCapture } from '../src/diagnostics/engine.ts';

const identity = { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.6.19', bluetoothFirmware: '1.1.3', chip: 'STN2310', hardwareRevision: '1.0.0', elmCompatibility: 'ELM327 v1.4b' } as const;
const time = Date.parse('2026-12-14T08:00:00.000Z');
const deferred = <T>() => { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function initial(protocol: ObdProtocol = 'can11-500'): ObdCapture {
  return { schemaVersion: 1, id: '11111111-1111-4111-8111-111111111111', profile: 'obd-can-v1', source: 'fixture', vehicle: { id: '22222222-2222-4222-8222-222222222222', make: 'Fixture', model: 'Synthetic engine tests', modelYear: 2019, vin: null }, jobId: null, adapter: { ...identity }, protocol, startedAt: new Date(time).toISOString(), endedAt: null, outcome: 'running', issue: null, queries: [] };
}
function frames(payload: number[], ecuId = '7E8'): string[] {
  const line = (bytes: number[]) => `${ecuId} ${[...bytes, ...Array(8 - bytes.length).fill(0)].map(value => value.toString(16).padStart(2, '0').toUpperCase()).join(' ')}`;
  if (payload.length <= 7) return [line([payload.length, ...payload])];
  const result = [line([0x10 | payload.length >>> 8, payload.length & 255, ...payload.slice(0, 6)])];
  for (let offset = 6, sequence = 1; offset < payload.length; offset += 7, sequence = (sequence + 1) & 15) result.push(line([0x20 | sequence, ...payload.slice(offset, offset + 7)]));
  return result;
}
function bitmap(service: 1 | 2 | 9, page: number, pids: number[], ecuId = '7E8'): string[] {
  const bytes = [0, 0, 0, 0];
  for (const pid of pids) { const bit = pid - page - 1; bytes[Math.floor(bit / 8)]! |= 0x80 >>> (bit % 8); }
  return frames([service + 0x40, page, ...(service === 2 ? [0] : []), ...bytes], ecuId);
}
function fixture(overrides: Partial<Record<ObdCommand, string[]>> = {}, protocol: ObdProtocol = 'can11-500') {
  const calls: ObdCommand[] = []; const checkpoints: ObdCapture[] = []; const abort = new AbortController();
  const ecuId = protocol.startsWith('can29') ? '18DAF110' : '7E8';
  const responses: Partial<Record<ObdCommand, string[]>> = {
    STPR: [{ 'can11-500': '33', 'can29-500': '34', 'can11-250': '35', 'can29-250': '36' }[protocol]],
    '0100': bitmap(1, 0, [], ecuId), '03': frames([0x43, 0], ecuId), '07': frames([0x47, 0], ecuId), '0A': frames([0x4a, 0], ecuId),
    '0900': bitmap(9, 0, [], ecuId), '020000': bitmap(2, 0, [], ecuId), ...overrides,
  };
  const session: DiagnosticCommandSession = {
    identity, signal: abort.signal,
    async command(command): Promise<AdapterReply> {
      calls.push(command);
      const lines = responses[command] ?? (isObdRequest(command) ? ['NO DATA'] : ['OK']);
      return { command, lines, raw: `${lines.join('\r')}\r>` };
    },
  };
  return { session, abort, calls, checkpoints, responses, initial: initial(protocol), options: { now: () => time + 1000, checkpoint: async (capture: ObdCapture) => { checkpoints.push(structuredClone(capture)); } } };
}
function captureIssue(issue: string) { return (error: unknown) => error instanceof ObdEngineError && error.capture.issue === issue; }

test('engine configures only the selected classical CAN protocol and fixed functional header', async () => {
  for (const [protocol, select, header] of [['can11-500', 'STP33', 'ATSH7DF'], ['can29-500', 'STP34', 'ATSH18DB33F1'], ['can11-250', 'STP35', 'ATSH7DF'], ['can29-250', 'STP36', 'ATSH18DB33F1']] as const) {
    const f = fixture({}, protocol); const result = await runObdCapture(f.session, f.initial, f.options);
    assert.equal(result.outcome, 'complete'); assert.equal(result.source, 'fixture');
    assert.equal(f.calls[0], select); assert.ok(f.calls.includes(header)); assert.equal(f.calls.filter(value => /^STP\d/.test(value)).length, 1);
    for (const setup of ['ATH1', 'ATS1', 'ATD0', 'ATCAF1', 'ATCFC1', 'STCSEGR0', 'STCAF0', 'STFA', 'ATAT0', 'ATSTFF', 'STPR'] as const) assert.ok(f.calls.includes(setup));
    assert.deepEqual(f.calls.filter(isObdRequest), ['0100', '03', '07', '0A', '0900', '020000']);
    assert.equal(f.checkpoints.length, result.queries.length);
  }
});

test('engine refuses a mismatched protocol before any vehicle query and rejects resumed/changed identities', async () => {
  const f = fixture({ STPR: ['34'] });
  await assert.rejects(runObdCapture(f.session, f.initial, f.options), captureIssue('protocol_mismatch'));
  assert.equal(f.calls.some(isObdRequest), false); assert.equal(f.checkpoints.length, 0);
  const resumed = fixture(); resumed.initial.queries.push({ request: '03', capturedAt: resumed.initial.startedAt, lines: frames([0x43, 0]) });
  await assert.rejects(runObdCapture(resumed.session, resumed.initial, resumed.options), { message: 'command_failed' }); assert.deepEqual(resumed.calls, []);
  const changed = fixture(); changed.initial.adapter.firmware = '9.9.9';
  await assert.rejects(runObdCapture(changed.session, changed.initial, changed.options), { message: 'command_failed' }); assert.deepEqual(changed.calls, []);
});

test('engine stops after NO DATA on discovery, without pretending zero faults or trying another protocol', async () => {
  const f = fixture({ '0100': ['NO DATA'] }); const result = await runObdCapture(f.session, f.initial, f.options);
  assert.equal(result.outcome, 'failed'); assert.equal(result.issue, 'no_vehicle_response'); assert.deepEqual(f.calls.filter(isObdRequest), ['0100']);
  assert.equal(result.queries.length, 1); assert.equal(summarizeObdCapture(result).ecus.length, 0);
});

test('engine follows advertised support pages and reads only implemented advertised PIDs', async () => {
  const f = fixture({
    '0100': bitmap(1, 0, [1, 0x0c, 0x20]), '0120': bitmap(1, 0x20, [0x40]), '0140': bitmap(1, 0x40, [0x42, 0x5c, 0x60]),
    '0101': frames([0x41, 1, 0x81, 0, 0, 0]), '010C': frames([0x41, 0x0c, 0x1a, 0xf8]), '0142': frames([0x41, 0x42, 0x36, 0xb0]), '015C': frames([0x41, 0x5c, 120]),
  });
  const result = await runObdCapture(f.session, f.initial, f.options);
  assert.equal(result.outcome, 'complete');
  assert.deepEqual(f.calls.filter(isObdRequest), ['0100', '0120', '0140', '0101', '010C', '0142', '015C', '03', '07', '0A', '0900', '020000']);
  assert.equal(summarizeObdCapture(result).ecus[0]?.readings.length, 3);
});

test('engine marks an advertised ECU missing a requested PID as partial without merging its data', async () => {
  const support = [...bitmap(1, 0, [0x0c]), ...bitmap(1, 0, [0x0c], '7E9')];
  const f = fixture({
    '0100': support, '010C': frames([0x41, 0x0c, 0x1a, 0xf8]),
    '03': [...frames([0x43, 0]), ...frames([0x43, 0], '7E9')], '07': [...frames([0x47, 0]), ...frames([0x47, 0], '7E9')], '0A': [...frames([0x4a, 0]), ...frames([0x4a, 0], '7E9')],
  });
  const result = await runObdCapture(f.session, f.initial, f.options);
  assert.equal(result.outcome, 'partial');
  const summary = summarizeObdCapture(result);
  assert.equal(summary.ecus[0]?.readings.length, 1); assert.equal(summary.ecus[1]?.readings.length, 0); assert.equal(summary.ecus[1]?.issues[0]?.status, 'no_response');
});

test('freeze frame requires a nonzero trigger before readings and respects that ECU support', async () => {
  const support = bitmap(2, 0, [2, 0x0c, 0x20]);
  const absent = fixture({ '020000': support, '020200': frames([0x42, 2, 0, 0, 0]) });
  const none = await runObdCapture(absent.session, absent.initial, absent.options);
  assert.equal(absent.calls.includes('020C00'), false); assert.equal(absent.calls.includes('022000'), false); assert.equal(summarizeObdCapture(none).ecus[0]?.freezeFrame.status, 'none');
  const active = fixture({ '020000': support, '020200': frames([0x42, 2, 0, 4, 0x20]), '022000': bitmap(2, 0x20, []), '020C00': frames([0x42, 0x0c, 0, 0x1a, 0xf8]) });
  const result = await runObdCapture(active.session, active.initial, active.options);
  assert.ok(active.calls.indexOf('020200') < active.calls.indexOf('020C00')); assert.equal(active.calls.includes('020500'), false); assert.equal(result.outcome, 'complete');
  assert.equal(summarizeObdCapture(result).ecus[0]?.freezeFrame.readings[0]?.value, 1726);
});

test('VIN is read only when its service bitmap advertises it', async () => {
  const vin = 'DAKZ0AUT0TEST0001';
  const f = fixture({ '0900': bitmap(9, 0, [2]), '0902': frames([0x49, 2, 1, ...[...vin].map(value => value.charCodeAt(0))]) });
  const result = await runObdCapture(f.session, f.initial, f.options);
  assert.ok(f.calls.includes('0902')); assert.equal(summarizeObdCapture(result).vinAssociation.reportedVins[0]?.vin, vin); assert.equal(result.vehicle.vin, null);
});

test('NO DATA and rejected optional requests stay partial while successful empty groups stay empty', async () => {
  const f = fixture({ '07': ['NO DATA'], '0A': frames([0x7f, 10, 0x11]) });
  const result = await runObdCapture(f.session, f.initial, f.options); assert.equal(result.outcome, 'partial');
  const groups = summarizeObdCapture(result).ecus[0]!.faultGroups;
  assert.equal(groups[0]?.result, 'ok'); assert.deepEqual(groups[0]?.codes, []); assert.equal(groups[1]?.result, 'unavailable'); assert.equal(groups[2]?.result, 'unavailable');
});

test('pending and malformed replies are retained then stop the scan without retry', async () => {
  for (const [lines, issue] of [[frames([0x7f, 3, 0x78]), 'response_pending'], [frames([0x43, 2, 4, 0x20]), 'invalid_response'], [[...frames([0x43, 0]), 'NO DATA'], 'invalid_response'], [['CAN ERROR'], 'adapter_error']] as const) {
    const f = fixture({ '03': [...lines] }); let failure: ObdEngineError | null = null;
    try { await runObdCapture(f.session, f.initial, f.options); } catch (error) { if (error instanceof ObdEngineError) failure = error; else throw error; }
    assert.equal(failure?.capture.issue, issue); assert.equal(failure?.capture.queries.at(-1)?.request, '03'); assert.deepEqual(failure?.capture.queries.at(-1)?.lines, lines);
    assert.deepEqual(f.calls.filter(isObdRequest), ['0100', '03']); assert.equal(f.checkpoints.length, 2);
  }
});

test('every reply is durably checkpointed before the next vehicle request', async () => {
  const f = fixture(); const gate = deferred<void>();
  const run = runObdCapture(f.session, f.initial, { ...f.options, checkpoint: async value => { f.checkpoints.push(value); if (value.queries.length === 1) await gate.promise; } });
  await settle(); assert.deepEqual(f.calls.filter(isObdRequest), ['0100']); assert.equal(f.checkpoints.length, 1);
  gate.resolve(); await run; assert.equal(f.calls.filter(isObdRequest).length, 6);
});

test('failed storage and cancellation prevent all subsequent commands and preserve the durable prefix', async () => {
  const failed = fixture();
  await assert.rejects(runObdCapture(failed.session, failed.initial, { ...failed.options, checkpoint: async () => { throw new Error('Synthetic storage failure'); } }), error => captureIssue('storage_failed')(error) && (error as ObdEngineError).capture.queries.length === 0);
  assert.deepEqual(failed.calls.filter(isObdRequest), ['0100']);
  const cancelled = fixture();
  await assert.rejects(runObdCapture(cancelled.session, cancelled.initial, { ...cancelled.options, checkpoint: async value => { cancelled.checkpoints.push(value); cancelled.abort.abort(); } }), error => captureIssue('cancelled')(error) && (error as ObdEngineError).capture.queries.length === 1);
  assert.deepEqual(cancelled.calls.filter(isObdRequest), ['0100']);
});

test('a transport timeout is not retried and terminal timestamps survive a clock rollback', async () => {
  const f = fixture();
  const original = f.session.command;
  f.session.command = async command => { if (command === '03') { f.calls.push(command); throw new AdapterError('command_timeout'); } return original(command); };
  await assert.rejects(runObdCapture(f.session, f.initial, f.options), error => captureIssue('command_timeout')(error) && (error as ObdEngineError).capture.queries.length === 1);
  assert.deepEqual(f.calls.filter(isObdRequest), ['0100', '03']);
  const rollback = finishCapture(f.checkpoints[0]!, 'cancelled', time - 1000);
  assert.equal(rollback.endedAt, f.checkpoints[0]!.queries.at(-1)?.capturedAt); assert.equal(rollback.outcome, 'interrupted');
});

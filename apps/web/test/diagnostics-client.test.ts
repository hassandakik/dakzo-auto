import test from 'node:test';
import assert from 'node:assert/strict';
import type { DiagnosticSession } from '@dakzo/core';
import { AccountApi, AccountApiError } from '../src/account-client.ts';
import { DiagnosticsApi, parseDiagnosticPage, parseDiagnosticSession } from '../src/diagnostics-client.ts';
import { capture } from '../../../packages/core/tests/obd-fixtures.ts';

const garageId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const foreignId = '55555555-5555-4555-8555-555555555555';
const invalid = (error: unknown) => error instanceof AccountApiError && error.code === 'invalid_response';
function session(): DiagnosticSession {
  const input = capture();
  return { id: input.id, garageId, vehicleId: input.vehicle.id, jobId: input.jobId, capturedBy: userId, capturedByName: 'Fixture technician', receivedAt: '2026-12-14T08:01:00.000Z', capture: input };
}

test('saved diagnostic reads enforce tenant, vehicle, capture and job associations', () => {
  const item = session();
  assert.equal(parseDiagnosticSession(item, garageId).id, item.id);
  assert.throws(() => parseDiagnosticSession(item, foreignId), invalid);
  assert.throws(() => parseDiagnosticSession(item, garageId, { vehicleId: foreignId }), invalid);
  assert.throws(() => parseDiagnosticSession(item, garageId, { captureId: foreignId }), invalid);
  assert.throws(() => parseDiagnosticSession({ ...item, vehicleId: foreignId }, garageId), invalid);
  assert.throws(() => parseDiagnosticSession({ ...item, id: foreignId }, garageId), invalid);
  assert.throws(() => parseDiagnosticSession({ ...item, jobId: foreignId }, garageId), invalid);
});

test('pages reject duplicates, mixed vehicles and invalid or unrelated cursors', () => {
  const item = session(); const page = { sessions: [item], nextCursor: item.id };
  assert.deepEqual(parseDiagnosticPage(page, garageId, item.vehicleId), page);
  assert.throws(() => parseDiagnosticPage({ sessions: [item, item], nextCursor: null }, garageId), invalid);
  assert.throws(() => parseDiagnosticPage(page, garageId, foreignId), invalid);
  assert.throws(() => parseDiagnosticPage({ ...page, nextCursor: 'arbitrary cursor' }, garageId), invalid);
  assert.throws(() => parseDiagnosticPage({ ...page, nextCursor: foreignId }, garageId), invalid);
  assert.throws(() => parseDiagnosticPage({ sessions: [], nextCursor: item.id }, garageId), invalid);
  assert.throws(() => parseDiagnosticPage({ sessions: Array(51).fill(item), nextCursor: null }, garageId), invalid);
});

test('untrusted summaries, executable requests and running captures cannot become saved results', () => {
  const item = session();
  assert.throws(() => parseDiagnosticSession({ ...item, capture: { ...item.capture, outcome: 'running', endedAt: null } }, garageId), invalid);
  assert.throws(() => parseDiagnosticSession({ ...item, capture: { ...item.capture, physicalQualification: 'verified' } }, garageId), invalid);
  const command = { request: '04', capturedAt: item.capture.startedAt, lines: ['OK'] };
  assert.throws(() => parseDiagnosticSession({ ...item, capture: { ...item.capture, queries: [command] } }, garageId), invalid);
  const parsed = parseDiagnosticSession(item, garageId);
  assert.equal(parsed.capture.source, 'fixture');
  assert.notEqual(parsed.capture, item.capture, 'capture evidence is copied through validation');
});

test('browser diagnostics send only authenticated same-origin reads and encoded filters', async () => {
  const item = session(); const calls: { path: string; init?: RequestInit }[] = [];
  const account = new AccountApi(async (input, init) => {
    calls.push({ path: String(input), init });
    return Response.json(calls.length === 1 ? { sessions: [item], nextCursor: null } : item);
  });
  const api = new DiagnosticsApi(account);
  await api.list(garageId, { vehicleId: item.vehicleId, cursor: item.id }); await api.read(garageId, item.id);
  assert.equal(calls[0]!.path, `/api/v1/garages/${garageId}/diagnostics?vehicleId=${item.vehicleId}&cursor=${item.id}`);
  assert.equal(calls[1]!.path, `/api/v1/garages/${garageId}/diagnostics/${item.id}`);
  for (const call of calls) { assert.equal(call.init?.method, 'GET'); assert.equal(call.init?.credentials, 'same-origin'); assert.equal(call.init?.cache, 'no-store'); assert.equal(call.init?.body, undefined); }
  assert.equal(Object.hasOwn(DiagnosticsApi.prototype, 'upload'), false);
});

test('cancelled scope reads cannot publish data even if a late fetch ignores cancellation', async () => {
  const item = session(); let resolveResponse!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveResponse = resolve; });
  const api = new DiagnosticsApi(new AccountApi(async () => delayed));
  const controller = new AbortController();
  const pending = api.list(garageId, {}, controller.signal);
  controller.abort(); resolveResponse(Response.json({ sessions: [item], nextCursor: null }));
  await assert.rejects(pending, error => error instanceof DOMException && error.name === 'AbortError');
  let calls = 0;
  const stopped = new DiagnosticsApi(new AccountApi(async () => { calls++; return Response.json(item); }));
  await assert.rejects(stopped.read(garageId, item.id, controller.signal), error => error instanceof DOMException && error.name === 'AbortError');
  assert.equal(calls, 0);
});

test('server failures expose stable codes while malformed and cross-garage responses fail closed', async () => {
  const denied = new DiagnosticsApi(new AccountApi(async () => Response.json({ error: { code: 'permission_denied', message: 'Internal database detail' } }, { status: 403 })));
  await assert.rejects(denied.list(garageId), error => error instanceof AccountApiError && error.code === 'permission_denied' && error.message === 'permission_denied');
  const item = session();
  const foreign = new DiagnosticsApi(new AccountApi(async () => Response.json({ ...item, garageId: foreignId })));
  await assert.rejects(foreign.read(garageId, item.id), invalid);
  const malformed = new DiagnosticsApi(new AccountApi(async () => Response.json({ sessions: [item] })));
  await assert.rejects(malformed.list(garageId), invalid);
});

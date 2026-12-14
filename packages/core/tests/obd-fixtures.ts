import type { ObdCapture, ObdQuery, ObdRequest } from '../src/obd-contracts.ts';

export function canFrames(payload: readonly number[], ecuId = '7E8', splitHeader = false): string[] {
  const header = splitHeader ? ecuId.match(/.{2}/g)!.join(' ') : ecuId;
  const line = (data: number[]) => `${header} ${[...data, ...Array(8 - data.length).fill(0)].map(value => value.toString(16).padStart(2, '0').toUpperCase()).join(' ')}`;
  if (payload.length <= 7) return [line([payload.length, ...payload])];
  const result = [line([0x10 | payload.length >>> 8, payload.length & 255, ...payload.slice(0, 6)])];
  for (let offset = 6, sequence = 1; offset < payload.length; offset += 7, sequence = (sequence + 1) & 15) result.push(line([0x20 | sequence, ...payload.slice(offset, offset + 7)]));
  return result;
}
export function query(request: ObdRequest, payload: readonly number[], ecuId = '7E8'): ObdQuery {
  return { request, capturedAt: '2026-12-14T08:00:01.000Z', lines: canFrames(payload, ecuId) };
}
export function capture(queries: ObdQuery[] = [query('0100', [0x41, 0, 0x80, 0, 0, 0])]): ObdCapture {
  return {
    schemaVersion: 1, id: '11111111-1111-4111-8111-111111111111', profile: 'obd-can-v1', source: 'fixture',
    vehicle: { id: '22222222-2222-4222-8222-222222222222', make: 'Fixture', model: 'Synthetic test vehicle', modelYear: 2019, vin: null }, jobId: null,
    adapter: { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.10.0', bluetoothFirmware: '2.0.0', chip: 'STN2310', hardwareRevision: '1.0', elmCompatibility: 'ELM327 v1.4b' },
    protocol: 'can11-500', startedAt: '2026-12-14T08:00:00.000Z', endedAt: '2026-12-14T08:00:02.000Z', outcome: 'complete', issue: null, queries,
  };
}
export const fixtureVin = 'DAKZ0AUT0TEST0001';
export function vinPayload(vin = fixtureVin): number[] { return [0x49, 2, 1, ...[...vin].map(value => value.charCodeAt(0))]; }

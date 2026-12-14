import { OBD_PROFILE_VERSION, OBD_PROTOCOLS } from './obd-contracts.ts';
import type { ObdCapture, ObdCaptureIssue, ObdCaptureOutcome, ObdProtocol } from './obd-contracts.ts';
import { decodeObdQuery, isObdRequest, OBD_QUERY_LIMITS } from './obd-codec.ts';

export class ObdCaptureValidationError extends TypeError {
  readonly field: string;
  constructor(field: string) {
    super(`Invalid diagnostic capture: ${field}`);
    this.name = 'ObdCaptureValidationError'; this.field = field;
  }
}
function fail(field: string): never { throw new ObdCaptureValidationError(field); }
function object(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(field);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some(key => typeof key !== 'string' || !keys.includes(key))) fail(`${field}.fields`);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) fail(`${field}.fields`);
  }
  return value as Record<string, unknown>;
}
function array(value: unknown, minimum: number, maximum: number, field: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < minimum || value.length > maximum) fail(field);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail(field);
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor)) fail(field);
  }
  return value;
}
function text(value: unknown, maximum: number, field: string): string {
  if (typeof value !== 'string' || value.length > maximum * 2 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) fail(field);
  const result = value.trim();
  if (!result || [...result].length > maximum || /[\ud800-\udfff]/u.test(result)) fail(field);
  return result;
}
function id(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) fail(field);
  return value.toLowerCase();
}
function vin(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') fail(field);
  const result = value.trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(result)) fail(field);
  return result;
}
function timestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 35) fail(field);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) fail(field);
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()
      || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) fail(field);
  const zone = match[8]!;
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) fail(field);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail(field);
  const normalized = new Date(parsed).toISOString();
  if (normalized.length !== 24) fail(field);
  return normalized;
}
function utf8Bytes(value: string): number {
  let size = 0;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return size;
}
const outcomes: readonly ObdCaptureOutcome[] = ['running', 'complete', 'partial', 'interrupted', 'failed'];
const issues: readonly ObdCaptureIssue[] = [null, 'cancelled', 'connection_lost', 'access_changed', 'backgrounded', 'command_timeout', 'invalid_response', 'response_overflow', 'adapter_error', 'storage_failed', 'process_interrupted', 'protocol_mismatch', 'response_pending', 'no_vehicle_response'];

/** Completion describes the recorded responses, never vehicle health or qualification.
 * Partial/error transcripts retain malformed evidence for review. A complete
 * transcript must support its own claim, even when uploaded by an untrusted client.
 */
function completeEvidence(capture: ObdCapture): void {
  if (capture.queries[0]?.request !== '0100') fail('outcome.complete.first_query');
  const support = new Map<string, Map<string, Set<number>>>();
  const freezeEcus = new Set<string>();
  for (const [index, query] of capture.queries.entries()) {
    const service = query.request.slice(0, 2); const pid = Number.parseInt(query.request.slice(2, 4), 16);
    const expected = query.request.length > 2
      ? [...(support.get(service) ?? [])].filter(([ecu, pids]) => pids.has(pid) && (service !== '02' || pid === 2 || freezeEcus.has(ecu))).map(([ecu]) => ecu)
      : [...(support.get('01')?.keys() ?? [])];
    const decoded = decodeObdQuery(query.request, query.lines, capture.protocol);
    if (decoded.status !== 'received' || decoded.issue !== null || decoded.ecus.length === 0 || decoded.ecus.some(ecu => ecu.status !== 'ok' || ecu.data === null)) fail('outcome.complete.response');
    if (index === 0 && !decoded.ecus.some(ecu => ecu.data?.kind === 'support' && ecu.data.service === '01' && ecu.data.page === 0)) fail('outcome.complete.support');
    if (expected.some(ecuId => !decoded.ecus.some(ecu => ecu.ecuId === ecuId))) fail('outcome.complete.missing_ecu');
    for (const ecu of decoded.ecus) {
      if (ecu.data?.kind === 'support') {
        const ecus = support.get(ecu.data.service) ?? new Map<string, Set<number>>();
        const pids = ecus.get(ecu.ecuId) ?? new Set<number>();
        for (const pid of ecu.data.pids) pids.add(pid);
        ecus.set(ecu.ecuId, pids); support.set(ecu.data.service, ecus);
      } else if (ecu.data?.kind === 'freeze_dtc') {
        if (ecu.data.code === null) freezeEcus.delete(ecu.ecuId); else freezeEcus.add(ecu.ecuId);
      }
    }
  }
}

/** Canonical immutable-by-copy evidence. Never accepts qualifications, decoder output or commands to execute. */
export function validateObdCapture(value: unknown, options: { allowRunning?: boolean } = {}): ObdCapture {
  const capture = object(value, ['schemaVersion', 'id', 'profile', 'source', 'vehicle', 'jobId', 'adapter', 'protocol', 'startedAt', 'endedAt', 'outcome', 'issue', 'queries'], 'capture');
  if (capture.schemaVersion !== 1) fail('schemaVersion');
  if (capture.profile !== OBD_PROFILE_VERSION) fail('profile');
  if (capture.source !== 'vehicle' && capture.source !== 'fixture') fail('source');
  if (!(OBD_PROTOCOLS as readonly unknown[]).includes(capture.protocol)) fail('protocol');
  if (!(outcomes as readonly unknown[]).includes(capture.outcome)) fail('outcome');
  if (!(issues as readonly unknown[]).includes(capture.issue)) fail('issue');
  const outcome = capture.outcome as ObdCaptureOutcome;
  const issue = capture.issue as ObdCaptureIssue;
  if (outcome === 'running' && options.allowRunning !== true) fail('outcome.running');
  if ((outcome === 'running' || outcome === 'complete') && issue !== null) fail('issue.outcome');
  const startedAt = timestamp(capture.startedAt, 'startedAt');
  const endedAt = capture.endedAt === null ? null : timestamp(capture.endedAt, 'endedAt');
  if (outcome === 'running' ? endedAt !== null : endedAt === null) fail('endedAt.outcome');
  if (endedAt !== null && endedAt < startedAt) fail('endedAt.order');
  const vehicle = object(capture.vehicle, ['id', 'make', 'model', 'modelYear', 'vin'], 'vehicle');
  if (typeof vehicle.modelYear !== 'number' || !Number.isInteger(vehicle.modelYear) || vehicle.modelYear < 1886 || vehicle.modelYear > 2100) fail('vehicle.modelYear');
  const adapter = object(capture.adapter, ['model', 'manufacturer', 'firmware', 'bluetoothFirmware', 'chip', 'hardwareRevision', 'elmCompatibility'], 'adapter');
  if (adapter.model !== 'OBDLink CX' || adapter.chip !== 'STN2310') fail('adapter.profile');
  const reportedManufacturer = text(adapter.manufacturer, 80, 'adapter.manufacturer');
  if (!/^OBD Solutions,? LLC$/i.test(reportedManufacturer)) fail('adapter.manufacturer');
  const manufacturer = 'OBD Solutions, LLC';
  const firmware = text(adapter.firmware, 32, 'adapter.firmware');
  const bluetoothFirmware = adapter.bluetoothFirmware === null ? null : text(adapter.bluetoothFirmware, 32, 'adapter.bluetoothFirmware');
  const hardwareRevision = text(adapter.hardwareRevision, 32, 'adapter.hardwareRevision');
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(firmware) || bluetoothFirmware !== null && !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(bluetoothFirmware)
      || !/^\d{1,5}\.\d{1,5}(?:\.\d{1,5})?$/.test(hardwareRevision)) fail('adapter.version');
  const elmCompatibility = text(adapter.elmCompatibility, 64, 'adapter.elmCompatibility');
  if (!/^ELM327 v\d{1,4}\.\d{1,4}[A-Za-z]?$/.test(elmCompatibility)) fail('adapter.elmCompatibility');
  const queryValues = array(capture.queries, 0, 64, 'queries');
  const seen = new Set<string>(); let previousAt = startedAt; let totalWireBytes = 0;
  const queries = queryValues.map((value, index) => {
    const field = `queries.${index}`;
    const query = object(value, ['request', 'capturedAt', 'lines'], field);
    if (!isObdRequest(query.request) || seen.has(query.request)) fail(`${field}.request`);
    seen.add(query.request);
    const capturedAt = timestamp(query.capturedAt, `${field}.capturedAt`);
    if (capturedAt < previousAt || endedAt !== null && capturedAt > endedAt) fail(`${field}.capturedAt.order`);
    previousAt = capturedAt;
    const lineValues = array(query.lines, 1, OBD_QUERY_LIMITS.lines, `${field}.lines`);
    let bytes = 0;
    const lines = lineValues.map((line, lineIndex) => {
      if (typeof line !== 'string' || line.length === 0 || line.length > OBD_QUERY_LIMITS.lineCharacters || /[^\x20-\x7e]/.test(line)) fail(`${field}.lines.${lineIndex}`);
      bytes += line.length + 1;
      totalWireBytes += line.length + 1;
      if (bytes > OBD_QUERY_LIMITS.bytes) fail(`${field}.lines.bytes`);
      if (totalWireBytes > 256 * 1024) fail('capture.bytes');
      const normalized = line.trim();
      if (!normalized) fail(`${field}.lines.${lineIndex}`);
      return normalized;
    });
    return { request: query.request, capturedAt, lines };
  });
  const result: ObdCapture = {
    schemaVersion: 1, id: id(capture.id, 'id'), profile: OBD_PROFILE_VERSION, source: capture.source,
    vehicle: { id: id(vehicle.id, 'vehicle.id'), make: text(vehicle.make, 80, 'vehicle.make'), model: text(vehicle.model, 120, 'vehicle.model'), modelYear: vehicle.modelYear, vin: vin(vehicle.vin, 'vehicle.vin') },
    jobId: capture.jobId === null ? null : id(capture.jobId, 'jobId'),
    adapter: { model: 'OBDLink CX', manufacturer, firmware, bluetoothFirmware, chip: 'STN2310', hardwareRevision, elmCompatibility },
    protocol: capture.protocol as ObdProtocol, startedAt, endedAt, outcome, issue, queries,
  };
  // A saved running checkpoint must have room for endedAt and interruption metadata.
  const maximumBytes = 256 * 1024 - (outcome === 'running' ? 128 : 0);
  if (utf8Bytes(JSON.stringify(result)) > maximumBytes) fail('capture.bytes');
  if (outcome === 'complete') completeEvidence(result);
  return result;
}

import { OBD_LIVE_PIDS, OBD_PROTOCOLS } from './obd-contracts.ts';
import type { ObdCommand, ObdData, ObdDecodedQuery, ObdEcuReply, ObdLivePid, ObdProtocol, ObdRequest } from './obd-contracts.ts';
import { decodeObdReading, getObdPidDefinition } from './obd-catalog.ts';

export const OBD_QUERY_LIMITS = Object.freeze({ responders: 8, payloadBytes: 512, lines: 640, bytes: 32 * 1024, lineCharacters: 160 });

const requests = new Set<string>([
  '0100', '0120', '0140', ...OBD_LIVE_PIDS.map(pid => `01${pid}`),
  '020000', '022000', '024000', '020200', ...OBD_LIVE_PIDS.filter(pid => pid !== '01').map(pid => `02${pid}00`),
  '03', '07', '0A', '0900', '0902',
]);
const setupCommands = new Set<string>([
  'STP33', 'STP34', 'STP35', 'STP36', 'STPR', 'ATH1', 'ATS1', 'ATD0', 'ATCAF1', 'ATCFC1', 'ATAT0', 'ATSTFF',
  'STFA', 'STCAF0', 'STCSEGR0', 'ATSH7DF', 'ATSH18DB33F1',
]);

export function isObdRequest(value: unknown): value is ObdRequest { return typeof value === 'string' && requests.has(value); }
export function isObdCommand(value: unknown): value is ObdCommand { return isObdRequest(value) || typeof value === 'string' && setupCommands.has(value); }

const adapterErrors = /^(?:\?|ERROR(?: .*)?|BUS BUSY|BUS ERROR|CAN ERROR|DATA ERROR|<DATA ERROR|<RX ERROR|RX ERROR|BUFFER FULL|UART RX OVERFLOW|STOPPED|UNABLE TO CONNECT|FC RX TIMEOUT|LV RESET|LP ALERT|OUT OF MEMORY|ACT ALERT|FB ERROR)$/;
type Assembly = { target: number; bytes: number[]; sequence: number };
type EcuState = { assembly: Assembly | null; reply: ObdEcuReply | null };

function invalid(ecuId: string, issue: string, payload: readonly number[] = []): ObdEcuReply {
  return { ecuId, status: 'invalid_response', payload: [...payload], data: null, negativeCode: null, pending: false, issue };
}
function codeFromBytes(high: number, low: number): string {
  return `${'PCBU'[high >>> 6]}${(high >>> 4) & 3}${(high & 15).toString(16).toUpperCase()}${low.toString(16).padStart(2, '0').toUpperCase()}`;
}

function decodePayload(request: ObdRequest, ecuId: string, payload: number[]): ObdEcuReply {
  const service = Number.parseInt(request.slice(0, 2), 16);
  if (payload[0] === 0x7f) {
    if (payload.length !== 3 || payload[1] !== service) return invalid(ecuId, 'negative_response_mismatch', payload);
    const negativeCode = payload[2]!;
    return { ecuId, status: 'negative_response', payload, data: null, negativeCode, pending: negativeCode === 0x78, issue: negativeCode === 0x78 ? 'response_pending' : 'negative_response' };
  }
  if (payload[0] !== service + 0x40) return invalid(ecuId, 'service_mismatch', payload);
  let data: ObdData;
  if (service === 3 || service === 7 || service === 10) {
    // ISO 15765 includes a DTC count byte. Non-CAN pair-only replies are not accepted.
    const count = payload[1];
    if (count === undefined || payload.length !== 2 + count * 2) return invalid(ecuId, 'dtc_count_mismatch', payload);
    const codes: string[] = [];
    for (let index = 2; index < payload.length; index += 2) {
      const high = payload[index]!; const low = payload[index + 1]!;
      if (high === 0 && low === 0) return invalid(ecuId, 'zero_dtc_in_count', payload);
      const code = codeFromBytes(high, low);
      if (codes.includes(code)) return invalid(ecuId, 'duplicate_dtc', payload);
      codes.push(code);
    }
    data = { kind: 'faults', codes, status: service === 3 ? 'stored' : service === 7 ? 'pending' : 'permanent' };
  } else {
    const pid = Number.parseInt(request.slice(2, 4), 16);
    if (payload[1] !== pid) return invalid(ecuId, 'pid_mismatch', payload);
    const freeze = service === 2;
    if (freeze && payload[2] !== 0) return invalid(ecuId, 'freeze_frame_mismatch', payload);
    const values = payload.slice(freeze ? 3 : 2);
    if (pid === 0 || pid === 0x20 || pid === 0x40) {
      if (values.length !== 4) return invalid(ecuId, 'support_length', payload);
      const pids: number[] = [];
      for (let bit = 0; bit < 32; bit++) if ((values[Math.floor(bit / 8)]! & (0x80 >>> (bit % 8))) !== 0) pids.push(pid + bit + 1);
      data = { kind: 'support', service: request.slice(0, 2) as '01' | '02' | '09', page: pid, pids, frame: freeze ? 0 : null };
    } else if (request === '0902') {
      if (values.length !== 18 || values[0] !== 1) return invalid(ecuId, 'vin_length_or_count', payload);
      const vin = String.fromCharCode(...values.slice(1));
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return invalid(ecuId, 'vin_characters', payload);
      data = { kind: 'vin', vin };
    } else if (request === '020200') {
      if (values.length !== 2) return invalid(ecuId, 'freeze_dtc_length', payload);
      data = { kind: 'freeze_dtc', code: values[0] === 0 && values[1] === 0 ? null : codeFromBytes(values[0]!, values[1]!), frame: 0 };
    } else if (request === '0101') {
      if (values.length !== 4) return invalid(ecuId, 'status_length', payload);
      data = { kind: 'status', mil: (values[0]! & 0x80) !== 0, dtcCount: values[0]! & 0x7f };
    } else {
      const livePid = request.slice(2, 4) as Exclude<ObdLivePid, '01'>;
      const definition = getObdPidDefinition(livePid);
      if (values.length !== definition.dataBytes) return invalid(ecuId, 'reading_length', payload);
      data = { kind: 'reading', pid: livePid, value: decodeObdReading(livePid, values), unit: definition.unit, frame: freeze ? 0 : null };
    }
  }
  return { ecuId, status: 'ok', payload, data, negativeCode: null, pending: false, issue: null };
}

function parseFrame(line: string, protocol: ObdProtocol): { ecuId: string; bytes: number[] } | null {
  const tokens = line.split(/ +/);
  let ecuId: string; let byteTokens: string[];
  if (protocol.startsWith('can11')) {
    if (tokens.length !== 9 || !/^7E[8-F]$/i.test(tokens[0]!)) return null;
    ecuId = tokens[0]!.toUpperCase(); byteTokens = tokens.slice(1);
  } else {
    if (tokens.length === 9 && /^18DAF1[0-9A-F]{2}$/i.test(tokens[0]!)) {
      ecuId = tokens[0]!.toUpperCase(); byteTokens = tokens.slice(1);
    } else if (tokens.length === 12 && /^18 DA F1 [0-9A-F]{2}$/i.test(tokens.slice(0, 4).join(' '))) {
      ecuId = tokens.slice(0, 4).join('').toUpperCase(); byteTokens = tokens.slice(4);
    } else return null;
  }
  if (byteTokens.some(value => !/^[0-9A-F]{2}$/i.test(value))) return null;
  return { ecuId, bytes: byteTokens.map(value => Number.parseInt(value, 16)) };
}

/** Bounded classic-CAN, normal-addressed ISO-TP. Adapter supplies flow control.
 * https://www.scantool.net/scantool/downloads/682/obdlink_frpm_f.pdf
 * https://docs.kernel.org/networking/iso15765-2.html
 */
export function decodeObdQuery(request: ObdRequest, lines: readonly string[], protocol: ObdProtocol): ObdDecodedQuery {
  if (!isObdRequest(request)) throw new RangeError('Unsupported OBD request');
  if (!(OBD_PROTOCOLS as readonly unknown[]).includes(protocol)) throw new RangeError('Unsupported OBD protocol');
  const rejected = (issue: string): ObdDecodedQuery => ({ request, status: 'invalid_response', ecus: [], issue });
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > OBD_QUERY_LIMITS.lines) return rejected('response_bounds');
  let byteCount = 0;
  for (const line of lines) {
    if (typeof line !== 'string' || line.length === 0 || line.length > OBD_QUERY_LIMITS.lineCharacters || /[^\x20-\x7e]/.test(line)) return rejected('line_format');
    byteCount += line.length + 1;
    if (byteCount > OBD_QUERY_LIMITS.bytes) return rejected('response_bounds');
  }
  const states = new Map<string, EcuState>();
  let issue: string | null = null; let adapterIssue: string | null = null; let noData = false;
  const receive = (ecuId: string, state: EcuState, payload: number[]) => {
    if (state.reply && !(state.reply.status === 'negative_response' && state.reply.pending)) {
      state.reply = invalid(ecuId, 'duplicate_response', payload); return;
    }
    state.reply = decodePayload(request, ecuId, payload);
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line === 'NO DATA') { noData = true; continue; }
    if (adapterErrors.test(line)) { adapterIssue = 'adapter_error'; continue; }
    const frame = parseFrame(line, protocol);
    if (!frame) { issue ??= 'frame_format_or_profile'; continue; }
    let state = states.get(frame.ecuId);
    if (!state) {
      if (states.size >= OBD_QUERY_LIMITS.responders) { issue ??= 'too_many_responders'; continue; }
      state = { assembly: null, reply: null }; states.set(frame.ecuId, state);
    }
    if (state.reply?.status === 'invalid_response') continue;
    const bytes = frame.bytes; const type = bytes[0]! >>> 4;
    if (type === 0) {
      const length = bytes[0]! & 15;
      if (state.assembly || length < 1 || length > 7) { state.assembly = null; state.reply = invalid(frame.ecuId, 'single_frame_length_or_overlap'); continue; }
      receive(frame.ecuId, state, bytes.slice(1, length + 1));
    } else if (type === 1) {
      const target = (bytes[0]! & 15) * 256 + bytes[1]!;
      if (state.assembly || state.reply && !state.reply.pending || target <= 7 || target > OBD_QUERY_LIMITS.payloadBytes) {
        state.assembly = null; state.reply = invalid(frame.ecuId, 'first_frame_length_or_overlap'); continue;
      }
      state.assembly = { target, bytes: bytes.slice(2), sequence: 1 };
    } else if (type === 2) {
      const assembly = state.assembly;
      if (!assembly || (bytes[0]! & 15) !== assembly.sequence) {
        state.assembly = null; state.reply = invalid(frame.ecuId, 'consecutive_frame_sequence'); continue;
      }
      assembly.sequence = (assembly.sequence + 1) & 15;
      assembly.bytes.push(...bytes.slice(1, Math.min(8, assembly.target - assembly.bytes.length + 1)));
      if (assembly.bytes.length === assembly.target) { state.assembly = null; receive(frame.ecuId, state, assembly.bytes); }
    } else {
      state.assembly = null; state.reply = invalid(frame.ecuId, 'unexpected_frame_type');
    }
  }
  const ecus = [...states.entries()].map(([ecuId, state]) => state.assembly
    ? invalid(ecuId, 'incomplete_multiframe', state.assembly.bytes)
    : state.reply ?? invalid(ecuId, 'empty_response'));
  if (noData && (ecus.length > 0 || lines.length !== 1)) issue ??= 'inconsistent_no_data';
  // An un-attributable contradiction compromises the query envelope. Retain the
  // bytes as evidence, but do not present a positive/empty result from that reply.
  if (adapterIssue) return { request, status: 'adapter_error', ecus: ecus.map(ecu => invalid(ecu.ecuId, adapterIssue!, ecu.payload)), issue: adapterIssue };
  if (issue) return { request, status: 'invalid_response', ecus: ecus.map(ecu => invalid(ecu.ecuId, issue!, ecu.payload)), issue };
  // An identified ECU's malformed payload does not erase another ECU's complete reply.
  if (ecus.some(ecu => ecu.status === 'invalid_response')) return { request, status: 'invalid_response', ecus, issue: 'invalid_ecu_response' };
  if (noData) return { request, status: 'no_data', ecus: [], issue: 'no_vehicle_response' };
  if (ecus.length === 0) return rejected('empty_response');
  return { request, status: 'received', ecus, issue: ecus.some(ecu => ecu.pending) ? 'response_pending' : null };
}

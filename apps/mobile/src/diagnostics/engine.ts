import { decodeObdQuery, OBD_LIVE_PIDS, validateObdCapture } from '@dakzo/core';
import type { ObdCapture, ObdCaptureIssue, ObdDecodedQuery, ObdProtocol, ObdRequest, ObdSetupCommand } from '@dakzo/core';
import { AdapterError } from '../adapter/contracts.ts';
import type { DiagnosticCommandSession } from '../adapter/contracts.ts';

const protocols: Record<ObdProtocol, { select: ObdSetupCommand; reported: string; header: ObdSetupCommand }> = {
  'can11-500': { select: 'STP33', reported: '33', header: 'ATSH7DF' },
  'can29-500': { select: 'STP34', reported: '34', header: 'ATSH18DB33F1' },
  'can11-250': { select: 'STP35', reported: '35', header: 'ATSH7DF' },
  'can29-250': { select: 'STP36', reported: '36', header: 'ATSH18DB33F1' },
};

export class ObdEngineError extends AdapterError {
  readonly capture: ObdCapture;
  constructor(capture: ObdCapture) {
    super(capture.issue === 'command_timeout' ? 'command_timeout' : capture.issue === 'response_overflow' ? 'response_overflow' : capture.issue === 'cancelled' ? 'cancelled' : 'invalid_response');
    this.name = 'ObdEngineError'; this.capture = capture;
  }
}
export function diagnosticIssue(error: unknown): Exclude<ObdCaptureIssue, null> {
  if (error instanceof ObdEngineError) return error.capture.issue ?? 'invalid_response';
  if (error instanceof AdapterError) {
    if (['command_timeout', 'response_overflow', 'cancelled', 'connection_lost', 'backgrounded', 'invalid_response'].includes(error.code)) return error.code as Exclude<ObdCaptureIssue, null>;
    if (error.code === 'access_required') return 'access_changed';
    return 'adapter_error';
  }
  return 'storage_failed';
}
export function finishCapture(capture: ObdCapture, issue: Exclude<ObdCaptureIssue, null>, now: number): ObdCapture {
  const endedAt = new Date(Math.max(now, Date.parse(capture.queries.at(-1)?.capturedAt ?? capture.startedAt))).toISOString();
  const interrupted = ['cancelled', 'connection_lost', 'access_changed', 'backgrounded', 'process_interrupted'].includes(issue);
  return validateObdCapture({ ...capture, endedAt, outcome: interrupted ? 'interrupted' : 'failed', issue });
}

/** One finite read-only capture. No automatic protocol search, polling, retries or resume. */
export async function runObdCapture(session: DiagnosticCommandSession, initial: ObdCapture, options: {
  checkpoint(capture: ObdCapture): Promise<void>;
  onRequest?(request: ObdRequest): void;
  now?: () => number;
}): Promise<ObdCapture> {
  let capture = validateObdCapture(initial, { allowRunning: true });
  if (capture.outcome !== 'running' || capture.queries.length || (Object.keys(capture.adapter) as (keyof typeof capture.adapter)[]).some(key => capture.adapter[key] !== session.identity[key])) throw new AdapterError('command_failed');
  const now = options.now ?? Date.now;
  let partial = false;
  const supports = new Map<string, Map<string, Set<number>>>();
  const fail = (issue: Exclude<ObdCaptureIssue, null>): never => { throw new ObdEngineError(finishCapture(capture, issue, now())); };
  const active = () => { if (session.signal.aborted) fail('cancelled'); };
  const anySupported = (service: string, pid: number, ecus?: Set<string>) => [...(supports.get(service) ?? [])].some(([ecu, pids]) => (!ecus || ecus.has(ecu)) && pids.has(pid));
  const query = async (request: ObdRequest, eligibleEcus?: Set<string>): Promise<ObdDecodedQuery> => {
    const service = request.slice(0, 2); const pid = Number.parseInt(request.slice(2, 4), 16);
    const expected = request.length > 2 ? [...(supports.get(service) ?? [])].filter(([ecu, pids]) => pids.has(pid) && (!eligibleEcus || eligibleEcus.has(ecu))).map(([ecu]) => ecu) : [...(supports.get('01')?.keys() ?? [])];
    active(); options.onRequest?.(request);
    const reply = await session.command(request); active();
    const capturedAt = new Date(Math.max(now(), Date.parse(capture.queries.at(-1)?.capturedAt ?? capture.startedAt))).toISOString();
    let next: ObdCapture;
    try { next = validateObdCapture({ ...capture, queries: [...capture.queries, { request, capturedAt, lines: [...reply.lines] }] }, { allowRunning: true }); }
    catch { return fail('response_overflow'); }
    // Await durable received evidence before the next vehicle request.
    await options.checkpoint(next); capture = next; active();
    const decoded = decodeObdQuery(request, reply.lines, capture.protocol);
    if (decoded.status === 'adapter_error') fail('adapter_error');
    if (decoded.status === 'invalid_response' || decoded.ecus.some(ecu => ecu.status === 'invalid_response')) fail('invalid_response');
    if (decoded.ecus.some(ecu => ecu.pending)) fail('response_pending');
    if (decoded.status === 'no_data' || decoded.ecus.some(ecu => ecu.status === 'negative_response')) partial = true;
    if (expected.some(ecu => !decoded.ecus.some(reply => reply.ecuId === ecu && reply.status === 'ok'))) partial = true;
    for (const ecu of decoded.ecus) {
      if (ecu.data?.kind !== 'support') continue;
      const service = supports.get(ecu.data.service) ?? new Map<string, Set<number>>();
      const pids = service.get(ecu.ecuId) ?? new Set<number>();
      for (const pid of ecu.data.pids) pids.add(pid);
      service.set(ecu.ecuId, pids); supports.set(ecu.data.service, service);
    }
    return decoded;
  };
  try {
    const protocol = protocols[capture.protocol];
    const setup: ObdSetupCommand[] = [protocol.select, 'ATH1', 'ATS1', 'ATD0', 'ATCAF1', 'ATCFC1', 'STCSEGR0', 'STCAF0', 'STFA', protocol.header, 'ATAT0', 'ATSTFF'];
    for (const command of setup) { active(); await session.command(command); }
    const reported = await session.command('STPR');
    if (reported.lines.length !== 1 || reported.lines[0]?.trim() !== protocol.reported) fail('protocol_mismatch');
    const first = await query('0100');
    if (!first.ecus.some(ecu => ecu.data?.kind === 'support')) return finishCapture(capture, 'no_vehicle_response', now());
    if (anySupported('01', 0x20)) await query('0120');
    if (anySupported('01', 0x40)) await query('0140');
    for (const pid of OBD_LIVE_PIDS) if (anySupported('01', Number.parseInt(pid, 16))) await query(`01${pid}`);
    await query('03'); await query('07'); await query('0A');
    await query('0900');
    if (anySupported('09', 0x02)) await query('0902');
    await query('020000');
    if (anySupported('02', 0x02)) {
      const trigger = await query('020200');
      const freezeEcus = new Set(trigger.ecus.filter(ecu => ecu.data?.kind === 'freeze_dtc' && ecu.data.code !== null).map(ecu => ecu.ecuId));
      if (freezeEcus.size) {
        if (anySupported('02', 0x20, freezeEcus)) await query('022000', freezeEcus);
        if (anySupported('02', 0x40, freezeEcus)) await query('024000', freezeEcus);
        for (const pid of OBD_LIVE_PIDS) if (pid !== '01' && anySupported('02', Number.parseInt(pid, 16), freezeEcus)) await query(`02${pid}00`, freezeEcus);
      }
    }
    active();
    return validateObdCapture({ ...capture, endedAt: new Date(Math.max(now(), Date.parse(capture.queries.at(-1)?.capturedAt ?? capture.startedAt))).toISOString(), outcome: partial ? 'partial' : 'complete' });
  } catch (error) {
    if (error instanceof ObdEngineError) throw error;
    throw new ObdEngineError(finishCapture(capture, diagnosticIssue(error), now()));
  }
}

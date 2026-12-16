import type { ObdCapture, ObdCaptureIssue, ObdCaptureOutcome, ObdDecodedQuery, ObdLivePid, ObdRequest, ObdSource } from './obd-contracts.ts';
import { OBD_PROFILE_VERSION } from './obd-contracts.ts';
import { decodeObdQuery } from './obd-codec.ts';

export type ObdSummaryReading = { pid: ObdLivePid; value: number; unit: string; frame: 0 | null; capturedAt: string };
export type ObdFaultStatus = 'stored' | 'pending' | 'permanent';
export type ObdFaultGroup = { status: ObdFaultStatus; result: 'ok' | 'unavailable' | 'not_requested'; codes: string[]; capturedAt: string | null };
export type ObdEcuSummary = {
  ecuId: string;
  faults: { code: string; status: ObdFaultStatus; capturedAt: string }[];
  faultGroups: ObdFaultGroup[];
  readings: ObdSummaryReading[];
  support: { service: '01' | '02' | '09'; page: number; pids: number[]; frame: 0 | null; capturedAt: string }[];
  monitorStatus: { mil: boolean; dtcCount: number; capturedAt: string } | null;
  vin: string | null;
  freezeFrame: { status: 'not_requested' | 'unavailable' | 'none' | 'available'; triggerCode: string | null; readings: ObdSummaryReading[] };
  issues: { request: ObdRequest; status: 'negative_response' | 'invalid_response' | 'no_response'; negativeCode: number | null; pending: boolean; issue: string | null }[];
};
export type ObdQuerySummary = { request: ObdRequest; capturedAt: string; status: ObdDecodedQuery['status']; ecuCount: number; successfulEcus: number; pending: boolean; issue: string | null };
export type ObdCaptureSummary = {
  source: ObdSource; scope: 'standard-emissions'; outcome: ObdCaptureOutcome; issue: ObdCaptureIssue;
  ecus: ObdEcuSummary[]; queries: ObdQuerySummary[];
  vinAssociation: { status: 'not_reported' | 'not_recorded' | 'matches' | 'mismatch' | 'conflicting'; selectedVin: string | null; reportedVins: { ecuId: string; vin: string }[] };
  coverage: { profile: typeof OBD_PROFILE_VERSION; implementedServices: readonly ['01', '02', '03', '07', '09', '0A']; physicalQualification: 'unverified'; qualifiedVehicleConfigurations: 0 };
  faultCount: number; readingCount: number;
};

/** A supported bitmap belongs to a single ECU and service; unqueried pages are unknown. */
export function getObdPidSupport(ecu: ObdEcuSummary, service: '01' | '02' | '09', pid: number): 'supported' | 'unsupported' | 'unknown' {
  if (!Number.isInteger(pid) || pid < 1 || pid > 255) return 'unknown';
  const page = Math.floor((pid - 1) / 32) * 32;
  const support = ecu.support.find(value => value.service === service && value.page === page);
  return support ? support.pids.includes(pid) ? 'supported' : 'unsupported' : 'unknown';
}

/** Derived views only: a saved result cannot add a physically qualified vehicle. */
export function summarizeObdCapture(capture: ObdCapture): ObdCaptureSummary {
  const ecus = new Map<string, ObdEcuSummary>();
  const triggerIndex = new Map<string, number>();
  const queries: ObdQuerySummary[] = [];
  const faultRequests: readonly { request: ObdRequest; status: ObdFaultStatus }[] = [
    { request: '03', status: 'stored' }, { request: '07', status: 'pending' }, { request: '0A', status: 'permanent' },
  ];
  const queryTimes = new Map(capture.queries.map(query => [query.request, query.capturedAt]));
  const freezeRequested = capture.queries.some(query => query.request.startsWith('02'));
  for (const [index, query] of capture.queries.entries()) {
    const service = query.request.slice(0, 2);
    const pid = Number.parseInt(query.request.slice(2, 4), 16);
    const expected = (service === '01' || service === '02' || service === '09') && Number.isFinite(pid)
      ? [...ecus.values()].filter(ecu => getObdPidSupport(ecu, service, pid) === 'supported'
        && (service !== '02' || pid === 2 || ecu.freezeFrame.status === 'available')).map(ecu => ecu.ecuId)
      : [];
    const decoded = decodeObdQuery(query.request, query.lines, capture.protocol);
    queries.push({ request: query.request, capturedAt: query.capturedAt, status: decoded.status, ecuCount: decoded.ecus.length, successfulEcus: decoded.ecus.filter(ecu => ecu.status === 'ok').length, pending: decoded.ecus.some(ecu => ecu.pending), issue: decoded.issue });
    for (const reply of decoded.ecus) {
      let ecu = ecus.get(reply.ecuId);
      if (!ecu) {
        ecu = {
          ecuId: reply.ecuId, faults: [], readings: [], support: [], monitorStatus: null, vin: null, issues: [],
          faultGroups: faultRequests.map(value => ({ status: value.status, result: queryTimes.has(value.request) ? 'unavailable' : 'not_requested', codes: [], capturedAt: queryTimes.get(value.request) ?? null })),
          freezeFrame: { status: freezeRequested ? 'unavailable' : 'not_requested', triggerCode: null, readings: [] },
        };
        ecus.set(reply.ecuId, ecu);
      }
      if (reply.status !== 'ok' || !reply.data) {
        ecu.issues.push({ request: query.request, status: reply.status === 'negative_response' ? 'negative_response' : 'invalid_response', negativeCode: reply.negativeCode, pending: reply.pending, issue: reply.issue });
        continue;
      }
      const data = reply.data;
      switch (data.kind) {
        case 'support': ecu.support.push({ service: data.service, page: data.page, pids: [...data.pids], frame: data.frame, capturedAt: query.capturedAt }); break;
        case 'faults': {
          ecu.faults.push(...data.codes.map(code => ({ code, status: data.status, capturedAt: query.capturedAt })));
          const group = ecu.faultGroups.find(value => value.status === data.status)!;
          group.result = 'ok'; group.codes = [...data.codes]; group.capturedAt = query.capturedAt;
          break;
        }
        case 'status': ecu.monitorStatus = { mil: data.mil, dtcCount: data.dtcCount, capturedAt: query.capturedAt }; break;
        case 'vin': ecu.vin = data.vin; break;
        case 'freeze_dtc':
          ecu.freezeFrame.status = data.code === null ? 'none' : 'available'; ecu.freezeFrame.triggerCode = data.code;
          ecu.freezeFrame.readings = []; triggerIndex.set(reply.ecuId, index); break;
        case 'reading': {
          const reading = { pid: data.pid, value: data.value, unit: data.unit, frame: data.frame, capturedAt: query.capturedAt };
          if (data.frame === null) ecu.readings.push(reading);
          else if (ecu.freezeFrame.status === 'available' && (triggerIndex.get(reply.ecuId) ?? Infinity) < index) ecu.freezeFrame.readings.push(reading);
          break;
        }
      }
    }
    for (const ecuId of expected) {
      if (!decoded.ecus.some(reply => reply.ecuId === ecuId)) ecus.get(ecuId)!.issues.push({ request: query.request, status: 'no_response', negativeCode: null, pending: false, issue: 'no_vehicle_response' });
    }
  }
  const values = [...ecus.values()].sort((a, b) => a.ecuId.localeCompare(b.ecuId));
  const reportedVins = values.flatMap(ecu => ecu.vin ? [{ ecuId: ecu.ecuId, vin: ecu.vin }] : []);
  const distinctVins = new Set(reportedVins.map(value => value.vin));
  const selectedVin = capture.vehicle.vin;
  const vinStatus: ObdCaptureSummary['vinAssociation']['status'] = reportedVins.length === 0 ? 'not_reported' : distinctVins.size > 1 ? 'conflicting' : selectedVin === null ? 'not_recorded' : distinctVins.has(selectedVin) ? 'matches' : 'mismatch';
  return {
    source: capture.source, scope: 'standard-emissions', outcome: capture.outcome, issue: capture.issue, ecus: values, queries,
    vinAssociation: { status: vinStatus, selectedVin, reportedVins },
    coverage: { profile: OBD_PROFILE_VERSION, implementedServices: ['01', '02', '03', '07', '09', '0A'], physicalQualification: 'unverified', qualifiedVehicleConfigurations: 0 },
    faultCount: values.reduce((sum, ecu) => sum + ecu.faults.length, 0),
    readingCount: values.reduce((sum, ecu) => sum + ecu.readings.length + ecu.freezeFrame.readings.length, 0),
  };
}

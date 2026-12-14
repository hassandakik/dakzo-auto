/** Versioned, read-only standard emissions observations. Never an executable queue. */
export const OBD_PROFILE_VERSION = 'obd-can-v1' as const;
export const OBD_PROTOCOLS = ['can11-500', 'can29-500', 'can11-250', 'can29-250'] as const;
export type ObdProtocol = typeof OBD_PROTOCOLS[number];
export const OBD_LIVE_PIDS = ['01', '04', '05', '0B', '0C', '0D', '0F', '10', '11', '1F', '2F', '42', '46', '5C'] as const;
export type ObdLivePid = typeof OBD_LIVE_PIDS[number];
export type ObdRequest = '0100' | '0120' | '0140' | `01${ObdLivePid}` | '020000' | '022000' | '024000' | '020200' | `02${Exclude<ObdLivePid, '01'>}00` | '03' | '07' | '0A' | '0900' | '0902';
export type ObdSetupCommand = 'STP33' | 'STP34' | 'STP35' | 'STP36' | 'STPR' | 'ATH1' | 'ATS1' | 'ATD0' | 'ATCAF1' | 'ATCFC1' | 'ATAT0' | 'ATSTFF' | 'STFA' | 'STCAF0' | 'STCSEGR0' | 'ATSH7DF' | 'ATSH18DB33F1';
export type ObdCommand = ObdSetupCommand | ObdRequest;
export type ObdSource = 'vehicle' | 'fixture';
export type ObdCaptureOutcome = 'running' | 'complete' | 'partial' | 'interrupted' | 'failed';
export type ObdCaptureIssue = 'cancelled' | 'connection_lost' | 'access_changed' | 'backgrounded' | 'command_timeout' | 'invalid_response' | 'response_overflow' | 'adapter_error' | 'storage_failed' | 'process_interrupted' | 'protocol_mismatch' | 'response_pending' | 'no_vehicle_response' | null;
export type ObdAdapterIdentity = {
  model: 'OBDLink CX'; manufacturer: string; firmware: string; bluetoothFirmware: string | null;
  chip: 'STN2310'; hardwareRevision: string; elmCompatibility: string;
};
export type ObdVehicleSnapshot = { id: string; make: string; model: string; modelYear: number; vin: string | null };
export type ObdQuery = { request: ObdRequest; capturedAt: string; lines: string[] };
export type ObdCapture = {
  schemaVersion: 1; id: string; profile: typeof OBD_PROFILE_VERSION; source: ObdSource;
  vehicle: ObdVehicleSnapshot; jobId: string | null; adapter: ObdAdapterIdentity; protocol: ObdProtocol;
  startedAt: string; endedAt: string | null; outcome: ObdCaptureOutcome; issue: ObdCaptureIssue;
  /** Received evidence only. Reopening or uploading never executes these request identifiers. */
  queries: ObdQuery[];
};
export type ObdData =
  | { kind: 'support'; service: '01' | '02' | '09'; page: number; pids: number[]; frame: 0 | null }
  | { kind: 'reading'; pid: ObdLivePid; value: number; unit: string; frame: 0 | null }
  | { kind: 'status'; mil: boolean; dtcCount: number }
  | { kind: 'faults'; codes: string[]; status: 'stored' | 'pending' | 'permanent' }
  | { kind: 'vin'; vin: string }
  | { kind: 'freeze_dtc'; code: string | null; frame: 0 };
export type ObdEcuReply = {
  ecuId: string; status: 'ok' | 'negative_response' | 'invalid_response';
  payload: number[]; data: ObdData | null; negativeCode: number | null; pending: boolean; issue: string | null;
};
export type ObdDecodedQuery = {
  request: ObdRequest; status: 'received' | 'no_data' | 'invalid_response' | 'adapter_error';
  ecus: ObdEcuReply[]; issue: string | null;
};
export type DiagnosticSession = {
  id: string; garageId: string; vehicleId: string; jobId: string | null;
  capturedBy: string; capturedByName: string; receivedAt: string; capture: ObdCapture;
};
export type DiagnosticSessionPage = { sessions: DiagnosticSession[]; nextCursor: string | null };
export type DiagnosticUpload = { operationId: string; capture: ObdCapture };
export type DiagnosticUploadResult = { session: DiagnosticSession; replayed: boolean };
export type LocalDiagnostic = {
  garageId: string; capturedBy: string; capture: ObdCapture;
  uploadState: 'local' | 'sending' | 'uncertain' | 'sent' | 'rejected';
  operationId: string; errorCode: string | null; serverSession: DiagnosticSession | null;
};

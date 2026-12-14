import type { LocalDiagnostic } from '@dakzo/core';
import type { DiagnosticUiState } from './contracts.ts';

export {
  diagnosticDate, diagnosticDisplayText, diagnosticFaultGroups, diagnosticNumber, diagnosticVehicleLabel,
} from '@dakzo/core';

/** Independent controller checks remain authoritative; these gates explain which actions are available. */
export function diagnosticsUi(state: DiagnosticUiState) {
  const busy = ['loading', 'running', 'uploading'].includes(state.phase);
  const vehicle = state.vehicles.find(item => item.id === state.vehicleId) ?? null;
  const jobs = state.jobs.filter(item => item.vehicleId === state.vehicleId);
  const jobMatches = state.jobId === null || jobs.some(item => item.id === state.jobId);
  const records = state.records.filter(item => state.vehicleId === null || item.capture.vehicle.id === state.vehicleId);
  const record = records.find(item => item.capture.id === state.selectedRecordId) ?? null;
  const canUploadRecord = (item: LocalDiagnostic) => state.readAccess && state.runAccess && !busy && !state.offline && item.capture.outcome !== 'running' && item.capture.source === 'vehicle' && ['local', 'uncertain', 'rejected'].includes(item.uploadState);
  return {
    busy, vehicle, jobs, records, record,
    canCapture: state.readAccess && state.runAccess && state.adapterReady && vehicle !== null && jobMatches && !busy,
    canCancel: state.phase === 'running',
    canSelect: state.readAccess && !busy,
    canReload: state.readAccess && !busy,
    canRefresh: state.readAccess && !busy && !state.offline,
    canUpload: record !== null && canUploadRecord(record),
    canUploadRecord,
  };
}

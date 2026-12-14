import type { LocalDiagnostic, ObdCapture, ObdProtocol, ObdRequest, ObdVehicleSnapshot } from '@dakzo/core';

export type DiagnosticUiState = {
  phase: 'idle' | 'loading' | 'running' | 'uploading' | 'error';
  vehicles: ObdVehicleSnapshot[];
  jobs: { id: string; vehicleId: string; reference: string }[];
  vehicleId: string | null; jobId: string | null; protocol: ObdProtocol;
  records: LocalDiagnostic[]; selectedRecordId: string | null;
  activeCapture: ObdCapture | null; currentRequest: ObdRequest | null;
  issue: string | null; readAccess: boolean; runAccess: boolean; adapterReady: boolean; offline: boolean;
};
export interface DiagnosticsControllerView {
  getState(): DiagnosticUiState;
  subscribe(listener: () => void): () => void;
  selectVehicle(id: string | null): void;
  selectJob(id: string | null): void;
  selectProtocol(protocol: ObdProtocol): void;
  selectRecord(id: string): void;
  capture(): Promise<void>;
  cancel(): Promise<void>;
  reload(): Promise<void>;
  refreshShared(): Promise<void>;
  upload(id: string): Promise<void>;
  dispose(): Promise<void>;
}

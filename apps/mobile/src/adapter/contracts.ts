import type { ObdAdapterIdentity, ObdCommand } from '@dakzo/core';
/** Foreground-only BLE contracts. Diagnostic commands require an exclusive session. */
export type BluetoothState = 'unknown' | 'resetting' | 'unsupported' | 'unauthorized' | 'off' | 'on';
export type AdapterCandidate = { id: string; name: string | null; rssi: number | null };
export type ReportedAdapterIdentity = { manufacturer: string | null; model: string | null; firmware: string | null; software: string | null };

export interface AdapterSerialPort {
  readonly identity: ReportedAdapterIdentity;
  write(bytes: Uint8Array): Promise<void>;
  subscribe(onBytes: (bytes: Uint8Array) => void, onError: (error: unknown) => void): Promise<() => Promise<void>>;
  onDisconnected(listener: () => void): () => void;
  close(): Promise<void>;
}

export interface BleCentral {
  /** Permission requests happen only after an explicit user action. */
  prepare(signal: AbortSignal): Promise<BluetoothState>;
  watchState(listener: (state: BluetoothState) => void): () => void;
  scan(onDevice: (device: AdapterCandidate) => void, onError: (error: unknown) => void, signal: AbortSignal): Promise<() => Promise<void>>;
  connect(candidate: AdapterCandidate, signal: AbortSignal): Promise<AdapterSerialPort>;
  dispose(): Promise<void>;
}

export type AdapterProbeCommand = 'ATZ' | 'ATE0' | 'ATL0' | 'ATI' | 'STI' | 'STDI';
export type AdapterCommand = AdapterProbeCommand | ObdCommand;
export type AdapterReply = { command: AdapterCommand; lines: readonly string[]; raw: string };
export interface AdapterCommandChannel {
  command(command: AdapterCommand, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<AdapterReply>;
  close(): Promise<void>;
}

export type AdapterIdentity = ObdAdapterIdentity;
export type AdapterIssue =
  | 'permission_denied' | 'bluetooth_off' | 'bluetooth_unsupported' | 'bluetooth_unavailable'
  | 'location_unavailable' | 'scan_failed' | 'connect_failed' | 'connect_timeout'
  | 'unsupported_adapter' | 'identity_invalid' | 'service_missing' | 'notification_failed'
  | 'command_timeout' | 'command_failed' | 'invalid_response' | 'response_overflow'
  | 'connection_lost' | 'cancelled' | 'access_required' | 'backgrounded' | 'cleanup_failed';
export class AdapterError extends Error {
  readonly code: AdapterIssue;
  constructor(code: AdapterIssue) { super(code); this.name = 'AdapterError'; this.code = code; }
}
export function adapterIssue(error: unknown, fallback: AdapterIssue = 'connect_failed'): AdapterIssue {
  return error instanceof AdapterError ? error.code : fallback;
}

/** The known session lease is rechecked at each native operation. */
export type AdapterAccess = { scope: string; expiresAt: number } | null;
export type AdapterPhase = 'idle' | 'preparing' | 'scanning' | 'connecting' | 'identifying' | 'ready' | 'disconnecting' | 'disconnected' | 'error';
export type AdapterState = {
  phase: AdapterPhase; radio: BluetoothState; candidates: readonly AdapterCandidate[];
  selected: AdapterCandidate | null; identity: AdapterIdentity | null; issue: AdapterIssue | null;
  connectedAt: string | null; access: boolean; foreground: boolean;
};

export interface AdapterControllerView {
  subscribe(listener: () => void): () => void;
  getState(): AdapterState;
  setAccess(access: AdapterAccess): void;
  setForeground(foreground: boolean): void;
  scan(): Promise<void>;
  stopScan(): Promise<void>;
  connect(id: string): Promise<void>;
  reconnect(): Promise<void>;
  disconnect(): Promise<void>;
  dispose(): Promise<void>;
}

/** A command capability expires when its callback returns or the connection changes. */
export interface DiagnosticCommandSession {
  readonly identity: Readonly<AdapterIdentity>;
  readonly signal: AbortSignal;
  command(command: ObdCommand): Promise<AdapterReply>;
}
export interface DiagnosticAdapterController extends AdapterControllerView {
  runDiagnostic<T>(work: (session: DiagnosticCommandSession) => Promise<T>, signal?: AbortSignal): Promise<T>;
}

import type { DiagnosticSession, DiagnosticUpload, LocalDiagnostic, Locale, ObdCapture, WorkshopMutationResult, WorkshopRole, WorkshopSnapshot } from '@dakzo/core';

export type StorageIdentity = Readonly<{ origin: string; userId: string }>;
export type LocalGarage = { id: string; name: string; currency: 'USD'; role: WorkshopRole; permissions: string[] };
/** No password, bearer token or CSRF value may be persisted in this metadata. */
export type CachedAccount = {
  user: { id: string; email: string; displayName: string; locale: Locale };
  garages: LocalGarage[];
  expiresAt: string;
  verifiedAt: string;
  selectedGarageId: string | null;
};
export type DraftEntity = 'customers' | 'vehicles' | 'appointments' | 'jobs';
export type DraftState = 'local' | 'ready' | 'sending' | 'uncertain' | 'conflict' | 'rejected' | 'applied';
/** An explicit reference to another locally created record, never a server UUID. */
export type LocalReference = `local:${string}`;
export type DraftValues = Record<string, string | number | boolean | null>;
export type DraftInput = {
  id?: string;
  garageId: string;
  entity: DraftEntity;
  kind: 'create' | 'update';
  /** Updates target an existing server record. Edit a local create draft by its draft id. */
  recordId?: string | null;
  baseVersion?: number | null;
  values: DraftValues;
};
export type PreparedLocalOperation = Readonly<{
  draftId: string;
  origin: string;
  userId: string;
  garageId: string;
  operationId: string;
  path: string;
  method: 'POST' | 'PATCH';
  body: Readonly<Record<string, string | number | boolean | null>>;
}>;
export type LocalDraft = {
  id: string;
  garageId: string;
  entity: DraftEntity;
  kind: 'create' | 'update';
  localId: LocalReference | null;
  recordId: string | null;
  baseVersion: number | null;
  values: DraftValues;
  operationId: string;
  state: DraftState;
  /** Access blocking does not erase an uncertain operation or its identity. */
  accessBlocked: boolean;
  dependencies: string[];
  errorCode: string | null;
  prepared: PreparedLocalOperation | null;
  result: WorkshopMutationResult | null;
  createdAt: string;
  updatedAt: string;
};
export type SqlValue = string | number | null;
export interface SqliteDriver {
  /** All calls use one connection. MobileLocalStore serializes its transactions. */
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number; lastInsertRowId?: number }>;
  all<T extends Record<string, unknown>>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  close(): Promise<void>;
}
export type LocalStoreOptions = { now?: () => Date; randomUUID?: () => string };
export interface LocalRecordStore {
  readonly identity: StorageIdentity;
  initialize(): Promise<void>;
  saveAccount(account: CachedAccount): Promise<void>;
  readAccount(): Promise<CachedAccount | null>;
  saveSnapshot(garageId: string, snapshot: WorkshopSnapshot): Promise<void>;
  readSnapshot(garageId: string): Promise<WorkshopSnapshot | null>;
  beginDiagnostic(garageId: string, capture: ObdCapture): Promise<LocalDiagnostic>;
  checkpointDiagnostic(garageId: string, capture: ObdCapture): Promise<LocalDiagnostic>;
  /** Finalizes this actor's abandoned evidence after an in-process access change. */
  interruptDiagnostic(garageId: string, id: string): Promise<void>;
  listDiagnostics(garageId: string, vehicleId?: string): Promise<LocalDiagnostic[]>;
  readDiagnostic(garageId: string, id: string): Promise<LocalDiagnostic | null>;
  /** Prepares an explicit data upload. Never reconnects or replays vehicle requests. */
  prepareDiagnosticUpload(garageId: string, id: string): Promise<DiagnosticUpload>;
  markDiagnosticUncertain(garageId: string, id: string, code?: string): Promise<void>;
  markDiagnosticRejected(garageId: string, id: string, code: string): Promise<void>;
  markDiagnosticSent(garageId: string, id: string, session: DiagnosticSession): Promise<void>;
  cacheDiagnostics(garageId: string, sessions: DiagnosticSession[]): Promise<void>;
  saveDraft(input: DraftInput): Promise<LocalDraft>;
  listDrafts(garageId: string): Promise<LocalDraft[]>;
  readDraft(id: string): Promise<LocalDraft | null>;
  queueDraft(id: string): Promise<LocalDraft>;
  /** Explicitly called by the user-driven send flow. Never performs network IO. */
  prepareDraft(id: string): Promise<PreparedLocalOperation>;
  markUncertain(id: string, code?: string): Promise<void>;
  markConflict(id: string, code?: string): Promise<void>;
  markRejected(id: string, code: string): Promise<void>;
  resolveConflict(id: string, values: DraftValues, baseVersion: number): Promise<LocalDraft>;
  markApplied(id: string, result: WorkshopMutationResult, snapshot?: WorkshopSnapshot): Promise<void>;
  discardDraft(id: string): Promise<void>;
  resolveReference(garageId: string, reference: string): Promise<string | null>;
  clearGarage(garageId: string): Promise<void>;
  /** Revoke cached authorization without losing receipts or uncertain operations. */
  lockAccess(): Promise<void>;
  clearAll(): Promise<void>;
  close(): Promise<void>;
}

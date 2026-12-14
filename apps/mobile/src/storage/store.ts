import type { DiagnosticSession, DiagnosticUpload, LocalDiagnostic, ObdCapture, WorkshopMutationResult, WorkshopSnapshot } from '@dakzo/core';
import { localCapture, validateDiagnosticSession } from './diagnostic-validation.ts';
import { localMigrations } from './migrations.ts';
import type { CachedAccount, DraftEntity, DraftInput, DraftState, DraftValues, LocalDraft, LocalGarage, LocalRecordStore, LocalStoreOptions, PreparedLocalOperation, SqliteDriver, StorageIdentity } from './types.ts';
import { draftEntities, fail, integer, LocalStorageError, localReference, normalizeIdentity, object, relatedFields, timestamp, uuid, validateAccount, validateDraftInput, validateSnapshot, writePermission } from './validation.ts';

type Row = Record<string, unknown>;
type DraftRow = Row & { id: string; garage_id: string; entity: DraftEntity; kind: 'create' | 'update'; record_id: string | null; base_version: number | null; values_json: string; operation_id: string; state: DraftState; access_blocked: number; ever_uncertain: number; dependencies_json: string; error_code: string | null; prepared_json: string | null; result_json: string | null; created_at: string; updated_at: string };
type DiagnosticRow = Row & { capture_id: string; garage_id: string; vehicle_id: string; captured_by: string; capture_json: string; operation_id: string; upload_state: LocalDiagnostic['uploadState']; ever_uncertain: number; error_code: string | null; server_session_json: string | null; created_at: string; updated_at: string };
const sortedJson = (value: DraftValues) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
const parse = (value: unknown): unknown => { if (typeof value !== 'string') return fail('corrupt_local_data'); try { return JSON.parse(value) as unknown; } catch { return fail('corrupt_local_data'); } };
const safeCode = (value: string): string => /^[a-z][a-z0-9_]{0,79}$/.test(value) ? value : 'request_failed';
const freeze = (operation: PreparedLocalOperation): PreparedLocalOperation => Object.freeze({ ...operation, body: Object.freeze({ ...operation.body }) });
const samePermissions = (a: readonly string[], b: readonly string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const diagnosticIdentity = ({ queries: ignoredQueries, outcome: ignoredOutcome, issue: ignoredIssue, endedAt: ignoredEnd, ...identity }: ObdCapture) => {
  void ignoredQueries; void ignoredOutcome; void ignoredIssue; void ignoredEnd;
  return JSON.stringify(identity);
};
const frozenDiagnosticUpload = (operationId: string, input: ObdCapture): DiagnosticUpload => {
  const capture = localCapture(input);
  for (const query of capture.queries) { Object.freeze(query.lines); Object.freeze(query); }
  Object.freeze(capture.queries); Object.freeze(capture.vehicle); Object.freeze(capture.adapter); Object.freeze(capture);
  return Object.freeze({ operationId, capture });
};

/** One store is bound to one encrypted account database and never performs network requests. */
export class MobileLocalStore implements LocalRecordStore {
  readonly identity: StorageIdentity;
  private driver: SqliteDriver;
  private now: () => Date;
  private randomUUID: () => string;
  private tail: Promise<unknown> = Promise.resolve();
  private initialized = false;
  private closed = false;
  private accessUnconfirmed = false;
  private accessRevision = 0;
  private initialization: Promise<void> | null = null;

  constructor(identity: StorageIdentity, driver: SqliteDriver, options: LocalStoreOptions = {}) {
    this.identity = normalizeIdentity(identity); this.driver = driver;
    this.now = options.now ?? (() => new Date());
    this.randomUUID = options.randomUUID ?? (() => globalThis.crypto.randomUUID());
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  private transaction<T>(work: () => Promise<T>, initializing = false): Promise<T> {
    return this.serial(async () => {
      if (this.closed) fail('storage_closed');
      if (!initializing && !this.initialized) fail('storage_not_initialized');
      await this.driver.exec('BEGIN IMMEDIATE');
      try { const result = await work(); await this.driver.exec('COMMIT'); return result; }
      catch (error) { try { await this.driver.exec('ROLLBACK'); } catch { /* Keep the original failure. */ } throw error; }
    });
  }
  private date(): string { return this.now().toISOString(); }
  private nextId(): string { return uuid(this.randomUUID()); }
  private async one<T extends Row>(sql: string, params: readonly (string | number | null)[] = []): Promise<T | null> { return (await this.driver.all<T>(sql, params))[0] ?? null; }

  initialize(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (!this.initialization) this.initialization = this.initializeOnce().catch(error => { this.initialization = null; throw error; });
    return this.initialization;
  }
  private async initializeOnce(): Promise<void> {
    await this.serial(async () => {
      if (this.closed) fail('storage_closed');
      await this.driver.exec('PRAGMA foreign_keys = ON');
      await this.driver.exec('PRAGMA busy_timeout = 5000');
    });
    await this.transaction(async () => {
      await this.driver.exec('CREATE TABLE IF NOT EXISTS local_migrations (version INTEGER PRIMARY KEY, sql TEXT NOT NULL, applied_at TEXT NOT NULL)');
      const applied = await this.driver.all<{ version: number; sql: string }>('SELECT version, sql FROM local_migrations ORDER BY version');
      for (const [index, migration] of applied.entries()) {
        if (migration.version !== index + 1 || localMigrations[index]?.version !== migration.version || localMigrations[index]?.sql !== migration.sql) fail('unsupported_storage_schema');
      }
      for (const migration of localMigrations.slice(applied.length)) {
        await this.driver.exec(migration.sql);
        await this.driver.run('INSERT INTO local_migrations (version, sql, applied_at) VALUES (?, ?, ?)', [migration.version, migration.sql, this.date()]);
      }
      const identity = await this.one<{ origin: string; user_id: string }>('SELECT origin, user_id FROM local_identity WHERE singleton = 1');
      if (identity && (identity.origin !== this.identity.origin || identity.user_id !== this.identity.userId)) fail('scope_mismatch');
      if (!identity) await this.driver.run('INSERT INTO local_identity (singleton, origin, user_id, account_json) VALUES (1, ?, ?, NULL)', [this.identity.origin, this.identity.userId]);
      // A process may stop after a server commit but before its response was stored.
      await this.driver.run("UPDATE local_drafts SET state = 'uncertain', ever_uncertain = 1, error_code = 'interrupted_save', updated_at = ? WHERE state = 'sending'", [this.date()]);
      // Persisted requests are evidence only. A process restart ends an unfinished
      // capture; it never reconnects to the vehicle or repeats a command.
      const interrupted = await this.driver.all<DiagnosticRow>("SELECT * FROM local_diagnostics WHERE json_extract(capture_json, '$.outcome') = 'running'");
      for (const row of interrupted) {
        const capture = localCapture(parse(row.capture_json), true);
        const endedAt = new Date(Math.max(this.now().getTime(), Date.parse(capture.startedAt), ...capture.queries.map(query => Date.parse(query.capturedAt)))).toISOString();
        const stopped = localCapture({ ...capture, endedAt, outcome: 'interrupted', issue: 'process_interrupted' });
        await this.driver.run('UPDATE local_diagnostics SET capture_json = ?, updated_at = ? WHERE capture_id = ?', [JSON.stringify(stopped), this.date(), row.capture_id]);
      }
      await this.driver.run("UPDATE local_diagnostics SET upload_state = 'uncertain', ever_uncertain = 1, error_code = 'interrupted_save', updated_at = ? WHERE upload_state = 'sending'", [this.date()]);
    }, true);
    this.initialized = true;
  }

  private async account(): Promise<CachedAccount | null> {
    if (this.accessUnconfirmed) fail('local_access_unconfirmed');
    const row = await this.one<{ account_json: string | null }>('SELECT account_json FROM local_identity WHERE singleton = 1');
    if (!row) fail('scope_mismatch');
    return row.account_json === null ? null : validateAccount(parse(row.account_json), this.identity);
  }
  private async access(garageId: string, requireCurrent = true): Promise<LocalGarage> {
    const account = await this.account();
    if (!account) fail('local_sign_in_required');
    if (requireCurrent && Date.parse(account.expiresAt) <= this.now().getTime()) fail('offline_session_expired');
    const garage = account.garages.find(item => item.id === garageId);
    if (!garage || !garage.permissions.includes('garage:read')) fail('garage_access_removed');
    const stored = await this.one<{ payload: string }>('SELECT payload FROM garage_access WHERE garage_id = ?', [garageId]);
    if (!stored) fail('garage_access_removed');
    const current = object(parse(stored.payload));
    if (current.role !== garage.role || !Array.isArray(current.permissions) || !samePermissions(current.permissions as string[], garage.permissions)) fail('access_changed');
    return garage;
  }
  private async requireWrite(garageId: string, entity: DraftEntity): Promise<LocalGarage> {
    const garage = await this.access(garageId);
    if (!garage.permissions.includes(writePermission[entity])) fail('permission_denied');
    return garage;
  }
  async saveAccount(input: CachedAccount): Promise<void> {
    const account = validateAccount(input, this.identity);
    if (Date.parse(account.expiresAt) <= this.now().getTime()) fail('offline_session_expired');
    const revision = ++this.accessRevision;
    this.accessUnconfirmed = true;
    await this.transaction(async () => {
      const current = await this.driver.all<{ garage_id: string }>('SELECT garage_id FROM garage_access');
      const visible = account.garages.filter(garage => garage.permissions.includes('garage:read'));
      for (const row of current) if (!visible.some(garage => garage.id === row.garage_id)) await this.driver.run('DELETE FROM garage_access WHERE garage_id = ?', [row.garage_id]);
      for (const garage of visible) {
        await this.driver.run('INSERT INTO garage_access (garage_id, payload) VALUES (?, ?) ON CONFLICT(garage_id) DO UPDATE SET payload = excluded.payload', [garage.id, JSON.stringify(garage)]);
        if (!garage.permissions.includes('invoices:read')) {
          await this.driver.run("DELETE FROM local_records WHERE garage_id = ? AND (entity IN ('estimates', 'invoices', 'payments', 'payment-reversals') OR (entity = 'history' AND json_extract(payload, '$.entityType') IN ('estimates', 'invoices', 'payments', 'payment-reversals')))", [garage.id]);
          // An old financial cursor must not be reused in the reduced-permission history.
          await this.driver.run('UPDATE local_snapshots SET history_cursor = NULL WHERE garage_id = ?', [garage.id]);
        }
        if (!garage.permissions.includes('diagnostics:read')) await this.driver.run('DELETE FROM local_diagnostics WHERE garage_id = ?', [garage.id]);
        for (const entity of draftEntities) await this.driver.run('UPDATE local_drafts SET access_blocked = ? WHERE garage_id = ? AND entity = ?', [garage.permissions.includes(writePermission[entity]) ? 0 : 1, garage.id, entity]);
      }
      await this.driver.run('UPDATE local_identity SET account_json = ? WHERE singleton = 1', [JSON.stringify(account)]);
    });
    if (this.accessRevision === revision) this.accessUnconfirmed = false;
  }
  async readAccount(): Promise<CachedAccount | null> { return this.transaction(() => this.account()); }

  private async storeSnapshot(garageId: string, input: WorkshopSnapshot): Promise<void> {
    const garage = await this.access(garageId);
    const snapshot = validateSnapshot(input, garage);
    const existing = await this.one<{ captured_at: string }>('SELECT captured_at FROM local_snapshots WHERE garage_id = ?', [garageId]);
    if (existing && Date.parse(existing.captured_at) > Date.parse(snapshot.capturedAt)) fail('stale_snapshot');
    await this.driver.run('DELETE FROM local_records WHERE garage_id = ?', [garageId]);
    const groups: [string, readonly unknown[]][] = [
      ['customers', snapshot.customers], ['vehicles', snapshot.vehicles], ['jobs', snapshot.jobs], ['appointments', snapshot.appointments], ['parts', snapshot.parts], ['stock-movements', snapshot.stockMovements], ['assignees', snapshot.assignees], ['history', snapshot.history.events],
      ['estimates', snapshot.finance?.estimates ?? []], ['invoices', snapshot.finance?.invoices ?? []], ['payments', snapshot.finance?.payments ?? []], ['payment-reversals', snapshot.finance?.paymentReversals ?? []],
    ];
    for (const [entity, records] of groups) for (const [position, record] of records.entries()) {
      const payload = object(record); const id = uuid(entity === 'assignees' ? payload.userId : payload.id);
      await this.driver.run('INSERT INTO local_records (garage_id, entity, record_id, position, payload) VALUES (?, ?, ?, ?, ?)', [garageId, entity, id, position, JSON.stringify(record)]);
    }
    await this.driver.run('INSERT INTO local_snapshots (garage_id, captured_at, history_cursor) VALUES (?, ?, ?) ON CONFLICT(garage_id) DO UPDATE SET captured_at = excluded.captured_at, history_cursor = excluded.history_cursor', [garageId, snapshot.capturedAt, snapshot.history.nextCursor]);
    const drafts = await this.driver.all<DraftRow>("SELECT * FROM local_drafts WHERE garage_id = ? AND kind = 'update' AND state IN ('local', 'ready', 'conflict')", [garageId]);
    for (const draft of drafts) {
      const current = await this.record(garageId, draft.entity, draft.record_id!);
      if (!current || current.version !== draft.base_version) await this.driver.run("UPDATE local_drafts SET state = 'conflict', error_code = 'version_conflict', updated_at = ? WHERE id = ?", [this.date(), draft.id]);
    }
  }
  async saveSnapshot(garageId: string, snapshot: WorkshopSnapshot): Promise<void> { const id = uuid(garageId); await this.transaction(() => this.storeSnapshot(id, snapshot)); }
  async readSnapshot(garageId: string): Promise<WorkshopSnapshot | null> {
    const id = uuid(garageId);
    return this.transaction(async () => {
      const garage = await this.access(id);
      const header = await this.one<{ captured_at: string; history_cursor: string | null }>('SELECT captured_at, history_cursor FROM local_snapshots WHERE garage_id = ?', [id]);
      if (!header) return null;
      const rows = await this.driver.all<{ entity: string; payload: string }>('SELECT entity, payload FROM local_records WHERE garage_id = ? ORDER BY entity, position, record_id', [id]);
      const by = (entity: string) => rows.filter(row => row.entity === entity).map(row => parse(row.payload));
      return validateSnapshot({ garageId: id, role: garage.role, permissions: garage.permissions, capturedAt: header.captured_at, customers: by('customers'), vehicles: by('vehicles'), jobs: by('jobs'), appointments: by('appointments'), parts: by('parts'), stockMovements: by('stock-movements'), assignees: by('assignees'), finance: garage.permissions.includes('invoices:read') ? { estimates: by('estimates'), invoices: by('invoices'), payments: by('payments'), paymentReversals: by('payment-reversals') } : null, history: { events: by('history'), nextCursor: header.history_cursor } }, garage);
    });
  }

  private async diagnosticAccess(garageId: string, run = false): Promise<void> {
    const garage = await this.access(garageId);
    if (!garage.permissions.includes('diagnostics:read') || run && !garage.permissions.includes('diagnostics:run')) fail('permission_denied');
  }
  private async diagnostic(garageId: string, id: string): Promise<DiagnosticRow> {
    const row = await this.one<DiagnosticRow>('SELECT * FROM local_diagnostics WHERE garage_id = ? AND capture_id = ?', [garageId, id]);
    if (!row) fail('diagnostic_not_found');
    return row;
  }
  private decodeDiagnostic(row: DiagnosticRow): LocalDiagnostic {
    const capture = localCapture(parse(row.capture_json), true);
    const serverSession = row.server_session_json === null ? null : validateDiagnosticSession(parse(row.server_session_json));
    if (capture.id !== row.capture_id || capture.vehicle.id !== row.vehicle_id || !['local', 'sending', 'uncertain', 'sent', 'rejected'].includes(row.upload_state) || row.upload_state === 'sent' && !serverSession || row.upload_state !== 'local' && capture.outcome === 'running') fail('corrupt_local_data');
    if (serverSession && (serverSession.garageId !== row.garage_id || serverSession.capturedBy !== row.captured_by || JSON.stringify(serverSession.capture) !== JSON.stringify(capture))) fail('corrupt_local_data');
    return { garageId: uuid(row.garage_id), capturedBy: uuid(row.captured_by), capture, uploadState: row.upload_state, operationId: uuid(row.operation_id), errorCode: row.error_code === null ? null : safeCode(row.error_code), serverSession };
  }
  async beginDiagnostic(garageId: string, input: ObdCapture): Promise<LocalDiagnostic> {
    const id = uuid(garageId); const capture = localCapture(input, true);
    if (capture.outcome !== 'running' || capture.queries.length !== 0) fail('invalid_diagnostic_transition');
    return this.transaction(async () => {
      await this.diagnosticAccess(id, true);
      const vehicle = await this.record(id, 'vehicles', capture.vehicle.id);
      if (!vehicle || vehicle.archivedAt !== null) fail('unknown_local_vehicle');
      for (const key of ['id', 'make', 'model', 'modelYear', 'vin'] as const) if (vehicle[key] !== capture.vehicle[key]) fail('vehicle_changed');
      if (capture.jobId) {
        const job = await this.record(id, 'jobs', capture.jobId);
        if (!job || job.vehicleId !== capture.vehicle.id) fail('invalid_relationship');
      }
      if (await this.one('SELECT capture_id FROM local_diagnostics WHERE capture_id = ?', [capture.id])) fail('diagnostic_exists');
      const now = this.date();
      await this.driver.run("INSERT INTO local_diagnostics (capture_id, garage_id, vehicle_id, captured_by, capture_json, operation_id, upload_state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'local', ?, ?)", [capture.id, id, capture.vehicle.id, this.identity.userId, JSON.stringify(capture), this.nextId(), now, now]);
      return this.decodeDiagnostic(await this.diagnostic(id, capture.id));
    });
  }
  async checkpointDiagnostic(garageId: string, input: ObdCapture): Promise<LocalDiagnostic> {
    const id = uuid(garageId); const capture = localCapture(input, true);
    return this.transaction(async () => {
      await this.diagnosticAccess(id, true);
      const row = await this.diagnostic(id, capture.id); const previous = this.decodeDiagnostic(row);
      if (previous.capturedBy !== this.identity.userId) fail('scope_mismatch');
      if (JSON.stringify(previous.capture) === JSON.stringify(capture)) return previous;
      if (previous.capture.outcome !== 'running' || row.upload_state !== 'local') fail('diagnostic_frozen');
      if (diagnosticIdentity(previous.capture) !== diagnosticIdentity(capture) || capture.queries.length < previous.capture.queries.length || previous.capture.queries.some((query, index) => JSON.stringify(query) !== JSON.stringify(capture.queries[index]))) fail('diagnostic_frozen');
      await this.driver.run('UPDATE local_diagnostics SET capture_json = ?, updated_at = ? WHERE garage_id = ? AND capture_id = ?', [JSON.stringify(capture), this.date(), id, capture.id]);
      return this.decodeDiagnostic(await this.diagnostic(id, capture.id));
    });
  }
  async interruptDiagnostic(garageId: string, captureId: string): Promise<void> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId);
    await this.transaction(async () => {
      // A scope/role change may remove run permission while read access remains.
      // This records only why existing evidence stopped, never additional queries.
      await this.diagnosticAccess(id);
      const row = await this.diagnostic(id, diagnosticId); const saved = this.decodeDiagnostic(row);
      if (saved.capturedBy !== this.identity.userId) fail('scope_mismatch');
      if (saved.capture.outcome !== 'running') return;
      const endedAt = new Date(Math.max(this.now().getTime(), Date.parse(saved.capture.startedAt), ...saved.capture.queries.map(query => Date.parse(query.capturedAt)))).toISOString();
      const stopped = localCapture({ ...saved.capture, endedAt, outcome: 'interrupted', issue: 'access_changed' });
      await this.driver.run('UPDATE local_diagnostics SET capture_json = ?, updated_at = ? WHERE garage_id = ? AND capture_id = ?', [JSON.stringify(stopped), this.date(), id, diagnosticId]);
    });
  }
  async listDiagnostics(garageId: string, vehicleId?: string): Promise<LocalDiagnostic[]> {
    const id = uuid(garageId); const vehicle = vehicleId === undefined ? null : uuid(vehicleId);
    return this.transaction(async () => {
      await this.diagnosticAccess(id);
      const rows = await this.driver.all<DiagnosticRow>('SELECT * FROM local_diagnostics WHERE garage_id = ? AND (? IS NULL OR vehicle_id = ?) ORDER BY created_at DESC, capture_id DESC', [id, vehicle, vehicle]);
      return rows.map(row => this.decodeDiagnostic(row));
    });
  }
  async readDiagnostic(garageId: string, captureId: string): Promise<LocalDiagnostic | null> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId);
    return this.transaction(async () => {
      await this.diagnosticAccess(id);
      const row = await this.one<DiagnosticRow>('SELECT * FROM local_diagnostics WHERE garage_id = ? AND capture_id = ?', [id, diagnosticId]);
      return row ? this.decodeDiagnostic(row) : null;
    });
  }
  async prepareDiagnosticUpload(garageId: string, captureId: string): Promise<DiagnosticUpload> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId);
    return this.transaction(async () => {
      await this.diagnosticAccess(id, true);
      const saved = this.decodeDiagnostic(await this.diagnostic(id, diagnosticId));
      if (saved.capturedBy !== this.identity.userId) fail('scope_mismatch');
      if (saved.capture.outcome === 'running' || saved.uploadState === 'sent' || saved.uploadState === 'sending') fail('invalid_diagnostic_transition');
      await this.driver.run("UPDATE local_diagnostics SET upload_state = 'sending', error_code = NULL, updated_at = ? WHERE garage_id = ? AND capture_id = ?", [this.date(), id, diagnosticId]);
      return frozenDiagnosticUpload(saved.operationId, saved.capture);
    });
  }
  async markDiagnosticUncertain(garageId: string, captureId: string, code = 'network_error'): Promise<void> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId);
    await this.transaction(async () => {
      await this.diagnosticAccess(id);
      const row = await this.diagnostic(id, diagnosticId);
      if (row.captured_by !== this.identity.userId || !['sending', 'uncertain'].includes(row.upload_state)) fail('invalid_diagnostic_transition');
      await this.driver.run("UPDATE local_diagnostics SET upload_state = 'uncertain', ever_uncertain = 1, error_code = ?, updated_at = ? WHERE garage_id = ? AND capture_id = ?", [safeCode(code), this.date(), id, diagnosticId]);
    });
  }
  async markDiagnosticRejected(garageId: string, captureId: string, code: string): Promise<void> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId);
    await this.transaction(async () => {
      await this.diagnosticAccess(id);
      const row = await this.diagnostic(id, diagnosticId);
      if (row.captured_by !== this.identity.userId || !['sending', 'uncertain'].includes(row.upload_state)) fail('invalid_diagnostic_transition');
      await this.driver.run('UPDATE local_diagnostics SET upload_state = ?, error_code = ?, updated_at = ? WHERE garage_id = ? AND capture_id = ?', [row.ever_uncertain === 1 ? 'uncertain' : 'rejected', safeCode(code), this.date(), id, diagnosticId]);
    });
  }
  async markDiagnosticSent(garageId: string, captureId: string, input: DiagnosticSession): Promise<void> {
    const id = uuid(garageId); const diagnosticId = uuid(captureId); const session = validateDiagnosticSession(input);
    await this.transaction(async () => {
      await this.diagnosticAccess(id);
      const saved = this.decodeDiagnostic(await this.diagnostic(id, diagnosticId));
      if (session.garageId !== id || session.id !== diagnosticId || session.capturedBy !== saved.capturedBy || saved.capturedBy !== this.identity.userId || JSON.stringify(session.capture) !== JSON.stringify(saved.capture) || !['sending', 'uncertain', 'sent'].includes(saved.uploadState)) fail('invalid_diagnostic_session');
      if (saved.serverSession && saved.serverSession.receivedAt !== session.receivedAt) fail('invalid_diagnostic_session');
      await this.driver.run("UPDATE local_diagnostics SET upload_state = 'sent', server_session_json = ?, error_code = NULL, updated_at = ? WHERE garage_id = ? AND capture_id = ?", [JSON.stringify(session), this.date(), id, diagnosticId]);
    });
  }
  async cacheDiagnostics(garageId: string, inputs: DiagnosticSession[]): Promise<void> {
    const id = uuid(garageId);
    if (!Array.isArray(inputs) || inputs.length > 100) fail('invalid_diagnostic_session');
    const sessions = inputs.map(validateDiagnosticSession);
    if (sessions.some(session => session.garageId !== id) || new Set(sessions.map(session => session.id)).size !== sessions.length) fail('scope_mismatch');
    await this.transaction(async () => {
      await this.diagnosticAccess(id);
      for (const session of sessions) {
        const row = await this.one<DiagnosticRow>('SELECT * FROM local_diagnostics WHERE capture_id = ?', [session.id]);
        if (row) {
          const saved = this.decodeDiagnostic(row);
          if (saved.garageId !== id || saved.capturedBy !== session.capturedBy || JSON.stringify(saved.capture) !== JSON.stringify(session.capture) || saved.serverSession && saved.serverSession.receivedAt !== session.receivedAt) fail('diagnostic_conflict');
          await this.driver.run("UPDATE local_diagnostics SET upload_state = 'sent', server_session_json = ?, error_code = NULL, updated_at = ? WHERE garage_id = ? AND capture_id = ?", [JSON.stringify(session), this.date(), id, session.id]);
        } else {
          await this.driver.run("INSERT INTO local_diagnostics (capture_id, garage_id, vehicle_id, captured_by, capture_json, operation_id, upload_state, server_session_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?)", [session.id, id, session.vehicleId, session.capturedBy, JSON.stringify(session.capture), this.nextId(), JSON.stringify(session), session.capture.startedAt, this.date()]);
        }
      }
    });
  }

  private async record(garageId: string, entity: DraftEntity, id: string): Promise<Record<string, unknown> | null> {
    const row = await this.one<{ payload: string }>('SELECT payload FROM local_records WHERE garage_id = ? AND entity = ? AND record_id = ?', [garageId, entity, id]);
    return row ? object(parse(row.payload)) : null;
  }
  private async draft(id: string): Promise<DraftRow> { const row = await this.one<DraftRow>('SELECT * FROM local_drafts WHERE id = ?', [id]); if (!row) fail('draft_not_found'); return row; }
  private result(value: unknown): WorkshopMutationResult {
    const result = object(value);
    if (!draftEntities.includes(result.entity as DraftEntity) || typeof result.replayed !== 'boolean') fail('invalid_mutation_result');
    return { id: uuid(result.id), entity: result.entity as DraftEntity, ...(result.version === undefined ? {} : { version: integer(result.version, 1) }), replayed: result.replayed };
  }
  private decode(row: DraftRow): LocalDraft {
    const values = object(parse(row.values_json)) as DraftValues;
    const checked = validateDraftInput({ id: row.id, garageId: row.garage_id, entity: row.entity, kind: row.kind, recordId: row.record_id, baseVersion: row.base_version, values });
    const dependencies = parse(row.dependencies_json);
    if (!Array.isArray(dependencies) || dependencies.some(item => typeof item !== 'string')) fail('corrupt_local_data');
    const operationId = uuid(row.operation_id);
    let prepared: PreparedLocalOperation | null = null;
    if (row.prepared_json !== null) {
      const request = object(parse(row.prepared_json)); const body = object(request.body);
      const expectedPath = '/' + checked.entity + (checked.kind === 'update' ? '/' + checked.recordId : '');
      if (request.origin !== this.identity.origin || request.userId !== this.identity.userId || request.garageId !== checked.garageId || request.draftId !== checked.id || request.operationId !== operationId || request.path !== expectedPath || request.method !== (checked.kind === 'create' ? 'POST' : 'PATCH') || body.operationId !== operationId || (checked.kind === 'update' ? body.version !== checked.baseVersion : body.version !== undefined)) fail('scope_mismatch');
      const { operationId: ignoredOperation, version: ignoredVersion, ...sentValues } = body;
      void ignoredOperation; void ignoredVersion;
      validateDraftInput({ ...checked, values: sentValues as DraftValues });
      if (Object.keys(sentValues).sort().join(',') !== Object.keys(checked.values).sort().join(',')) fail('corrupt_local_data');
      for (const [key, value] of Object.entries(checked.values)) if (!(typeof value === 'string' && value.startsWith('local:')) && sentValues[key] !== value) fail('corrupt_local_data');
      prepared = freeze({ draftId: checked.id!, origin: this.identity.origin, userId: this.identity.userId, garageId: checked.garageId, operationId, path: expectedPath, method: checked.kind === 'create' ? 'POST' : 'PATCH', body: body as Record<string, string | number | boolean | null> });
    }
    if (!['local', 'ready', 'sending', 'uncertain', 'conflict', 'rejected', 'applied'].includes(row.state) || ![0, 1].includes(row.access_blocked)) fail('corrupt_local_data');
    return { id: checked.id!, garageId: checked.garageId, entity: checked.entity, kind: checked.kind, localId: checked.kind === 'create' ? `local:${checked.id!}` : null, recordId: checked.recordId, baseVersion: checked.baseVersion, values: checked.values, operationId, state: row.state, accessBlocked: row.access_blocked === 1, dependencies: dependencies.map(uuid), errorCode: row.error_code === null ? null : safeCode(row.error_code), prepared, result: row.result_json === null ? null : this.result(parse(row.result_json)), createdAt: timestamp(row.created_at), updatedAt: timestamp(row.updated_at) };
  }
  private async mapped(garageId: string, reference: string, entity?: DraftEntity): Promise<string | null> {
    const localId = localReference(reference);
    if (!localId) return uuid(reference);
    const mapping = await this.one<{ server_id: string; entity: DraftEntity }>('SELECT server_id, entity FROM local_mappings WHERE local_id = ? AND garage_id = ?', ['local:' + localId, garageId]);
    if (!mapping) return null;
    if (entity && mapping.entity !== entity) fail('invalid_dependency');
    return uuid(mapping.server_id);
  }
  async resolveReference(garageId: string, reference: string): Promise<string | null> { const id = uuid(garageId); return this.transaction(async () => { await this.access(id); return this.mapped(id, reference); }); }

  private async checkReferences(input: DraftInput, requireMapped: boolean): Promise<string[]> {
    const dependencies: string[] = [];
    const target = input.kind === 'update' ? await this.record(input.garageId, input.entity, input.recordId!) : null;
    for (const [field, entity] of Object.entries(relatedFields[input.entity] ?? {})) {
      const value = input.values[field]; if (value === undefined || value === null) continue;
      if (typeof value !== 'string') fail('invalid_dependency');
      const localId = localReference(value);
      if (localId) {
        const parent = await this.one<DraftRow>('SELECT * FROM local_drafts WHERE id = ? AND garage_id = ?', [localId, input.garageId]);
        const mapping = await this.mapped(input.garageId, value, entity);
        if ((!parent || parent.kind !== 'create' || parent.entity !== entity) && !mapping) fail('invalid_dependency');
        dependencies.push(localId);
        if (requireMapped && !mapping) fail('dependency_pending');
      } else {
        const linked = await this.record(input.garageId, entity, uuid(value));
        const mapped = linked ? null : await this.one('SELECT local_id FROM local_mappings WHERE garage_id = ? AND entity = ? AND server_id = ?', [input.garageId, entity, uuid(value)]);
        if (!linked && !mapped) fail('unknown_local_record');
        if (linked && target?.[field] !== value && (linked.archivedAt !== undefined && linked.archivedAt !== null || ['closed', 'cancelled'].includes(String(linked.status)))) fail('inactive_related_record');
      }
    }
    const effective = { ...target, ...input.values };
    if (input.entity === 'appointments') {
      if (Date.parse(String(effective.endsAt)) <= Date.parse(String(effective.startsAt))) fail('invalid_date');
      if (effective.jobId && (input.kind === 'create' || Object.hasOwn(input.values, 'vehicleId') || Object.hasOwn(input.values, 'jobId'))) {
        const jobReference = String(effective.jobId); const parentId = localReference(jobReference);
        const mappedJobId = await this.mapped(input.garageId, jobReference, 'jobs');
        const cachedJob = mappedJobId ? await this.record(input.garageId, 'jobs', mappedJobId) : null;
        // A create can be acknowledged while the following snapshot request is offline.
        // Resolve its returned server id through its durable local receipt as well.
        const parent = cachedJob ? null : parentId
          ? await this.one<DraftRow>("SELECT * FROM local_drafts WHERE id = ? AND garage_id = ? AND entity = 'jobs' AND kind = 'create'", [parentId, input.garageId])
          : await this.one<DraftRow>("SELECT d.* FROM local_drafts d JOIN local_mappings m ON m.local_id = 'local:' || d.id AND m.garage_id = d.garage_id AND m.entity = d.entity WHERE d.garage_id = ? AND d.entity = 'jobs' AND d.kind = 'create' AND d.state = 'applied' AND m.server_id = ?", [input.garageId, mappedJobId]);
        const linked = cachedJob ?? (parent ? this.decode(parent).values : null);
        if (!linked || !linked.vehicleId) fail('invalid_relationship');
        const left = await this.mapped(input.garageId, String(linked.vehicleId), 'vehicles') ?? String(linked.vehicleId);
        const right = await this.mapped(input.garageId, String(effective.vehicleId), 'vehicles') ?? String(effective.vehicleId);
        if (left !== right) fail('invalid_relationship');
      }
    }
    return [...new Set(dependencies)].sort();
  }
  private async checkTarget(input: DraftInput, garage: LocalGarage): Promise<boolean> {
    if (input.kind === 'create') return false;
    const existing = await this.record(input.garageId, input.entity, input.recordId!);
    if (!existing) fail('unknown_local_record');
    if (existing.archivedAt !== undefined && existing.archivedAt !== null || input.entity === 'jobs' && ['closed', 'cancelled'].includes(String(existing.status)) || input.entity === 'appointments' && existing.status !== 'booked') fail('inactive_local_record');
    if (input.entity === 'jobs' && garage.role === 'technician' && Object.hasOwn(input.values, 'vehicleId')) fail('permission_denied');
    return existing.version !== input.baseVersion;
  }
  async saveDraft(value: DraftInput): Promise<LocalDraft> {
    const input = validateDraftInput(value);
    return this.transaction(async () => {
      const garage = await this.requireWrite(input.garageId, input.entity);
      const existing = input.id ? await this.draft(input.id) : null;
      if (existing && (existing.garage_id !== input.garageId || existing.entity !== input.entity || existing.kind !== input.kind || existing.record_id !== input.recordId)) fail('scope_mismatch');
      if (existing && !['local', 'ready', 'rejected'].includes(existing.state)) fail('draft_frozen');
      const conflict = await this.checkTarget(input, garage);
      const dependencies = await this.checkReferences(input, false);
      const now = this.date(); const id = existing?.id ?? this.nextId();
      const unchanged = existing && sortedJson(input.values) === sortedJson(object(parse(existing.values_json)) as DraftValues) && input.baseVersion === existing.base_version && existing.prepared_json === null;
      const operationId = unchanged ? existing.operation_id : this.nextId();
      if (existing) await this.driver.run("UPDATE local_drafts SET values_json = ?, base_version = ?, operation_id = ?, state = ?, access_blocked = 0, ever_uncertain = 0, dependencies_json = ?, error_code = ?, prepared_json = NULL, result_json = NULL, updated_at = ? WHERE id = ?", [sortedJson(input.values), input.baseVersion, operationId, conflict ? 'conflict' : 'local', JSON.stringify(dependencies), conflict ? 'version_conflict' : null, now, id]);
      else await this.driver.run('INSERT INTO local_drafts (id, garage_id, entity, kind, record_id, base_version, values_json, operation_id, state, dependencies_json, error_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, input.garageId, input.entity, input.kind, input.recordId, input.baseVersion, sortedJson(input.values), operationId, conflict ? 'conflict' : 'local', JSON.stringify(dependencies), conflict ? 'version_conflict' : null, now, now]);
      return this.decode(await this.draft(id));
    });
  }
  async listDrafts(garageId: string): Promise<LocalDraft[]> { const id = uuid(garageId); return this.transaction(async () => { await this.access(id); return (await this.driver.all<DraftRow>('SELECT * FROM local_drafts WHERE garage_id = ? ORDER BY created_at, id', [id])).map(row => this.decode(row)); }); }
  async readDraft(id: string): Promise<LocalDraft | null> { const draftId = uuid(id); return this.transaction(async () => { const row = await this.one<DraftRow>('SELECT * FROM local_drafts WHERE id = ?', [draftId]); if (!row) return null; await this.access(row.garage_id); return this.decode(row); }); }
  async queueDraft(id: string): Promise<LocalDraft> {
    const draftId = uuid(id); return this.transaction(async () => {
      const row = await this.draft(draftId); await this.requireWrite(row.garage_id, row.entity);
      if (!['local', 'ready', 'uncertain', 'rejected'].includes(row.state)) fail('draft_frozen');
      if (row.state !== 'uncertain') await this.driver.run("UPDATE local_drafts SET state = 'ready', updated_at = ? WHERE id = ?", [this.date(), draftId]);
      return this.decode(await this.draft(draftId));
    });
  }
  async prepareDraft(id: string): Promise<PreparedLocalOperation> {
    const draftId = uuid(id); return this.transaction(async () => {
      const row = await this.draft(draftId); const garage = await this.requireWrite(row.garage_id, row.entity); const draft = this.decode(row);
      if (!['local', 'ready', 'sending', 'uncertain'].includes(row.state)) fail(row.state === 'conflict' ? 'version_conflict' : 'draft_frozen');
      if (draft.prepared) {
        for (const [field, entity] of Object.entries(relatedFields[draft.entity] ?? {})) {
          const reference = draft.values[field];
          if (typeof reference === 'string' && reference.startsWith('local:') && await this.mapped(draft.garageId, reference, entity) !== draft.prepared.body[field]) fail('invalid_dependency');
        }
        await this.driver.run("UPDATE local_drafts SET state = 'sending', updated_at = ? WHERE id = ?", [this.date(), draftId]);
        return draft.prepared;
      }
      if (await this.checkTarget({ ...draft, values: draft.values }, garage)) fail('version_conflict');
      await this.checkReferences({ ...draft, values: draft.values }, true);
      const values = { ...draft.values };
      for (const [field, entity] of Object.entries(relatedFields[draft.entity] ?? {})) if (typeof values[field] === 'string') values[field] = await this.mapped(draft.garageId, values[field] as string, entity) ?? fail('dependency_pending');
      const prepared = freeze({ draftId, origin: this.identity.origin, userId: this.identity.userId, garageId: draft.garageId, operationId: draft.operationId, path: '/' + draft.entity + (draft.kind === 'update' ? '/' + draft.recordId : ''), method: draft.kind === 'create' ? 'POST' : 'PATCH', body: { ...values, ...(draft.kind === 'update' ? { version: draft.baseVersion! } : {}), operationId: draft.operationId } });
      await this.driver.run("UPDATE local_drafts SET state = 'sending', prepared_json = ?, error_code = NULL, updated_at = ? WHERE id = ?", [JSON.stringify(prepared), this.date(), draftId]);
      return prepared;
    });
  }
  async markUncertain(id: string, code = 'network_error'): Promise<void> {
    const draftId = uuid(id); await this.transaction(async () => {
      const row = await this.draft(draftId); if (!row.prepared_json || !['sending', 'uncertain'].includes(row.state)) fail('invalid_draft_transition');
      await this.driver.run("UPDATE local_drafts SET state = 'uncertain', ever_uncertain = 1, error_code = ?, updated_at = ? WHERE id = ?", [safeCode(code), this.date(), draftId]);
    });
  }
  async markConflict(id: string, code = 'version_conflict'): Promise<void> {
    const draftId = uuid(id); await this.transaction(async () => { const row = await this.draft(draftId); if (row.state === 'applied') fail('draft_frozen'); await this.driver.run("UPDATE local_drafts SET state = 'conflict', error_code = ?, updated_at = ? WHERE id = ?", [safeCode(code), this.date(), draftId]); });
  }
  async markRejected(id: string, code: string): Promise<void> {
    const draftId = uuid(id); await this.transaction(async () => {
      const row = await this.draft(draftId); if (!row.prepared_json || !['sending', 'uncertain'].includes(row.state)) fail('invalid_draft_transition');
      const uncertain = row.ever_uncertain === 1;
      await this.driver.run('UPDATE local_drafts SET state = ?, error_code = ?, updated_at = ? WHERE id = ?', [uncertain ? 'uncertain' : 'rejected', safeCode(code), this.date(), draftId]);
    });
  }
  async resolveConflict(id: string, values: DraftValues, baseVersion: number): Promise<LocalDraft> {
    const draftId = uuid(id); return this.transaction(async () => {
      const row = await this.draft(draftId); const garage = await this.requireWrite(row.garage_id, row.entity);
      if (row.state !== 'conflict' || row.kind !== 'update') fail('invalid_draft_transition');
      const input = validateDraftInput({ id: draftId, garageId: row.garage_id, entity: row.entity, kind: row.kind, recordId: row.record_id, baseVersion, values });
      if (await this.checkTarget(input, garage)) fail('version_conflict');
      const dependencies = await this.checkReferences(input, false);
      await this.driver.run("UPDATE local_drafts SET values_json = ?, base_version = ?, operation_id = ?, state = 'local', ever_uncertain = 0, dependencies_json = ?, error_code = NULL, prepared_json = NULL, result_json = NULL, updated_at = ? WHERE id = ?", [sortedJson(input.values), input.baseVersion, this.nextId(), JSON.stringify(dependencies), this.date(), draftId]);
      return this.decode(await this.draft(draftId));
    });
  }
  async markApplied(id: string, value: WorkshopMutationResult, snapshot?: WorkshopSnapshot): Promise<void> {
    const draftId = uuid(id); const result = this.result(value);
    await this.transaction(async () => {
      const row = await this.draft(draftId); const draft = this.decode(row);
      if (!draft.prepared || !['sending', 'uncertain', 'applied'].includes(draft.state) || result.entity !== draft.entity || draft.kind === 'update' && result.id !== draft.recordId) fail('invalid_mutation_result');
      if (draft.result && (draft.result.id !== result.id || draft.result.entity !== result.entity || draft.result.version !== result.version)) fail('invalid_mutation_result');
      if (draft.kind === 'create') {
        const existing = await this.one<{ server_id: string; entity: DraftEntity }>('SELECT server_id, entity FROM local_mappings WHERE local_id = ?', [draft.localId!]);
        if (existing && (existing.server_id !== result.id || existing.entity !== result.entity)) fail('invalid_mutation_result');
        if (!existing) await this.driver.run('INSERT INTO local_mappings (local_id, garage_id, entity, server_id, server_version) VALUES (?, ?, ?, ?, ?)', [draft.localId!, draft.garageId, draft.entity, result.id, result.version ?? null]);
      }
      await this.driver.run("UPDATE local_drafts SET state = 'applied', result_json = ?, error_code = NULL, updated_at = ? WHERE id = ?", [JSON.stringify(draft.result ?? result), this.date(), draftId]);
      if (snapshot) await this.storeSnapshot(draft.garageId, snapshot);
    });
  }
  async discardDraft(id: string): Promise<void> {
    const draftId = uuid(id); await this.transaction(async () => {
      const row = await this.draft(draftId); await this.access(row.garage_id);
      if (!['local', 'ready', 'conflict', 'rejected'].includes(row.state)) fail('draft_frozen');
      const children = await this.driver.all<DraftRow>("SELECT * FROM local_drafts WHERE garage_id = ? AND state != 'applied' AND id != ?", [row.garage_id, draftId]);
      if (children.some(child => this.decode(child).dependencies.includes(draftId))) fail('draft_has_dependents');
      await this.driver.run('DELETE FROM local_drafts WHERE id = ?', [draftId]);
    });
  }
  private async clearGarageRows(id: string): Promise<void> {
    await this.driver.run('DELETE FROM local_records WHERE garage_id = ?', [id]);
    await this.driver.run('DELETE FROM local_snapshots WHERE garage_id = ?', [id]);
    await this.driver.run('DELETE FROM local_drafts WHERE garage_id = ?', [id]);
    await this.driver.run('DELETE FROM local_mappings WHERE garage_id = ?', [id]);
    await this.driver.run('DELETE FROM local_diagnostics WHERE garage_id = ?', [id]);
  }
  async clearGarage(garageId: string): Promise<void> { const id = uuid(garageId); await this.transaction(async () => { await this.access(id, false); await this.clearGarageRows(id); }); }
  async lockAccess(): Promise<void> {
    const revision = ++this.accessRevision; this.accessUnconfirmed = true;
    await this.transaction(async () => { await this.driver.run('UPDATE local_identity SET account_json = NULL WHERE singleton = 1'); });
    if (this.accessRevision === revision) this.accessUnconfirmed = false;
  }
  async clearAll(): Promise<void> {
    const revision = ++this.accessRevision; this.accessUnconfirmed = true;
    await this.transaction(async () => { await this.driver.run('DELETE FROM garage_access'); await this.driver.run('UPDATE local_identity SET account_json = NULL WHERE singleton = 1'); });
    if (this.accessRevision === revision) this.accessUnconfirmed = false;
  }
  async close(): Promise<void> { await this.serial(async () => { if (!this.closed) { this.closed = true; await this.driver.close(); } }); }
}

export { LocalStorageError };

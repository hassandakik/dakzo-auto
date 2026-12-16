import { OBD_PROFILE_VERSION, OBD_PROTOCOLS, validateObdCapture } from '@dakzo/core';
import type { ObdCapture, ObdCaptureIssue, ObdProtocol, ObdSource } from '@dakzo/core';
import type { DiagnosticAdapterController } from '../adapter/contracts.ts';
import { failureCode, MobileApiError } from '../errors.ts';
import type { MobileController, MobileState } from '../mobile-controller.ts';
import type { DiagnosticsControllerView, DiagnosticUiState } from './contracts.ts';
import { diagnosticIssue, finishCapture, ObdEngineError, runObdCapture } from './engine.ts';

export type DiagnosticMobileBridge = Pick<MobileController, 'getState' | 'subscribe' | 'listDiagnostics' | 'beginDiagnostic' | 'checkpointDiagnostic' | 'interruptDiagnostic' | 'refreshDiagnostics' | 'uploadDiagnostic'>;
type CaptureTask = { abort: AbortController; scope: string; identity: { origin: string; userId: string; garageId: string }; capture: ObdCapture; write: Promise<void>; ended: boolean; issue: Exclude<ObdCaptureIssue, null> | null };
type Options = { mobile: DiagnosticMobileBridge; adapter: DiagnosticAdapterController; randomUUID(): string; now?: () => number; source?: ObdSource };
const initialState = (): DiagnosticUiState => ({ phase: 'idle', vehicles: [], jobs: [], vehicleId: null, jobId: null, protocol: 'can11-500', records: [], selectedRecordId: null, activeCapture: null, currentRequest: null, issue: null, readAccess: false, runAccess: false, adapterReady: false, offline: false });

/** UI controller with no executable saved queue. Only capture() opens a command lease. */
export class DiagnosticsController implements DiagnosticsControllerView {
  private state = initialState();
  private listeners = new Set<() => void>();
  private scope: string | null = null;
  private loadGeneration = 0;
  private historyOwnsLoading = false;
  private disposed = false;
  private task: CaptureTask | null = null;
  private execution: Promise<void> | null = null;
  private removeMobile: () => void;
  private removeAdapter: () => void;
  private readonly now: () => number;
  private readonly options: Options;
  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.removeMobile = options.mobile.subscribe(() => this.updateAccess());
    this.removeAdapter = options.adapter.subscribe(() => this.updateAdapter());
    this.updateAccess(); this.updateAdapter();
  }
  getState = (): DiagnosticUiState => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<DiagnosticUiState>) { if (this.disposed) return; this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(); }
  private scopeFor(state: MobileState): string | null {
    const garage = state.session?.garages.find(value => value.id === state.selectedGarageId);
    if (!['online', 'offline'].includes(state.phase) || !state.origin || !state.session?.user || !garage?.permissions.includes('diagnostics:read') || !(Date.parse(state.session.expiresAt ?? '') > this.now())) return null;
    return JSON.stringify([state.origin, state.session.user.id, garage.id, garage.role, [...garage.permissions].sort()]);
  }
  private current(scope: string) { return !this.disposed && this.scope === scope && this.scopeFor(this.options.mobile.getState()) === scope; }
  private updateAccess() {
    const mobile = this.options.mobile.getState(); const scope = this.scopeFor(mobile);
    const changed = scope !== this.scope;
    if (changed) {
      this.scope = scope; this.loadGeneration++; this.historyOwnsLoading = false;
      if (this.task) { this.task.issue = 'access_changed'; this.task.abort.abort(); }
      this.publish(initialState());
    }
    const garage = mobile.session?.garages.find(value => value.id === mobile.selectedGarageId);
    const vehicles = scope ? (mobile.snapshot?.vehicles ?? []).filter(value => value.archivedAt === null).map(({ id, make, model, modelYear, vin }) => ({ id, make, model, modelYear, vin })) : [];
    const jobs = scope ? (mobile.snapshot?.jobs ?? []).filter(value => !['closed', 'cancelled'].includes(value.status)).map(({ id, vehicleId, reference }) => ({ id, vehicleId, reference })) : [];
    const vehicleId = vehicles.some(value => value.id === this.state.vehicleId) ? this.state.vehicleId : null;
    const jobId = jobs.some(value => value.id === this.state.jobId && value.vehicleId === vehicleId) ? this.state.jobId : null;
    this.publish({ vehicles, jobs, vehicleId, jobId, readAccess: !!scope, runAccess: !!scope && !!garage?.permissions.includes('diagnostics:run'), offline: mobile.phase === 'offline' });
    this.updateAdapter();
    if (changed && scope) void this.reload();
  }
  private updateAdapter() {
    const adapter = this.options.adapter.getState();
    this.publish({ adapterReady: this.state.runAccess && adapter.phase === 'ready' && adapter.foreground && adapter.access && !!adapter.identity });
    if (this.task && (adapter.phase !== 'ready' || !adapter.foreground || !adapter.access)) {
      if (adapter.issue === 'backgrounded') this.task.issue ??= 'backgrounded';
      else if (adapter.issue === 'access_required') this.task.issue ??= 'access_changed';
      else if (adapter.issue === 'command_timeout') this.task.issue ??= 'command_timeout';
      else if (adapter.issue === 'connection_lost' || adapter.issue === 'bluetooth_off' || adapter.issue === 'bluetooth_unavailable' || adapter.phase === 'disconnected' && adapter.issue === null) this.task.issue ??= 'connection_lost';
      this.task.abort.abort();
    }
  }
  private editable() { return !this.task && !['loading', 'uploading'].includes(this.state.phase); }
  selectVehicle(id: string | null) { if (!this.editable() || id !== null && !this.state.vehicles.some(value => value.id === id)) return; this.publish({ vehicleId: id, jobId: null, issue: null }); }
  selectJob(id: string | null) { if (!this.editable() || id !== null && !this.state.jobs.some(value => value.id === id && value.vehicleId === this.state.vehicleId)) return; this.publish({ jobId: id, issue: null }); }
  selectProtocol(protocol: ObdProtocol) { if (this.editable() && (OBD_PROTOCOLS as readonly unknown[]).includes(protocol)) this.publish({ protocol, issue: null }); }
  selectRecord(id: string) { if (this.state.records.some(record => record.capture.id === id)) this.publish({ selectedRecordId: id }); }
  async reload(): Promise<void> {
    const scope = this.scope; if (!scope || !this.current(scope)) return;
    const generation = ++this.loadGeneration;
    // A newer history read inherits the previous read's loading state. Other
    // operations keep ownership of their capture, upload or shared-refresh phase.
    const showLoading = !this.task && this.state.phase !== 'uploading' && (this.state.phase !== 'loading' || this.historyOwnsLoading);
    this.historyOwnsLoading = showLoading;
    if (showLoading) this.publish({ phase: 'loading' });
    try {
      const records = await this.options.mobile.listDiagnostics();
      if (generation !== this.loadGeneration || !this.current(scope)) return;
      this.historyOwnsLoading = false;
      this.publish({ records, selectedRecordId: records.some(record => record.capture.id === this.state.selectedRecordId) ? this.state.selectedRecordId : records[0]?.capture.id ?? null, ...(showLoading && this.state.phase === 'loading' ? { phase: 'idle' as const } : {}) });
    } catch (error) {
      if (generation === this.loadGeneration && this.current(scope)) {
        this.historyOwnsLoading = false;
        this.publish({ ...(showLoading && this.state.phase === 'loading' ? { phase: 'error' as const } : {}), issue: failureCode(error) });
      }
    }
  }
  capture(): Promise<void> {
    const scope = this.scope; const vehicle = this.state.vehicles.find(value => value.id === this.state.vehicleId); const identity = this.options.adapter.getState().identity;
    if (this.execution || !scope || !this.current(scope) || !this.state.runAccess || !this.state.adapterReady || !vehicle || !identity || !this.editable()) return Promise.reject(new MobileApiError('capture_unavailable'));
    const capture = validateObdCapture({ schemaVersion: 1, id: this.options.randomUUID(), profile: OBD_PROFILE_VERSION, source: this.options.source ?? 'vehicle', vehicle, jobId: this.state.jobId, adapter: identity, protocol: this.state.protocol, startedAt: new Date(this.now()).toISOString(), endedAt: null, outcome: 'running', issue: null, queries: [] }, { allowRunning: true });
    const mobile = this.options.mobile.getState();
    const identityScope = { origin: mobile.origin!, userId: mobile.session!.user!.id, garageId: mobile.selectedGarageId! };
    const task: CaptureTask = { abort: new AbortController(), scope, identity: identityScope, capture, write: Promise.resolve(), ended: false, issue: null }; this.task = task;
    this.publish({ phase: 'running', activeCapture: capture, currentRequest: null, issue: null });
    this.execution = this.execute(task).finally(() => { if (this.task === task) this.task = null; this.execution = null; });
    return this.execution;
  }
  private async execute(task: CaptureTask): Promise<void> {
    let begun = false; let final: ObdCapture | null = null; let problem: string | null = null;
    try {
      await this.options.mobile.beginDiagnostic(task.capture); begun = true;
      if (!this.current(task.scope) || task.abort.signal.aborted) throw new MobileApiError('request_cancelled');
      final = await this.options.adapter.runDiagnostic(session => runObdCapture(session, task.capture, {
        now: this.now,
        onRequest: request => { if (!task.ended && this.current(task.scope)) this.publish({ currentRequest: request }); },
        checkpoint: async capture => {
          if (task.ended || !this.current(task.scope)) throw new MobileApiError('request_cancelled');
          task.write = task.write.then(async () => {
            if (task.ended || !this.current(task.scope)) throw new MobileApiError('request_cancelled');
            await this.options.mobile.checkpointDiagnostic(capture); task.capture = capture;
            if (!task.ended && this.current(task.scope)) this.publish({ activeCapture: capture });
          });
          await task.write;
        },
      }), task.abort.signal);
    } catch (error) {
      const issue = task.issue ?? (error instanceof ObdEngineError ? error.capture.issue : diagnosticIssue(error)) ?? 'invalid_response';
      problem = issue;
      final = finishCapture(task.capture, issue, this.now());
    } finally {
      task.ended = true;
      try { await task.write; } catch { problem = 'storage_failed'; }
      if (begun && final && this.current(task.scope)) {
        // A cancellation may win before an already-started checkpoint finishes.
        // Finalize exactly the durable prefix, never lose a received checkpoint.
        final = validateObdCapture({ ...task.capture, endedAt: new Date(Math.max(Date.parse(final.endedAt!), Date.parse(task.capture.queries.at(-1)?.capturedAt ?? task.capture.startedAt))).toISOString(), outcome: final.outcome, issue: final.issue });
        try { await this.options.mobile.checkpointDiagnostic(final); }
        catch { problem = 'storage_failed'; }
      } else if (begun) {
        const replacementScope = this.scope;
        try { await this.options.mobile.interruptDiagnostic(task.identity.origin, task.identity.userId, task.identity.garageId, task.capture.id); }
        catch { /* Revoked/deleted account data is never reopened by an old capture. */ }
        const mobile = this.options.mobile.getState();
        if (replacementScope && this.current(replacementScope) && mobile.origin === task.identity.origin && mobile.session?.user?.id === task.identity.userId && mobile.selectedGarageId === task.identity.garageId) await this.reload();
      }
      if (this.current(task.scope)) {
        this.publish({ phase: problem ? 'error' : 'idle', activeCapture: null, currentRequest: null, issue: problem ?? final?.issue ?? null, selectedRecordId: task.capture.id });
        await this.reload();
      }
    }
  }
  async cancel(): Promise<void> { if (this.task) { this.task.issue = 'cancelled'; this.task.abort.abort(); } await this.execution; }
  async refreshShared(): Promise<void> {
    const scope = this.scope; if (!scope || !this.current(scope) || !this.editable()) return;
    this.publish({ phase: 'loading', issue: null });
    try { await this.options.mobile.refreshDiagnostics(); if (this.current(scope)) { this.publish({ phase: 'idle' }); await this.reload(); } }
    catch (error) { if (this.current(scope)) this.publish({ phase: 'error', issue: failureCode(error) }); }
  }
  async upload(id: string): Promise<void> {
    const scope = this.scope;
    if (!scope || !this.current(scope) || !this.editable() || !this.state.runAccess || this.state.offline || !this.state.records.some(record => record.capture.id === id && record.capture.outcome !== 'running' && !['sending', 'sent'].includes(record.uploadState))) return;
    this.publish({ phase: 'uploading', issue: null });
    try { await this.options.mobile.uploadDiagnostic(id); }
    catch (error) { if (this.current(scope)) this.publish({ issue: failureCode(error) }); }
    finally { if (this.current(scope)) { this.publish({ phase: 'idle' }); await this.reload(); } }
  }
  async dispose(): Promise<void> {
    this.removeMobile(); this.removeAdapter();
    if (this.task) { this.task.issue = 'cancelled'; this.task.abort.abort(); }
    await this.execution; this.disposed = true; this.loadGeneration++; this.listeners.clear();
  }
}

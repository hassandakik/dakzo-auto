import { AdapterError, adapterIssue } from './contracts.ts';
import type { AdapterAccess, AdapterCandidate, AdapterCommandChannel, AdapterControllerView, AdapterIdentity, AdapterIssue, AdapterPhase, AdapterSerialPort, AdapterState, BleCentral, BluetoothState } from './contracts.ts';
import { identifyAdapter } from './serial-channel.ts';
import { isObdCommand } from '@dakzo/core';
import type { DiagnosticAdapterController, DiagnosticCommandSession } from './contracts.ts';

type Operation = { generation: number; abort: AbortController };
type Identified = { channel: AdapterCommandChannel; identity: AdapterIdentity };
export type AdapterControllerOptions = {
  central: BleCentral;
  now?: () => number;
  monotonicNow?: () => number;
  scanMs?: number;
  operationMs?: number;
  identify?: (port: AdapterSerialPort, signal: AbortSignal) => Promise<Identified>;
};
const radioIssue = (state: BluetoothState): AdapterIssue => state === 'off' ? 'bluetooth_off' : state === 'unsupported' ? 'bluetooth_unsupported' : state === 'unauthorized' ? 'permission_denied' : 'bluetooth_unavailable';
const inFlight = (phase: AdapterPhase) => ['preparing', 'connecting', 'identifying', 'disconnecting'].includes(phase);

/** A foreground-only connection with an exclusive, bounded diagnostic capability. */
export class AdapterController implements DiagnosticAdapterController {
  private state: AdapterState = { phase: 'idle', radio: 'unknown', candidates: [], selected: null, identity: null, issue: null, connectedAt: null, access: false, foreground: true };
  private listeners = new Set<() => void>();
  private access: AdapterAccess = null;
  private generation = 0;
  private operation: Operation | null = null;
  private scanStop: (() => Promise<void>) | null = null;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiredThrough = Number.NEGATIVE_INFINITY;
  private expiryDeadlines = new Map<number, number>();
  private port: AdapterSerialPort | null = null;
  private channel: AdapterCommandChannel | null = null;
  private removeDisconnect: (() => void) | null = null;
  private removeRadio: () => void;
  private cleanup: Promise<void> = Promise.resolve();
  private cleanupFailed = false;
  private diagnostic: { abort: AbortController; active: boolean; issue: AdapterIssue | null } | null = null;
  private disposed = false;
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private readonly scanMs: number;
  private readonly operationMs: number;
  private readonly identify: (port: AdapterSerialPort, signal: AbortSignal) => Promise<Identified>;
  private readonly options: AdapterControllerOptions;
  constructor(options: AdapterControllerOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.scanMs = options.scanMs ?? 20_000;
    this.operationMs = options.operationMs ?? 60_000;
    if (!Number.isFinite(this.scanMs) || this.scanMs < 1 || !Number.isFinite(this.operationMs) || this.operationMs < 1) throw new Error('Invalid adapter deadlines');
    this.identify = options.identify ?? identifyAdapter;
    this.removeRadio = options.central.watchState(radio => {
      if (this.disposed) return;
      this.publish({ radio });
      if (radio !== 'on' && ['scanning', 'connecting', 'identifying', 'ready'].includes(this.state.phase)) void this.release('error', radioIssue(radio));
    });
  }
  getState = (): AdapterState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(change: Partial<AdapterState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  private live(operation: Operation): boolean { return !this.disposed && this.generation === operation.generation && !operation.abort.signal.aborted; }
  private assertAccess(): void {
    if (this.disposed) throw new AdapterError('cancelled');
    if (!this.access || this.access.expiresAt <= this.now() || (this.expiryDeadlines.get(this.access.expiresAt) ?? 0) <= this.monotonicNow()) {
      if (this.access) this.expiredThrough = Math.max(this.expiredThrough, this.access.expiresAt);
      this.setAccess(null);
      throw new AdapterError('access_required');
    }
    if (!this.state.foreground) throw new AdapterError('backgrounded');
    if (this.cleanupFailed) throw new AdapterError('cleanup_failed');
  }
  setAccess(next: AdapterAccess): void {
    if (this.disposed) return;
    let valid = next && typeof next.scope === 'string' && next.scope.length > 0 && Number.isFinite(next.expiresAt) && next.expiresAt > this.now() && next.expiresAt > this.expiredThrough ? { ...next } : null;
    let deadline = 0;
    if (valid) {
      deadline = this.expiryDeadlines.get(valid.expiresAt) ?? this.monotonicNow() + Math.min(valid.expiresAt - this.now(), 8 * 60 * 60 * 1000);
      this.expiryDeadlines.set(valid.expiresAt, deadline);
      if (deadline <= this.monotonicNow()) {
        this.expiredThrough = Math.max(this.expiredThrough, valid.expiresAt);
        valid = null;
      }
    }
    if (valid?.scope === this.access?.scope && valid?.expiresAt === this.access?.expiresAt) return;
    const changedScope = valid?.scope !== this.access?.scope;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.access = valid;
    this.publish({ access: !!valid });
    if (changedScope) {
      void this.release(valid ? 'idle' : 'disconnected', valid ? null : 'access_required');
      this.publish({ candidates: [], selected: null });
    }
    if (valid) {
      // Keep the original elapsed deadline across both state republishing and
      // garage changes. The API's absolute session length is at most eight hours.
      this.expiryTimer = setTimeout(() => {
        // A later locale/notice/garage update may republish the same offline
        // session. Remember elapsed expiry even when its wall clock rolled back.
        this.expiredThrough = Math.max(this.expiredThrough, valid.expiresAt);
        this.setAccess(null);
      }, Math.max(0, deadline - this.monotonicNow()));
      (this.expiryTimer as unknown as { unref?: () => void }).unref?.();
    }
  }
  setForeground(foreground: boolean): void {
    if (this.disposed || this.state.foreground === foreground) return;
    this.publish({ foreground });
    if (!foreground) void this.release('disconnected', 'backgrounded');
    // Returning to the foreground does not scan, connect or submit any command.
  }
  private cleanupAction(action: () => Promise<void>): Promise<boolean> {
    return new Promise(resolve => {
      let finished = false;
      const done = (success: boolean) => { if (finished) return; finished = true; clearTimeout(timer); resolve(success); };
      const timer = setTimeout(() => done(false), this.operationMs);
      Promise.resolve().then(action).then(() => done(true), () => done(false));
    });
  }
  private failCleanup(): void {
    this.cleanupFailed = true;
    // Cleanup is a global connection invariant. Even a late failure from an old
    // generation must invalidate and close a replacement connection.
    void this.release('error', 'cleanup_failed');
  }
  private cleanupLate(action: () => Promise<void>): void {
    this.cleanup = this.cleanup.then(async () => {
      if (!await this.cleanupAction(action)) this.failCleanup();
    });
  }
  private release(phase: AdapterPhase, issue: AdapterIssue | null): Promise<void> {
    this.generation++;
    if (this.diagnostic) { this.diagnostic.issue = issue ?? 'connection_lost'; this.diagnostic.active = false; this.diagnostic.abort.abort(); this.diagnostic = null; }
    this.operation?.abort.abort(); this.operation = null;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    const stop = this.scanStop; const port = this.port; const channel = this.channel; const remove = this.removeDisconnect;
    this.scanStop = null; this.port = null; this.channel = null; this.removeDisconnect = null;
    remove?.();
    this.publish({ phase: this.cleanupFailed ? 'error' : phase, issue: this.cleanupFailed ? 'cleanup_failed' : issue, identity: null, connectedAt: null });
    this.cleanup = this.cleanup.then(async () => {
      let failure = false;
      if (stop && !await this.cleanupAction(stop)) failure = true;
      if (channel) { if (!await this.cleanupAction(() => channel.close())) failure = true; }
      else if (port && !await this.cleanupAction(() => port.close())) failure = true;
      if (failure) this.failCleanup();
    });
    return this.cleanup;
  }
  private async begin(): Promise<Operation> {
    this.assertAccess();
    if (inFlight(this.state.phase)) throw new AdapterError('connect_failed');
    const cleanup = this.release('disconnecting', null);
    const operation = { generation: this.generation, abort: new AbortController() };
    this.operation = operation;
    await cleanup;
    if (this.cleanupFailed) throw new AdapterError('cleanup_failed');
    if (!this.live(operation)) throw new AdapterError('cancelled');
    this.assertAccess(); this.publish({ phase: 'preparing' });
    return operation;
  }
  /** Observe late completion too: an abandoned successful native connect must be closed. */
  private bounded<T>(pending: Promise<T>, operation: Operation, timeout: AdapterIssue, late?: (value: T) => Promise<void>): Promise<T> {
    return new Promise<T>((accept, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (error: AdapterError | null, value?: T) => {
        if (settled) return;
        settled = true; if (timer) clearTimeout(timer);
        operation.abort.signal.removeEventListener('abort', aborted);
        if (error) reject(error); else accept(value!);
      };
      const aborted = () => finish(new AdapterError('cancelled'));
      operation.abort.signal.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(() => { finish(new AdapterError(timeout)); operation.abort.abort(); }, this.operationMs);
      pending.then(value => {
        if (settled || !this.live(operation)) {
          if (late) this.cleanupLate(() => late(value));
          finish(new AdapterError('cancelled')); return;
        }
        finish(null, value);
      }, error => finish(new AdapterError(adapterIssue(error))));
      if (!this.live(operation)) aborted();
    });
  }
  private async prepare(operation: Operation): Promise<void> {
    const radio = await this.bounded(this.options.central.prepare(operation.abort.signal), operation, 'bluetooth_unavailable');
    if (!this.live(operation)) throw new AdapterError('cancelled');
    this.assertAccess(); this.publish({ radio });
    if (radio !== 'on') throw new AdapterError(radioIssue(radio));
  }
  private async failed(operation: Operation | null, error: unknown): Promise<void> {
    // Explicit cancellation/scope change already published the correct replacement state.
    if (operation && operation.generation === this.generation) await this.release('error', adapterIssue(error));
  }
  async scan(): Promise<void> {
    let operation: Operation | null = null;
    try {
      operation = await this.begin();
      this.publish({ candidates: [], selected: null });
      await this.prepare(operation);
      const current = operation;
      this.publish({ phase: 'scanning', issue: null });
      const stop = await this.bounded(this.options.central.scan(candidate => {
        if (!this.live(current) || this.state.phase !== 'scanning') return;
        if (!candidate || typeof candidate.id !== 'string' || !candidate.id || candidate.id.length > 160 || /[\u0000-\u001f\u007f]/.test(candidate.id)) return;
        const safe: AdapterCandidate = { id: candidate.id, name: typeof candidate.name === 'string' ? candidate.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80) : null, rssi: typeof candidate.rssi === 'number' && Number.isFinite(candidate.rssi) && candidate.rssi >= -127 && candidate.rssi <= 20 ? candidate.rssi : null };
        const found = this.state.candidates.some(value => value.id === safe.id);
        if (!found && this.state.candidates.length >= 40) return;
        const candidates = found ? this.state.candidates.map(value => value.id === safe.id ? safe : value) : [...this.state.candidates, safe];
        candidates.sort((left, right) => (right.rssi ?? -128) - (left.rssi ?? -128));
        this.publish({ candidates });
      }, error => { if (this.live(current)) void this.failed(current, error); }, operation.abort.signal), operation, 'scan_failed', stopLate => stopLate());
      if (!this.live(operation)) { await stop(); return; }
      this.scanStop = stop;
      this.scanTimer = setTimeout(() => { if (this.live(current)) void this.stopScan(); }, this.scanMs);
    } catch (error) { await this.failed(operation, error); throw error; }
  }
  async stopScan(): Promise<void> {
    if (this.state.phase !== 'scanning' && this.state.phase !== 'preparing') return;
    await this.release('idle', null);
  }
  async connect(id: string): Promise<void> {
    this.assertAccess();
    const candidate = this.state.candidates.find(value => value.id === id) ?? (this.state.selected?.id === id ? this.state.selected : null);
    if (!candidate) throw new AdapterError('unsupported_adapter');
    let operation: Operation | null = null;
    try {
      operation = await this.begin();
      this.publish({ selected: candidate });
      await this.prepare(operation);
      this.publish({ phase: 'connecting' });
      const port = await this.bounded(this.options.central.connect(candidate, operation.abort.signal), operation, 'connect_timeout', portLate => portLate.close());
      if (!this.live(operation)) { await port.close(); return; }
      this.port = port;
      const current = operation;
      this.removeDisconnect = port.onDisconnected(() => { if (this.live(current)) void this.release('disconnected', 'connection_lost'); });
      this.assertAccess(); this.publish({ phase: 'identifying' });
      const identified = await this.bounded(this.identify(port, operation.abort.signal), operation, 'command_timeout', result => result.channel.close());
      if (!this.live(operation)) { await identified.channel.close(); return; }
      this.assertAccess(); this.channel = identified.channel;
      this.publish({ phase: 'ready', issue: null, identity: identified.identity, connectedAt: new Date(this.now()).toISOString() });
    } catch (error) { await this.failed(operation, error); throw error; }
  }
  async reconnect(): Promise<void> {
    this.assertAccess();
    const selected = this.state.selected;
    if (!selected || inFlight(this.state.phase) || this.state.phase === 'ready') throw new AdapterError('unsupported_adapter');
    await this.connect(selected.id);
  }
  async disconnect(): Promise<void> { await this.release('disconnected', null); }

  async runDiagnostic<T>(work: (session: DiagnosticCommandSession) => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.assertAccess();
    if (this.state.phase !== 'ready' || !this.channel || !this.state.identity || this.diagnostic || signal?.aborted) throw new AdapterError('command_failed');
    const generation = this.generation; const channel = this.channel;
    const lease: NonNullable<AdapterController['diagnostic']> = { abort: new AbortController(), active: true, issue: null }; this.diagnostic = lease;
    let inCommand = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const assert = () => {
      this.assertAccess();
      if (!lease.active || lease.abort.signal.aborted || this.diagnostic !== lease || generation !== this.generation || this.channel !== channel || this.state.phase !== 'ready') throw new AdapterError('connection_lost');
    };
    const stop = () => {
      if (this.diagnostic === lease && generation === this.generation) void this.release('disconnected', 'cancelled');
      else lease.abort.abort();
    };
    const session: DiagnosticCommandSession = Object.freeze({
      identity: Object.freeze({ ...this.state.identity }), signal: lease.abort.signal,
      command: async (command: Parameters<DiagnosticCommandSession['command']>[0]) => {
        assert();
        if (!isObdCommand(command) || inCommand) throw new AdapterError('command_failed');
        inCommand = true;
        try { const reply = await channel.command(command, { signal: lease.abort.signal, timeoutMs: 8_000 }); assert(); return reply; }
        finally { inCommand = false; }
      },
    });
    let rejectAbort: (() => void) | null = null;
    const interrupted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new AdapterError(lease.issue ?? 'cancelled'));
      lease.abort.signal.addEventListener('abort', rejectAbort, { once: true });
      timer = setTimeout(() => { reject(new AdapterError('command_timeout')); if (this.diagnostic === lease && generation === this.generation) void this.release('error', 'command_timeout'); }, 180_000);
    });
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    try {
      const result = await Promise.race([Promise.resolve().then(() => { assert(); return work(session); }), interrupted]);
      if (inCommand) throw new AdapterError('command_failed');
      assert(); return result;
    } catch (error) {
      if (generation === this.generation) await this.release('error', adapterIssue(error, 'invalid_response'));
      throw error;
    } finally {
      lease.active = false;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (rejectAbort) lease.abort.signal.removeEventListener('abort', rejectAbort);
      if (this.diagnostic === lease) this.diagnostic = null;
    }
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null; this.access = null;
    this.publish({ access: false, candidates: [], selected: null });
    const cleanup = this.release('disconnected', null);
    this.removeRadio(); this.disposed = true; this.listeners.clear();
    await cleanup; await this.options.central.dispose();
  }
}

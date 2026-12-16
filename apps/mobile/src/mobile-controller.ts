import type { LocalDiagnostic, Locale, ObdCapture, WorkshopMutationResult, WorkshopSnapshot } from '@dakzo/core';
import { failureCode, isAccessFailure, isCancelled, isUncertainFailure, MobileApiError } from './errors.ts';
import { MobileApi, normalizeServerOrigin, parseMobileCredential } from './mobile-api.ts';
import type { MobileCredential, MobileGarage, MobileLogin, MobileRegistration, MobileSession } from './mobile-api.ts';
import type { CachedAccount, DraftInput, DraftValues, LocalDraft, LocalRecordStore, StorageIdentity } from './storage/types.ts';

export function supportsAutomaticDraftSync(draft: LocalDraft): boolean {
  return draft.entity === 'customers' || (draft.entity === 'vehicles' && draft.kind === 'update' &&
    Object.keys(draft.values).length === 1 && typeof draft.values.notes === 'string');
}

export type MobilePreferences = { origin: string | null; locale: Locale };
export interface MobileVault {
  readPreferences(): Promise<MobilePreferences>;
  savePreferences(value: MobilePreferences): Promise<void>;
  readCredential(origin: string): Promise<MobileCredential | null>;
  saveCredential(value: MobileCredential): Promise<void>;
  removeCredential(origin: string): Promise<void>;
}
export type MobileStoreFactory = {
  open(identity: StorageIdentity): Promise<LocalRecordStore>;
  forget(identity: StorageIdentity): Promise<void>;
};
export type MobileState = {
  phase: 'starting' | 'configure' | 'signed_out' | 'online' | 'offline' | 'locked' | 'unavailable';
  origin: string | null;
  locale: Locale;
  session: MobileSession | null;
  selectedGarageId: string | null;
  snapshot: WorkshopSnapshot | null;
  drafts: LocalDraft[];
  verifiedAt: string | null;
  busy: string | null;
  notice: { code: string; kind: 'info' | 'error' | 'success' } | null;
};
export type MobileControllerOptions = {
  vault: MobileVault;
  stores: MobileStoreFactory;
  apiFactory?: (origin: string) => MobileApi;
  now?: () => number;
  defaultOrigin?: string;
  allowDevelopmentHttp?: boolean;
};

const anonymous = (registrationEnabled = false): MobileSession => ({ user: null, garages: [], registrationEnabled });
const permission = (entity: DraftInput['entity']) => ({ customers: 'customers:write', vehicles: 'vehicles:write', appointments: 'appointments:write', jobs: 'jobs:write' })[entity];
// Persist the exact authorization scope with the credential before replacing its
// cache. A crash between these writes cannot reopen an older privileged scope.
const offlineAccess = (garages: MobileGarage[]): string => JSON.stringify(garages.map(garage => [garage.id, garage.role, [...new Set(garage.permissions)].sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

/** Orchestrates explicit sends and retries for authorized customer and vehicle-note drafts. */
export class MobileController {
  private state: MobileState = { phase: 'starting', origin: null, locale: 'en', session: null, selectedGarageId: null, snapshot: null, drafts: [], verifiedAt: null, busy: null, notice: null };
  private listeners = new Set<() => void>();
  private api: MobileApi | null = null;
  private store: LocalRecordStore | null = null;
  private credential: MobileCredential | null = null;
  private generation = 0;
  private disposed = false;
  private explicitOffline = false;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;
  private options: MobileControllerOptions;
  constructor(options: MobileControllerOptions) { this.options = options; this.now = options.now ?? (() => Date.now()); }
  getState = (): MobileState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<MobileState>): void { if (this.disposed) return; this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(); }
  private makeApi(origin: string): MobileApi { return this.options.apiFactory?.(origin) ?? new MobileApi(origin, undefined, this.now, this.options.allowDevelopmentHttp); }
  private assertActive(): void {
    if (!this.credential || Date.parse(this.credential.expiresAt) <= this.now()) {
      this.publish({ phase: 'locked', session: null, snapshot: null, drafts: [], selectedGarageId: null, notice: { code: 'session_expired', kind: 'error' } });
      throw new MobileApiError('authentication_required', 401);
    }
    if (!this.store || !this.state.session?.user || this.state.session.user.id !== this.credential.userId || this.store.identity.origin !== this.state.origin || this.store.identity.userId !== this.credential.userId) throw new MobileApiError('authentication_required', 401);
  }
  private armExpiry(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    if (!this.credential) return;
    const delay = Math.max(0, Date.parse(this.credential.expiresAt) - this.now());
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      if (this.credential && Date.parse(this.credential.expiresAt) <= this.now()) { this.generation++; this.publish({ phase: 'locked', session: null, snapshot: null, drafts: [], selectedGarageId: null, notice: { code: 'session_expired', kind: 'error' } }); }
      else this.armExpiry();
    }, Math.min(delay, 2_147_000_000));
    // Node tests should not be held open solely by the native session lease.
    (this.expiryTimer as unknown as { unref?: () => void }).unref?.();
  }
  private async exclusive<T>(name: string, action: () => Promise<T>): Promise<T> {
    if (this.state.busy) throw new MobileApiError('request_in_progress', 409);
    this.publish({ busy: name, notice: null });
    try { return await action(); }
    catch (error) { if (!isCancelled(error)) this.publish({ notice: { code: failureCode(error), kind: 'error' } }); throw error; }
    finally { this.publish({ busy: null }); }
  }
  clearNotice(): void { this.publish({ notice: null }); }

  async start(): Promise<void> {
    await this.exclusive('starting', async () => {
      const preferences = await this.options.vault.readPreferences();
      const configured = preferences.origin ?? this.options.defaultOrigin;
      this.publish({ locale: preferences.locale });
      if (!configured) { this.publish({ phase: 'configure' }); return; }
      const origin = normalizeServerOrigin(configured, this.options.allowDevelopmentHttp);
      this.api = this.makeApi(origin); this.publish({ origin });
      const raw = await this.options.vault.readCredential(origin);
      if (raw) {
        const credential = parseMobileCredential(raw, origin); this.credential = credential; this.api.setCredential(credential); this.armExpiry();
        if (Date.parse(credential.expiresAt) <= this.now()) { this.publish({ phase: 'locked', notice: { code: 'session_expired', kind: 'error' } }); return; }
        this.store = await this.options.stores.open({ origin, userId: credential.userId });
        let cached = await this.store.readAccount();
        if (cached) {
          try { this.publish({ session: this.sessionFromCache(cached), selectedGarageId: cached.selectedGarageId ?? cached.garages[0]?.id ?? null, verifiedAt: cached.verifiedAt }); }
          catch { cached = null; } // A changed or unbound offline scope needs an online refresh.
        }
        try { await this.refreshVerified(); }
        catch (error) {
          if (isAccessFailure(error) || failureCode(error) === 'session_expired') { await this.lockRevoked(); return; }
          if (!cached || !this.state.session?.user) { this.publish({ phase: 'unavailable', snapshot: null, drafts: [], notice: { code: failureCode(error), kind: 'error' } }); return; }
          await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'using_saved_records', kind: 'info' } });
        }
      } else {
        try { const session = await this.api.session(); this.publish({ phase: 'signed_out', session }); }
        catch { this.publish({ phase: 'signed_out', session: anonymous(), notice: { code: 'service_unavailable', kind: 'error' } }); }
      }
    });
  }

  async configure(origin: string): Promise<void> {
    await this.exclusive('connecting', async () => {
      if (this.credential || this.state.session?.user) throw new MobileApiError('sign_out_first', 409);
      const next = normalizeServerOrigin(origin, this.options.allowDevelopmentHttp); this.generation++;
      await this.options.vault.savePreferences({ origin: next, locale: this.state.locale });
      await this.store?.close(); this.store = null; this.api = this.makeApi(next); this.explicitOffline = false;
      this.publish({ origin: next, session: null, snapshot: null, drafts: [], selectedGarageId: null, verifiedAt: null });
      const raw = await this.options.vault.readCredential(next);
      if (raw) { this.credential = parseMobileCredential(raw, next); this.api.setCredential(this.credential); this.armExpiry(); }
      if (this.credential && Date.parse(this.credential.expiresAt) > this.now()) { this.store = await this.options.stores.open({ origin: next, userId: this.credential.userId }); await this.refreshVerified(); }
      else { this.publish({ phase: 'signed_out', session: await this.api.session() }); }
    });
  }
  async setLocale(locale: Locale): Promise<void> {
    if (!['en', 'ar', 'fr'].includes(locale)) return;
    await this.options.vault.savePreferences({ origin: this.state.origin, locale }); this.publish({ locale });
  }

  private sessionFromCache(account: CachedAccount): MobileSession {
    if (!this.credential || account.user.id !== this.credential.userId || account.expiresAt !== this.credential.expiresAt || this.credential.offlineAccess !== offlineAccess(account.garages)) throw new MobileApiError('offline_access_unconfirmed');
    return { user: account.user, garages: account.garages, expiresAt: account.expiresAt, csrfToken: this.credential.csrfToken, registrationEnabled: false };
  }
  private async saveSession(session: MobileSession): Promise<void> {
    if (!session.user || !this.credential || session.user.id !== this.credential.userId || !session.expiresAt || !session.csrfToken || Date.parse(session.expiresAt) <= this.now()) throw new MobileApiError('authentication_required', 401);
    const credential = { ...this.credential, expiresAt: session.expiresAt, csrfToken: session.csrfToken, offlineAccess: offlineAccess(session.garages) };
    const selectedGarageId = session.garages.some(garage => garage.id === this.state.selectedGarageId) ? this.state.selectedGarageId : session.garages[0]?.id ?? null;
    const verifiedAt = new Date(this.now()).toISOString();
    // Fresh access replaces the displayed scope before any fallible disk write.
    // An unchanged scope keeps the current review visible during its preflight.
    const scopeChanged = this.state.session?.user?.id !== session.user.id || this.state.selectedGarageId !== selectedGarageId || offlineAccess(this.state.session?.garages ?? []) !== credential.offlineAccess;
    this.publish({ session, selectedGarageId, ...(scopeChanged ? { snapshot: null, drafts: [] } : {}) });
    try {
      await this.options.vault.saveCredential(credential);
      if (this.disposed) throw new MobileApiError('request_cancelled');
      if (!this.store) {
        const opened = await this.options.stores.open({ origin: credential.origin, userId: credential.userId });
        if (this.disposed) { await opened.close(); throw new MobileApiError('request_cancelled'); }
        this.store = opened;
      }
      await this.store.saveAccount({ user: session.user, garages: session.garages, expiresAt: session.expiresAt, verifiedAt, selectedGarageId });
      if (this.disposed) throw new MobileApiError('request_cancelled');
    } catch {
      if (this.disposed) throw new MobileApiError('request_cancelled');
      try { await this.lockRevoked(); } catch { /* Memory has already been cleared even if the vault is unavailable. */ }
      throw new MobileApiError('local_access_unavailable');
    }
    this.credential = credential; this.api?.setCredential(credential);
    this.publish({ verifiedAt }); this.armExpiry();
  }
  private async acceptLogin(result: MobileLogin): Promise<void> {
    if (!this.api || !this.state.origin || result.credential.origin !== this.state.origin || !result.session.user) throw new MobileApiError('invalid_response');
    this.generation++; await this.store?.close(); this.store = null;
    this.publish({ session: null, snapshot: null, drafts: [], selectedGarageId: null, verifiedAt: null });
    this.credential = result.credential; this.api.setCredential(result.credential);
    try { await this.saveSession(result.session); }
    catch (error) {
      try { await this.api.logout(); } catch { /* Server expiry remains bounded if revocation cannot be confirmed. */ }
      await this.options.vault.removeCredential(result.credential.origin); this.credential = null; this.api.setCredential(null); this.publish({ phase: 'signed_out', session: anonymous(result.session.registrationEnabled) }); throw error;
    }
    this.explicitOffline = false;
    try { await this.loadSnapshot(); this.publish({ phase: 'online', notice: { code: 'signed_in', kind: 'success' } }); }
    catch (error) { if (isAccessFailure(error)) { await this.lockRevoked(); throw error; } await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'using_saved_records', kind: 'info' } }); }
  }
  async login(email: string, password: string): Promise<void> {
    await this.exclusive('signing_in', async () => { if (!this.api) throw new MobileApiError('server_required', 400); await this.acceptLogin(await this.api.login(email.trim(), password)); });
  }
  async register(input: MobileRegistration): Promise<void> {
    await this.exclusive('signing_in', async () => { if (!this.api) throw new MobileApiError('server_required', 400); await this.acceptLogin(await this.api.register(input)); });
  }
  private async lockRevoked(): Promise<void> {
    this.generation++;
    const origin = this.state.origin; const store = this.store;
    this.credential = null; this.api?.setCredential(null); this.store = null; this.armExpiry();
    this.publish({ phase: 'locked', session: anonymous(this.state.session?.registrationEnabled), selectedGarageId: null, snapshot: null, drafts: [], notice: { code: 'sign_in_again', kind: 'error' } });
    try { if (origin) await this.options.vault.removeCredential(origin); }
    finally { try { await store?.lockAccess(); } finally { await store?.close(); } }
  }
  private async refreshVerified(): Promise<void> {
    if (!this.api) throw new MobileApiError('server_required', 400);
    const generation = this.generation;
    const session = await this.api.session();
    if (generation !== this.generation) throw new MobileApiError('request_cancelled');
    await this.saveSession(session);
    await this.loadSnapshot(); this.publish({ phase: 'online' });
  }
  private async loadSnapshot(): Promise<void> {
    this.assertActive();
    const garageId = this.state.selectedGarageId; const generation = this.generation;
    if (!garageId) { this.publish({ snapshot: null, drafts: [] }); return; }
    const snapshot = await this.api!.snapshot(garageId);
    if (generation !== this.generation || garageId !== this.state.selectedGarageId) throw new MobileApiError('request_cancelled');
    const garage = this.state.session!.garages.find(item => item.id === garageId)!;
    if (garage.role !== snapshot.role || [...garage.permissions].sort().join(',') !== [...snapshot.permissions].sort().join(',')) {
      const session = { ...this.state.session!, garages: this.state.session!.garages.map(item => item.id === garageId ? { ...item, role: snapshot.role, permissions: snapshot.permissions } : item) };
      await this.saveSession(session);
    }
    await this.store!.saveSnapshot(garageId, snapshot); await this.loadLocal();
  }
  private async loadLocal(): Promise<void> {
    this.assertActive(); const garageId = this.state.selectedGarageId; const generation = this.generation;
    if (!garageId) { this.publish({ snapshot: null, drafts: [] }); return; }
    const [snapshot, drafts] = await Promise.all([this.store!.readSnapshot(garageId), this.store!.listDrafts(garageId)]);
    if (generation !== this.generation || garageId !== this.state.selectedGarageId) throw new MobileApiError('request_cancelled');
    this.publish({ snapshot, drafts });
  }
  async refresh(): Promise<void> {
    await this.exclusive('refreshing', async () => {
      this.explicitOffline = false;
      try { await this.refreshVerified(); this.publish({ notice: { code: 'records_refreshed', kind: 'success' } }); }
      catch (error) {
        if (isAccessFailure(error)) { await this.lockRevoked(); return; }
        if (this.credential && this.state.session?.user && Date.parse(this.credential.expiresAt) > this.now()) { await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'using_saved_records', kind: 'info' } }); }
        else { this.publish({ phase: 'unavailable', snapshot: null, drafts: [] }); throw error; }
      }
    });
  }
  async resume(): Promise<void> {
    if (this.state.busy || !this.credential) return;
    try { this.assertActive(); } catch { return; }
    if (!this.explicitOffline) await this.refresh();
  }
  private pendingAutomaticDraft() {
    return this.state.drafts.find(draft => supportsAutomaticDraftSync(draft) &&
      draft.garageId === this.state.selectedGarageId && !draft.accessBlocked &&
      ['ready', 'sending', 'uncertain'].includes(draft.state));
  }
  async syncPendingDraft(): Promise<void> {
    if (this.state.busy || !this.credential || this.explicitOffline || !this.pendingAutomaticDraft()) return;
    const { origin, session, selectedGarageId } = this.state;
    if (this.state.phase === 'offline') await this.refresh();
    if (origin !== this.state.origin || session?.user?.id !== this.state.session?.user?.id ||
      selectedGarageId !== this.state.selectedGarageId) return;
    const draft = this.pendingAutomaticDraft();
    if (!this.state.busy && this.state.phase === 'online' && draft) await this.sendDraft(draft.id);
  }
  async queueAutomaticDraft(id: string): Promise<void> {
    await this.exclusive('saving_local', async () => {
      this.assertActive();
      const draft = await this.store!.readDraft(id);
      if (!draft || !supportsAutomaticDraftSync(draft) || draft.garageId !== this.state.selectedGarageId || draft.accessBlocked)
        throw new MobileApiError('permission_denied', 403);
      await this.store!.queueDraft(id);
      await this.loadLocal();
      this.publish({ notice: { code: 'draft_sync_queued', kind: 'success' } });
    });
  }
  async workOffline(): Promise<void> {
    await this.exclusive('opening_saved', async () => { this.assertActive(); this.explicitOffline = true; await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'offline_local_only', kind: 'info' } }); });
  }
  async selectGarage(garageId: string): Promise<void> {
    await this.exclusive('opening_garage', async () => {
      this.assertActive(); if (!this.state.session!.garages.some(item => item.id === garageId)) throw new MobileApiError('garage_forbidden', 403);
      this.generation++; this.publish({ selectedGarageId: garageId, snapshot: null, drafts: [] });
      const account = await this.store!.readAccount(); if (account) await this.store!.saveAccount({ ...account, selectedGarageId: garageId });
      if (this.state.phase === 'online') {
        try { await this.loadSnapshot(); } catch (error) { if (isAccessFailure(error)) { await this.lockRevoked(); return; } await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'using_saved_records', kind: 'info' } }); }
      } else await this.loadLocal();
    });
  }
  selectedGarage(): MobileGarage | null { return this.state.session?.garages.find(item => item.id === this.state.selectedGarageId) ?? null; }

  /** Narrow data-only bridge. Vehicle command capabilities never enter API/storage code. */
  private diagnosticContext(permission: 'diagnostics:read' | 'diagnostics:run') {
    this.assertActive();
    const garage = this.selectedGarage();
    if (!['online', 'offline'].includes(this.state.phase) || !garage?.permissions.includes(permission)) throw new MobileApiError('permission_denied', 403);
    const scope = () => JSON.stringify([this.generation, this.state.origin, this.state.session?.user?.id, this.state.selectedGarageId, this.selectedGarage()?.role, [...(this.selectedGarage()?.permissions ?? [])].sort()]);
    const token = scope(); const store = this.store!; const api = this.api!;
    const current = () => !this.disposed && token === scope() && store === this.store && ['online', 'offline'].includes(this.state.phase);
    return { garageId: garage.id, store, api, current, assert: () => {
      this.assertActive();
      if (!current()) throw new MobileApiError('request_cancelled');
    } };
  }
  async listDiagnostics(): Promise<LocalDiagnostic[]> {
    const context = this.diagnosticContext('diagnostics:read');
    const records = await context.store.listDiagnostics(context.garageId); context.assert(); return records;
  }
  async beginDiagnostic(capture: ObdCapture): Promise<LocalDiagnostic> {
    const context = this.diagnosticContext('diagnostics:run');
    const record = await context.store.beginDiagnostic(context.garageId, capture); context.assert(); return record;
  }
  async checkpointDiagnostic(capture: ObdCapture): Promise<LocalDiagnostic> {
    const context = this.diagnosticContext('diagnostics:run');
    const record = await context.store.checkpointDiagnostic(context.garageId, capture); context.assert(); return record;
  }
  async interruptDiagnostic(origin: string, userId: string, garageId: string, id: string): Promise<void> {
    this.assertActive();
    if (this.disposed || origin !== this.state.origin || userId !== this.state.session?.user?.id || !this.state.session.garages.some(garage => garage.id === garageId && garage.permissions.includes('diagnostics:read'))) return;
    await this.store!.interruptDiagnostic(garageId, id);
  }
  async refreshDiagnostics(): Promise<void> {
    const context = this.diagnosticContext('diagnostics:read');
    if (this.state.phase !== 'online' || this.explicitOffline) throw new MobileApiError('reconnect_before_send', 409);
    const seen = new Set<string>(); let cursor: string | undefined;
    try {
      // A bounded refresh of the most recent 1,000 records; older records remain on the server.
      for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
        const page = await context.api.diagnosticSessions(context.garageId, undefined, cursor); context.assert();
        for (const session of page.sessions) { if (seen.has(session.id)) throw new MobileApiError('invalid_response'); seen.add(session.id); }
        await context.store.cacheDiagnostics(context.garageId, page.sessions); context.assert();
        if (!page.nextCursor) break;
        if (page.nextCursor === cursor) throw new MobileApiError('invalid_response'); cursor = page.nextCursor;
      }
    } catch (error) { if (isAccessFailure(error) && context.current()) await this.lockRevoked(); throw error; }
  }
  async uploadDiagnostic(id: string): Promise<void> {
    await this.exclusive('sending', () => this.sendDiagnostic(id));
  }
  private async sendDiagnostic(id: string): Promise<void> {
    const context = this.diagnosticContext('diagnostics:run');
    if (this.state.phase !== 'online' || this.explicitOffline) throw new MobileApiError('reconnect_before_send', 409);
    let prepared = false;
    try {
      const session = await context.api.session(); context.assert();
      await this.saveSession(session); context.assert();
      const upload = await context.store.prepareDiagnosticUpload(context.garageId, id); prepared = true; context.assert();
      const result = await context.api.uploadDiagnostic(context.garageId, upload); context.assert();
      await context.store.markDiagnosticSent(context.garageId, id, result.session); context.assert();
    } catch (error) {
      if (prepared) {
        try {
          if (isUncertainFailure(error) || isCancelled(error) || isAccessFailure(error)) await context.store.markDiagnosticUncertain(context.garageId, id, failureCode(error));
          else await context.store.markDiagnosticRejected(context.garageId, id, failureCode(error));
        } catch { /* Revoked/closed storage is not reopened by a late HTTP result. */ }
      }
      if (isAccessFailure(error) && context.current()) await this.lockRevoked();
      throw error;
    }
  }

  async saveDraft(input: DraftInput): Promise<LocalDraft> {
    return this.exclusive('saving_local', async () => {
      this.assertActive(); const garage = this.selectedGarage();
      if (!garage || input.garageId !== garage.id || !garage.permissions.includes(permission(input.entity))) throw new MobileApiError('permission_denied', 403);
      const draft = await this.store!.saveDraft(input); await this.loadLocal();
      this.publish({ notice: { code: 'saved_on_device', kind: 'success' } }); return draft;
    });
  }
  async discardDraft(id: string): Promise<void> {
    await this.exclusive('discarding', async () => { this.assertActive(); const draft = await this.store!.readDraft(id); if (!draft || draft.garageId !== this.state.selectedGarageId) throw new MobileApiError('not_found', 404); await this.store!.discardDraft(id); await this.loadLocal(); });
  }
  async resolveConflict(id: string, values: DraftValues, version: number): Promise<LocalDraft> {
    return this.exclusive('reviewing', async () => {
      this.assertActive(); const draft = await this.store!.readDraft(id);
      if (!draft || draft.garageId !== this.state.selectedGarageId || this.state.phase !== 'online') throw new MobileApiError('refresh_before_review', 409);
      const resolved = await this.store!.resolveConflict(id, values, version); await this.loadLocal(); this.publish({ notice: { code: 'reviewed_local_change', kind: 'success' } }); return resolved;
    });
  }
  async sendDraft(id: string): Promise<WorkshopMutationResult | null> {
    return this.exclusive('sending', async () => {
      this.assertActive(); if (this.state.phase !== 'online' || this.explicitOffline) throw new MobileApiError('reconnect_before_send', 409);
      const store = this.store!; const generation = this.generation;
      let draft = await store.readDraft(id);
      if (!draft || draft.garageId !== this.state.selectedGarageId) throw new MobileApiError('not_found', 404);
      if (draft.state === 'applied') return draft.result;
      const wasUncertain = draft.state === 'uncertain' || draft.state === 'sending';
      let prepared = false; let confirmed: WorkshopMutationResult | null = null;
      try {
        const current = await this.api!.session();
        if (generation !== this.generation) throw new MobileApiError('request_cancelled');
        await this.saveSession(current);
        if (draft.garageId !== this.state.selectedGarageId) throw new MobileApiError('permission_denied', 403);
        draft = (await store.readDraft(id))!;
        if (!draft || draft.accessBlocked) throw new MobileApiError('permission_denied', 403);
        if (draft.state === 'local' || draft.state === 'rejected') draft = await store.queueDraft(id);
        const operation = await store.prepareDraft(id); prepared = true;
        if (operation.origin !== this.state.origin || operation.userId !== this.state.session!.user!.id || operation.garageId !== this.state.selectedGarageId) throw new MobileApiError('invalid_operation', 400);
        const result = await this.api!.mutate(operation.garageId, { path: operation.path, method: operation.method, body: operation.body as Record<string, unknown> & { operationId: string } });
        if (generation !== this.generation) throw new MobileApiError('request_cancelled');
        await store.markApplied(id, result); confirmed = result;
        try {
          await this.loadSnapshot(); this.publish({ notice: { code: result.replayed ? 'original_save_confirmed' : 'saved_to_garage', kind: 'success' } });
        } catch (error) {
          if (isAccessFailure(error)) await this.lockRevoked();
          else {
            try { await this.loadLocal(); this.publish({ phase: 'offline', notice: { code: 'saved_refresh_failed', kind: 'info' } }); }
            catch { this.publish({ phase: 'unavailable', snapshot: null, drafts: [], notice: { code: 'saved_refresh_failed', kind: 'error' } }); }
          }
        }
        return result;
      } catch (error) {
        if (confirmed) { this.publish({ phase: 'unavailable', snapshot: null, drafts: [], notice: { code: 'saved_refresh_failed', kind: 'error' } }); return confirmed; }
        if (isCancelled(error) || generation !== this.generation) return null;
        const code = failureCode(error);
        if (prepared || code === 'version_conflict') {
          try {
            if (isUncertainFailure(error) || wasUncertain && (isAccessFailure(error) || error instanceof MobileApiError && error.status === 429)) await store.markUncertain(id, code);
            else if (code === 'version_conflict') await store.markConflict(id, code);
            else await store.markRejected(id, code);
          } catch { this.publish({ phase: 'unavailable', snapshot: null, drafts: [], notice: { code: 'local_access_unavailable', kind: 'error' } }); return null; }
        }
        if (isAccessFailure(error)) await this.lockRevoked();
        else {
          if (code === 'version_conflict') { try { await this.loadSnapshot(); } catch { /* Preserve the entered local edit for later review. */ } }
          try { await this.loadLocal(); } catch { this.publish({ phase: 'unavailable', snapshot: null, drafts: [] }); }
          const networkFailure = error instanceof MobileApiError && isUncertainFailure(error);
          this.publish({ phase: networkFailure ? 'offline' : this.state.phase, notice: { code: prepared && networkFailure ? 'save_outcome_unknown' : code, kind: 'error' } });
        }
        return null;
      }
    });
  }
  async acceptInvitation(garageId: string, token: string): Promise<void> {
    await this.exclusive('joining', async () => { this.assertActive(); if (this.state.phase !== 'online') throw new MobileApiError('reconnect_before_send', 409); await this.api!.acceptInvitation(garageId, token); await this.refreshVerified(); this.publish({ notice: { code: 'invitation_accepted', kind: 'success' } }); });
  }
  /** Call only after the user has reviewed the local draft count and chosen to remove this account's device data. */
  async signOut(forgetOffline = false): Promise<void> {
    await this.exclusive('signing_out', async () => {
      const origin = this.state.origin; const identity = this.credential ? { origin: this.credential.origin, userId: this.credential.userId } : this.store?.identity;
      if (!forgetOffline && this.credential) await this.api!.logout();
      this.generation++;
      const store = this.store; this.store = null;
      this.credential = null; this.api?.setCredential(null); this.armExpiry(); this.explicitOffline = false;
      this.publish({ phase: 'signed_out', session: anonymous(this.state.session?.registrationEnabled), snapshot: null, drafts: [], selectedGarageId: null, verifiedAt: null, notice: { code: forgetOffline ? 'device_forgotten' : 'signed_out', kind: 'success' } });
      // Clearing sensitive UI does not depend on successful device cleanup.
      try { if (origin) await this.options.vault.removeCredential(origin); }
      finally {
        try { if (store) await store.clearAll(); }
        finally { await store?.close(); if (identity) await this.options.stores.forget(identity); }
      }
    });
  }
  async dispose(): Promise<void> {
    this.disposed = true; this.generation++; if (this.expiryTimer) clearTimeout(this.expiryTimer); this.api?.setCredential(null); await this.store?.close(); this.store = null; this.listeners.clear();
  }
}

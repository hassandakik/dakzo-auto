import { validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, DiagnosticSessionPage, DiagnosticUpload, DiagnosticUploadResult, Locale, WorkshopMutationResult, WorkshopSnapshot, WorkshopRole } from '@dakzo/core';
import { MobileApiError } from './errors.ts';
import { parseWorkshopMutation, parseWorkshopSnapshot } from './workshop-parse.ts';
import { validateDiagnosticSession } from './storage/diagnostic-validation.ts';

export type MobileUser = { id: string; email: string; displayName: string; locale: Locale };
export type MobileGarage = { id: string; name: string; currency: 'USD'; role: WorkshopRole; permissions: string[] };
export type MobileSession = { user: MobileUser | null; garages: MobileGarage[]; registrationEnabled: boolean; expiresAt?: string; csrfToken?: string };
export type MobileCredential = { origin: string; userId: string; accessToken: string; csrfToken: string; expiresAt: string; offlineAccess?: string };
export type MobileLogin = { session: MobileSession; credential: MobileCredential };
export type MobileRegistration = { email: string; password: string; displayName: string; locale: Locale; garageName?: string; invitation?: { garageId: string; token: string } };
export type MobileRequest = { path: string; method: 'POST' | 'PATCH'; body: Record<string, unknown> & { operationId: string } };
export type MobileFetch = (url: string, options: { method: string; headers: Record<string, string>; body?: string; credentials: 'omit'; redirect: 'error'; cache: 'no-store'; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; url?: string; redirected?: boolean; json(): Promise<unknown> }>;

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const text = (value: unknown, max = 200): value is string => typeof value === 'string' && Array.from(value).length > 0 && Array.from(value).length <= max;
const token = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const roles: WorkshopRole[] = ['owner', 'manager', 'technician', 'viewer'];
const bad = (): never => { throw new MobileApiError('invalid_response'); };

/** Production endpoints are HTTPS origins. Development HTTP is restricted to explicit local hosts. */
export function normalizeServerOrigin(value: string, allowDevelopmentHttp = false): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\u0000-\u0020\u007f]/.test(value.trim()) || !/^https?:\/\//i.test(value.trim())) throw new MobileApiError('invalid_server');
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new MobileApiError('invalid_server'); }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '') || !url.hostname) throw new MobileApiError('invalid_server');
  const host = url.hostname.toLowerCase();
  const privateIpv4 = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) && /^\d+\.\d+\.\d+\.\d+$/.test(host);
  const local = host === 'localhost' || host === '[::1]' || privateIpv4;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowDevelopmentHttp && local)) throw new MobileApiError('https_required');
  return url.origin;
}

export function parseMobileSession(value: unknown): MobileSession {
  if (!object(value) || typeof value.registrationEnabled !== 'boolean' || !Array.isArray(value.garages)) return bad();
  if (value.user === null) {
    if (value.garages.length || value.csrfToken !== undefined || value.expiresAt !== undefined) return bad();
    return { user: null, garages: [], registrationEnabled: value.registrationEnabled };
  }
  const user = value.user;
  if (!object(user) || !identifier(user.id) || !text(user.email, 254) || !text(user.displayName, 120) || !['en', 'ar', 'fr'].includes(String(user.locale)) || !token(value.csrfToken) || !date(value.expiresAt)) return bad();
  const ids = new Set<string>();
  const garages = value.garages.map(item => {
    if (!object(item) || !identifier(item.id) || !text(item.name, 160) || item.currency !== 'USD' || !roles.includes(item.role as WorkshopRole) || !Array.isArray(item.permissions) || !item.permissions.every(permission => text(permission, 100)) || ids.has(item.id)) return bad();
    ids.add(item.id);
    return { id: item.id, name: item.name, currency: 'USD' as const, role: item.role as WorkshopRole, permissions: [...item.permissions] as string[] };
  });
  return { user: { id: user.id, email: user.email, displayName: user.displayName, locale: user.locale as Locale }, garages, registrationEnabled: value.registrationEnabled, csrfToken: value.csrfToken, expiresAt: value.expiresAt };
}

export function parseMobileCredential(value: unknown, origin: string): MobileCredential {
  if (!object(value) || value.origin !== origin || !identifier(value.userId) || typeof value.accessToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.accessToken) || !token(value.csrfToken) || !date(value.expiresAt)) return bad();
  if (value.offlineAccess !== undefined && (typeof value.offlineAccess !== 'string' || value.offlineAccess.length > 128_000)) return bad();
  return { origin, userId: value.userId, accessToken: value.accessToken, csrfToken: value.csrfToken, expiresAt: value.expiresAt, ...(value.offlineAccess === undefined ? {} : { offlineAccess: value.offlineAccess as string }) };
}

/** Tokens never enter URLs, cookies, logs or SQLite. Credential persistence belongs to the vault. */
export class MobileApi {
  readonly origin: string;
  private credential: MobileCredential | null = null;
  private generation = 0;
  private reads = 0;
  private fetcher: MobileFetch;
  private now: () => number;
  constructor(origin: string, fetcher: MobileFetch = globalThis.fetch as MobileFetch, now = () => Date.now(), allowDevelopmentHttp = false) {
    this.origin = normalizeServerOrigin(origin, allowDevelopmentHttp);
    this.fetcher = fetcher; this.now = now;
  }
  setCredential(credential: MobileCredential | null): void {
    this.credential = credential ? parseMobileCredential(credential, this.origin) : null;
    this.generation++; this.reads++;
  }
  currentCredential(): MobileCredential | null { return this.credential ? { ...this.credential } : null; }
  credentialIsCurrent(): boolean { return !!this.credential && Date.parse(this.credential.expiresAt) > this.now(); }

  private async request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal, anonymous = false): Promise<unknown> {
    if (!/^\/api\/v1\/[a-zA-Z0-9_/?=&.-]+$/.test(path) || path.includes('..') || path.includes('//')) throw new MobileApiError('invalid_request');
    const generation = this.generation; const credential = anonymous ? null : this.credential;
    const controller = new AbortController(); const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    let timedOut = false; const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (credential) { headers.Authorization = 'Bearer ' + credential.accessToken; if (method !== 'GET') headers['X-CSRF-Token'] = credential.csrfToken; }
      const response = await this.fetcher(this.origin + path, { method, headers, credentials: 'omit', redirect: 'error', cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal });
      if (signal?.aborted || generation !== this.generation) throw new MobileApiError('request_cancelled');
      if (response.redirected || (response.url && new URL(response.url).origin !== this.origin)) throw new MobileApiError('invalid_response', response.status);
      let data: unknown;
      try { data = await response.json(); } catch { throw new MobileApiError(response.ok ? 'invalid_response' : 'service_unavailable', response.status); }
      if (signal?.aborted || generation !== this.generation) throw new MobileApiError('request_cancelled');
      if (!response.ok) {
        const code = object(data) && object(data.error) && typeof data.error.code === 'string' && /^[a-z0-9_]{1,80}$/.test(data.error.code) ? data.error.code : 'request_failed';
        throw new MobileApiError(code, response.status);
      }
      return data;
    } catch (error) {
      if (error instanceof MobileApiError) throw error;
      if (signal?.aborted || generation !== this.generation) throw new MobileApiError('request_cancelled');
      throw new MobileApiError(timedOut ? 'request_timeout' : 'network_error');
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
  }

  async session(signal?: AbortSignal): Promise<MobileSession> {
    const read = ++this.reads;
    const result = parseMobileSession(await this.request('/api/v1/mobile/auth/session', 'GET', undefined, signal));
    if (read !== this.reads) throw new MobileApiError('request_cancelled');
    if (result.user && this.credential && result.user.id !== this.credential.userId) throw new MobileApiError('invalid_response');
    if (result.user && this.credential) this.credential = { ...this.credential, csrfToken: result.csrfToken!, expiresAt: result.expiresAt! };
    return result;
  }
  private parseLogin(value: unknown): MobileLogin {
    const session = parseMobileSession(value);
    if (!object(value) || !session.user || value.tokenType !== 'Bearer' || typeof value.accessToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.accessToken)) return bad();
    return { session, credential: { origin: this.origin, userId: session.user.id, accessToken: value.accessToken, csrfToken: session.csrfToken!, expiresAt: session.expiresAt! } };
  }
  async login(email: string, password: string): Promise<MobileLogin> {
    this.generation++; this.reads++;
    return this.parseLogin(await this.request('/api/v1/mobile/auth/login', 'POST', { email, password }));
  }
  async register(input: MobileRegistration): Promise<MobileLogin> {
    this.generation++; this.reads++;
    return this.parseLogin(await this.request('/api/v1/mobile/auth/register', 'POST', input, undefined, true));
  }
  async logout(): Promise<void> { await this.request('/api/v1/mobile/auth/logout', 'POST', {}); this.setCredential(null); }
  async acceptInvitation(garageId: string, invitationToken: string): Promise<void> {
    if (!identifier(garageId) || !token(invitationToken)) throw new MobileApiError('invalid_input', 400);
    await this.request('/api/v1/auth/accept-invitation', 'POST', { garageId, token: invitationToken });
  }
  async snapshot(garageId: string, signal?: AbortSignal): Promise<WorkshopSnapshot> {
    if (!identifier(garageId)) throw new MobileApiError('invalid_input', 400);
    return parseWorkshopSnapshot(await this.request('/api/v1/garages/' + garageId + '/workshop', 'GET', undefined, signal), garageId);
  }
  async mutate(garageId: string, request: MobileRequest): Promise<WorkshopMutationResult> {
    if (!identifier(garageId) || !identifier(request.body.operationId) || !/^\/(customers|vehicles|jobs|appointments)(?:\/[0-9a-f-]{36}(?:\/(archive|check-in))?)?$/.test(request.path)) throw new MobileApiError('invalid_operation', 400);
    if (!this.credentialIsCurrent()) throw new MobileApiError('authentication_required', 401);
    return parseWorkshopMutation(await this.request('/api/v1/garages/' + garageId + '/workshop' + request.path, request.method, request.body));
  }
  async diagnosticSessions(garageId: string, vehicleId?: string, cursor?: string, signal?: AbortSignal): Promise<DiagnosticSessionPage> {
    if (!identifier(garageId) || vehicleId !== undefined && !identifier(vehicleId) || cursor !== undefined && !identifier(cursor)) throw new MobileApiError('invalid_input', 400);
    const query = [vehicleId ? 'vehicleId=' + vehicleId : '', cursor ? 'cursor=' + cursor : ''].filter(Boolean).join('&');
    const result = await this.request('/api/v1/garages/' + garageId + '/diagnostics' + (query ? '?' + query : ''), 'GET', undefined, signal);
    if (!object(result) || Object.keys(result).length !== 2 || !Array.isArray(result.sessions) || result.sessions.length > 50 || result.nextCursor !== null && !identifier(result.nextCursor)) return bad();
    let sessions: DiagnosticSession[];
    try { sessions = result.sessions.map(validateDiagnosticSession); } catch { return bad(); }
    if (new Set(sessions.map(session => session.id)).size !== sessions.length || sessions.some(session => session.garageId !== garageId || vehicleId && session.vehicleId !== vehicleId) || result.nextCursor !== null && result.nextCursor !== sessions.at(-1)?.id) return bad();
    return { sessions, nextCursor: result.nextCursor as string | null };
  }
  async diagnosticSession(garageId: string, id: string, signal?: AbortSignal): Promise<DiagnosticSession> {
    if (!identifier(garageId) || !identifier(id)) throw new MobileApiError('invalid_input', 400);
    const result = await this.request('/api/v1/garages/' + garageId + '/diagnostics/' + id, 'GET', undefined, signal);
    let session: DiagnosticSession;
    try { session = validateDiagnosticSession(result); } catch { return bad(); }
    if (session.garageId !== garageId || session.id !== id) return bad();
    return session;
  }
  async uploadDiagnostic(garageId: string, upload: DiagnosticUpload): Promise<DiagnosticUploadResult> {
    if (!identifier(garageId) || !identifier(upload.operationId)) throw new MobileApiError('invalid_input', 400);
    const capture = validateObdCapture(upload.capture);
    if (!this.credentialIsCurrent()) throw new MobileApiError('authentication_required', 401);
    const result = await this.request('/api/v1/garages/' + garageId + '/diagnostics', 'POST', { operationId: upload.operationId, capture });
    if (!object(result) || Object.keys(result).length !== 2 || typeof result.replayed !== 'boolean') return bad();
    let session: DiagnosticSession;
    try { session = validateDiagnosticSession(result.session); } catch { return bad(); }
    if (session.garageId !== garageId || session.id !== capture.id || JSON.stringify(session.capture) !== JSON.stringify(capture) || session.capturedBy !== this.credential?.userId) return bad();
    return { session, replayed: result.replayed };
  }
}

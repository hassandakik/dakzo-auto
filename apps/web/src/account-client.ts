import type { Locale } from '@dakzo/core';

export const garageRoles = ['owner', 'manager', 'technician', 'viewer'] as const;
export type GarageRole = typeof garageRoles[number];
export type AccountUser = { id: string; email: string; displayName: string; locale: Locale };
export type GarageAccount = { id: string; name: string; currency: 'USD'; role: GarageRole; permissions: string[] };
export type AccountSession = { user: AccountUser | null; garages: GarageAccount[]; registrationEnabled: boolean; csrfToken?: string };
export type GarageMember = { userId: string; email: string; displayName: string; role: GarageRole; joinedAt: string };
export type GarageInvitation = { invitation: { id: string; email: string; role: GarageRole; expiresAt: string }; token: string };

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const role = (value: unknown): value is GarageRole => garageRoles.some(item => item === value);
const locale = (value: unknown): value is Locale => value === 'en' || value === 'ar' || value === 'fr';
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const token = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(value);

export class AccountApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0) {
    super(code);
    this.name = 'AccountApiError';
    this.code = code;
    this.status = status;
  }
}

function invalidResponse(): never {
  throw new AccountApiError('invalid_response');
}

export function parseAccountSession(value: unknown): AccountSession {
  if (!record(value) || typeof value.registrationEnabled !== 'boolean' || !Array.isArray(value.garages)) return invalidResponse();
  if (value.user === null) {
    if (value.garages.length || value.csrfToken !== undefined) return invalidResponse();
    return { user: null, garages: [], registrationEnabled: value.registrationEnabled };
  }
  const user = value.user;
  if (!record(user) || !identifier(user.id) || !text(user.email, 254) || !text(user.displayName, 120) || !locale(user.locale) || !token(value.csrfToken)) return invalidResponse();
  const ids = new Set<string>();
  const garages = value.garages.map(item => {
    if (!record(item) || !identifier(item.id) || !text(item.name, 160) || item.currency !== 'USD' || !role(item.role) || !Array.isArray(item.permissions) || !item.permissions.every(permission => text(permission, 100)) || ids.has(item.id)) return invalidResponse();
    ids.add(item.id);
    return { id: item.id, name: item.name, currency: 'USD' as const, role: item.role, permissions: [...item.permissions] as string[] };
  });
  return { user: { id: user.id, email: user.email, displayName: user.displayName, locale: user.locale }, garages, csrfToken: value.csrfToken, registrationEnabled: value.registrationEnabled };
}

export function parseGarageMembers(value: unknown): GarageMember[] {
  if (!record(value) || !Array.isArray(value.members)) return invalidResponse();
  const ids = new Set<string>();
  return value.members.map(member => {
    if (!record(member) || !identifier(member.userId) || !text(member.email, 254) || !text(member.displayName, 120) || !role(member.role) || !date(member.joinedAt) || ids.has(member.userId)) return invalidResponse();
    ids.add(member.userId);
    return { userId: member.userId, email: member.email, displayName: member.displayName, role: member.role, joinedAt: member.joinedAt };
  });
}

function parseInvitation(value: unknown): GarageInvitation {
  if (!record(value) || !record(value.invitation) || !token(value.token)) return invalidResponse();
  const invitation = value.invitation;
  if (!identifier(invitation.id) || !text(invitation.email, 254) || !role(invitation.role) || !date(invitation.expiresAt)) return invalidResponse();
  return { invitation: { id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt }, token: value.token };
}

/** Authentication cookies stay HttpOnly. Only the session-bound CSRF value is held in memory. */
export class AccountApi {
  private csrfToken: string | undefined;
  private fetcher: typeof fetch;
  private sessionEpoch = 0;
  private sessionRead = 0;
  private authenticationChangeInFlight = false;
  constructor(fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.fetcher = fetcher;
  }

  async request(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
    try {
      const headers = new Headers({ Accept: 'application/json' });
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      if (method !== 'GET' && this.csrfToken) headers.set('X-CSRF-Token', this.csrfToken);
      const response = await this.fetcher(`/api/v1${path}`, {
        method, headers, credentials: 'same-origin', cache: 'no-store',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: controller.signal,
      });
      if (response.status === 204 && response.ok) return null;
      let data: unknown;
      try { data = await response.json(); }
      catch { throw new AccountApiError(response.ok ? 'invalid_response' : 'service_unavailable', response.status); }
      if (!response.ok) {
        const code = record(data) && record(data.error) && typeof data.error.code === 'string' && /^[a-z0-9_]{1,80}$/.test(data.error.code)
          ? data.error.code : response.status >= 500 ? 'service_unavailable' : 'request_failed';
        // Server messages may contain internal details. UI copy is selected from known error codes.
        throw new AccountApiError(code, response.status);
      }
      return data;
    } catch (error) {
      if (error instanceof AccountApiError) throw error;
      if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
      throw new AccountApiError(timedOut ? 'request_timeout' : 'network_error');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }

  private acceptSession(value: unknown): AccountSession {
    const session = parseAccountSession(value);
    this.csrfToken = session.csrfToken;
    return session;
  }
  async session(signal?: AbortSignal): Promise<AccountSession> {
    if (this.authenticationChangeInFlight) throw new DOMException('Session read superseded', 'AbortError');
    const epoch = this.sessionEpoch; const read = ++this.sessionRead;
    const superseded = () => signal?.aborted || epoch !== this.sessionEpoch || read !== this.sessionRead || this.authenticationChangeInFlight;
    let value: unknown;
    try { value = await this.request('/auth/session', 'GET', undefined, signal); }
    catch (error) { if (superseded()) throw new DOMException('Session read superseded', 'AbortError'); throw error; }
    if (superseded()) throw new DOMException('Session read superseded', 'AbortError');
    return this.acceptSession(value);
  }
  private async changeAuthentication(path: string, body: unknown): Promise<unknown> {
    if (this.authenticationChangeInFlight) throw new AccountApiError('request_in_progress');
    this.authenticationChangeInFlight = true; this.sessionEpoch++; this.sessionRead++;
    try { return await this.request(path, 'POST', body); }
    finally { this.authenticationChangeInFlight = false; this.sessionEpoch++; }
  }
  async login(email: string, password: string) { return this.acceptSession(await this.changeAuthentication('/auth/login', { email, password })); }
  async register(input: { email: string; password: string; displayName: string; garageName?: string; locale: Locale; invitation?: { garageId: string; token: string } }) { return this.acceptSession(await this.changeAuthentication('/auth/register', input)); }
  async logout() { await this.changeAuthentication('/auth/logout', {}); this.csrfToken = undefined; }
  async createGarage(name: string) { return this.request('/garages', 'POST', { name }); }
  async renameGarage(garageId: string, name: string) { return this.request(`/garages/${encodeURIComponent(garageId)}`, 'PATCH', { name }); }
  async members(garageId: string, signal?: AbortSignal) { return parseGarageMembers(await this.request(`/garages/${encodeURIComponent(garageId)}/members`, 'GET', undefined, signal)); }
  async changeRole(garageId: string, userId: string, nextRole: GarageRole) { return this.request(`/garages/${encodeURIComponent(garageId)}/members/${encodeURIComponent(userId)}`, 'PATCH', { role: nextRole }); }
  async removeMember(garageId: string, userId: string) { return this.request(`/garages/${encodeURIComponent(garageId)}/members/${encodeURIComponent(userId)}`, 'DELETE', {}); }
  async invite(garageId: string, email: string, invitedRole: GarageRole) { return parseInvitation(await this.request(`/garages/${encodeURIComponent(garageId)}/invitations`, 'POST', { email, role: invitedRole })); }
  async acceptInvitation(garageId: string, invitationToken: string) { return this.request('/auth/accept-invitation', 'POST', { garageId, token: invitationToken }); }
}

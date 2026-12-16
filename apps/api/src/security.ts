import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ApiError } from './errors.ts';

export const sessionCookieName = 'dakzo_session';
export const sessionDurationMs = 8 * 60 * 60 * 1000;
export const invitationDurationMs = 7 * 24 * 60 * 60 * 1000;
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export type SessionTransport = 'web' | 'native';
export type SessionCredential = { token: string | null; transport: SessionTransport };

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const csrfForSession = (token: string) => createHmac('sha256', token).update('DAKZO Auto session CSRF v1').digest('base64url');

export function hasSessionCookie(request: IncomingMessage): boolean {
  return request.headers.cookie?.split(';').some(value => value.trim().startsWith(`${sessionCookieName}=`)) ?? false;
}

export function readSessionCookie(request: IncomingMessage): string | null {
  const cookies = request.headers.cookie?.split(';').map(value => value.trim()).filter(value => value.startsWith(`${sessionCookieName}=`)) ?? [];
  if (cookies.length !== 1) return null;
  const value = cookies[0]!.slice(sessionCookieName.length + 1);
  return tokenPattern.test(value) ? value : null;
}

/** Authentication transports are explicit; an ambient cookie never supplies a bearer token. */
export function readSessionCredential(request: IncomingMessage, requiredTransport?: SessionTransport): SessionCredential {
  const authorization = request.headers.authorization;
  const count = request.rawHeaders?.filter((_, index) => index % 2 === 0 && request.rawHeaders[index]!.toLowerCase() === 'authorization').length ?? (authorization === undefined ? 0 : 1);
  const cookie = hasSessionCookie(request);
  const invalid = () => new ApiError(400, 'invalid_authentication', 'Use one valid authentication transport.');
  if (count > 1 || authorization !== undefined && (requiredTransport === 'web' || cookie)) throw invalid();
  if (requiredTransport === 'native' && cookie) throw invalid();
  if (authorization !== undefined) {
    if (typeof authorization !== 'string') throw invalid();
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
    if (!match) throw invalid();
    return { token: match[1]!, transport: 'native' };
  }
  return requiredTransport === 'native'
    ? { token: null, transport: 'native' }
    : { token: readSessionCookie(request), transport: 'web' };
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${sessionCookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${sessionDurationMs / 1000}${secure ? '; Secure' : ''}`;
}

export function expiredSessionCookie(secure: boolean): string {
  return `${sessionCookieName}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function validateOrigin(request: IncomingMessage, allowedOrigins: ReadonlySet<string>, required: boolean): void {
  const origin = request.headers.origin;
  if (origin === undefined && !required) return;
  if (typeof origin !== 'string' || !allowedOrigins.has(origin)) {
    throw new ApiError(403, 'origin_not_allowed', 'This request origin is not allowed.');
  }
}

export function validateCsrf(request: IncomingMessage, sessionToken: string): void {
  const value = request.headers['x-csrf-token'];
  const expected = csrfForSession(sessionToken);
  if (typeof value !== 'string' || !tokenPattern.test(value) || !timingSafeEqual(Buffer.from(value), Buffer.from(expected))) {
    throw new ApiError(403, 'csrf_invalid', 'Refresh the account page and try again.');
  }
}

export function normalizeAllowedOrigins(origins: readonly string[], secureOnly = false): Set<string> {
  if (!origins.length) throw new Error('At least one application origin is required.');
  return new Set(origins.map(origin => {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash || (secureOnly && parsed.protocol !== 'https:')) {
      throw new Error('APP_ORIGIN must be a full application origin without a path, query or credentials.');
    }
    return parsed.origin;
  }));
}

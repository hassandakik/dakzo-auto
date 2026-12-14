import { validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, DiagnosticSessionPage } from '@dakzo/core';
import { AccountApi, AccountApiError } from './account-client.ts';

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const cursorValue = id;
const invalid = (): never => { throw new AccountApiError('invalid_response'); };
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const notAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError'); };

export function parseDiagnosticSession(value: unknown, garageId: string, expected: { vehicleId?: string; captureId?: string } = {}): DiagnosticSession {
  if (!object(value) || !id(value.id) || !id(value.garageId) || !sameId(value.garageId, garageId) || !id(value.vehicleId) || !(value.jobId === null || id(value.jobId)) || !id(value.capturedBy)
    || typeof value.capturedByName !== 'string' || !value.capturedByName.trim() || value.capturedByName.length > 240 || /[\u0000-\u001f\u007f-\u009f]/.test(value.capturedByName)
    || typeof value.receivedAt !== 'string' || value.receivedAt.length > 35 || !Number.isFinite(Date.parse(value.receivedAt))) return invalid();
  let capture;
  try { capture = validateObdCapture(value.capture); } catch { return invalid(); }
  if (!sameId(value.id, capture.id) || !sameId(value.vehicleId, capture.vehicle.id) || value.jobId !== capture.jobId
    || expected.vehicleId && !sameId(value.vehicleId, expected.vehicleId) || expected.captureId && !sameId(value.id, expected.captureId)) return invalid();
  return {
    id: value.id, garageId: value.garageId, vehicleId: value.vehicleId, jobId: value.jobId,
    capturedBy: value.capturedBy, capturedByName: value.capturedByName, receivedAt: value.receivedAt, capture,
  };
}

export function parseDiagnosticPage(value: unknown, garageId: string, vehicleId?: string): DiagnosticSessionPage {
  if (!object(value) || !Array.isArray(value.sessions) || value.sessions.length > 50 || !(value.nextCursor === null || cursorValue(value.nextCursor))) return invalid();
  const sessions = value.sessions.map(session => parseDiagnosticSession(session, garageId, { vehicleId }));
  if (new Set(sessions.map(session => session.id.toLowerCase())).size !== sessions.length) return invalid();
  if (value.nextCursor !== null && !sameId(value.nextCursor, sessions.at(-1)?.id ?? '')) return invalid();
  return { sessions, nextCursor: value.nextCursor };
}

/** Browser access is read only and reuses HttpOnly cookies; no adapter or upload endpoint is exposed. */
export class DiagnosticsApi {
  private readonly account: AccountApi;
  constructor(account: AccountApi) { this.account = account; }
  async list(garageId: string, options: { vehicleId?: string; cursor?: string } = {}, signal?: AbortSignal): Promise<DiagnosticSessionPage> {
    if (!id(garageId) || options.vehicleId !== undefined && !id(options.vehicleId) || options.cursor !== undefined && !cursorValue(options.cursor)) throw new AccountApiError('invalid_input');
    notAborted(signal);
    const query = new URLSearchParams();
    if (options.vehicleId) query.set('vehicleId', options.vehicleId);
    if (options.cursor) query.set('cursor', options.cursor);
    const suffix = query.size ? '?' + query.toString() : '';
    const value = await this.account.request(`/garages/${encodeURIComponent(garageId)}/diagnostics${suffix}`, 'GET', undefined, signal);
    notAborted(signal);
    return parseDiagnosticPage(value, garageId, options.vehicleId);
  }
  async read(garageId: string, captureId: string, signal?: AbortSignal): Promise<DiagnosticSession> {
    if (!id(garageId) || !id(captureId)) throw new AccountApiError('invalid_input');
    notAborted(signal);
    const value = await this.account.request(`/garages/${encodeURIComponent(garageId)}/diagnostics/${encodeURIComponent(captureId)}`, 'GET', undefined, signal);
    notAborted(signal);
    return parseDiagnosticSession(value, garageId, { captureId });
  }
}

import { validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, ObdCapture } from '@dakzo/core';
import { fail, object, text, timestamp, uuid } from './validation.ts';

export function localCapture(value: unknown, allowRunning = false): ObdCapture {
  try { return validateObdCapture(value, { allowRunning }); }
  catch { return fail('invalid_diagnostic_capture'); }
}

/** Reject untrusted qualification flags and mismatched envelope/vehicle identities. */
export function validateDiagnosticSession(value: unknown): DiagnosticSession {
  const input = object(value);
  const keys = ['id', 'garageId', 'vehicleId', 'jobId', 'capturedBy', 'capturedByName', 'receivedAt', 'capture'];
  if (Object.keys(input).length !== keys.length || Object.keys(input).some(key => !keys.includes(key))) fail('invalid_diagnostic_session');
  const capture = localCapture(input.capture);
  const session: DiagnosticSession = {
    id: uuid(input.id), garageId: uuid(input.garageId), vehicleId: uuid(input.vehicleId),
    jobId: input.jobId === null ? null : uuid(input.jobId), capturedBy: uuid(input.capturedBy),
    capturedByName: text(input.capturedByName, 120), receivedAt: new Date(timestamp(input.receivedAt)).toISOString(), capture,
  };
  if (session.id !== capture.id || session.vehicleId !== capture.vehicle.id || session.jobId !== capture.jobId) fail('invalid_diagnostic_session');
  return session;
}

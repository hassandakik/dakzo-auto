import type { IncomingMessage } from 'node:http';
import { ApiError, invalidInput } from './errors.ts';
import { isGarageRole } from './permissions.ts';
import type { GarageRole } from './permissions.ts';
import { tokenPattern } from './security.ts';

export const maximumBodyBytes = 16 * 1024;
export type JsonObject = Record<string, unknown>;
export type InvitationInput = { garageId: string; token: string };

export async function readJson(request: IncomingMessage, maximumBytes = maximumBodyBytes): Promise<JsonObject> {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    request.resume();
    throw new ApiError(415, 'unsupported_media_type', 'Send this request as application/json.');
  }
  if (Number(request.headers['content-length'] ?? 0) > maximumBytes) {
    request.resume();
    throw new ApiError(413, 'body_too_large', 'The request is too large.');
  }
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('aborted', onAborted);
      request.off('error', onError);
      if (error) {
        request.once('error', () => {});
        request.resume();
        reject(error);
      } else resolve(Buffer.concat(chunks));
    };
    const onData = (chunk: Buffer) => {
      length += chunk.length;
      if (length > maximumBytes) finish(new ApiError(413, 'body_too_large', 'The request is too large.'));
      else chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onAborted = () => finish(new ApiError(400, 'invalid_json', 'The request body was incomplete.'));
    const onError = () => finish(new ApiError(400, 'invalid_json', 'The request body could not be read.'));
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('aborted', onAborted);
    request.once('error', onError);
  });
  let value: unknown;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new ApiError(400, 'invalid_json', 'The request body must be valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput('The request body must be an object.');
  return value as JsonObject;
}

export function allowFields(body: JsonObject, fields: readonly string[]): void {
  if (Object.keys(body).some(key => !fields.includes(key))) throw invalidInput('The request contains an unsupported field.');
}

export function textField(value: unknown, name: string, maximum = 100): string {
  if (typeof value !== 'string') throw invalidInput(`${name} is required.`);
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > maximum || /[\u0000-\u001f\u007f]/.test(trimmed)) throw invalidInput(`${name} must contain 1 to ${maximum} readable characters.`);
  return trimmed;
}

export function emailField(value: unknown): string {
  const email = textField(value, 'Email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw invalidInput('Enter a valid email address.');
  return email;
}

export function uuidField(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw invalidInput('A valid record identifier is required.');
  return value.toLowerCase();
}

export function roleField(value: unknown): GarageRole {
  if (!isGarageRole(value)) throw invalidInput('Choose a supported garage role.');
  return value;
}

export function localeField(value: unknown): 'en' | 'ar' | 'fr' {
  if (value === undefined) return 'en';
  if (value !== 'en' && value !== 'ar' && value !== 'fr') throw invalidInput('Choose English, Arabic or French.');
  return value;
}

export function invitationField(value: unknown): InvitationInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput('Invitation details are required.');
  const body = value as JsonObject;
  allowFields(body, ['garageId', 'token']);
  const garageId = uuidField(body.garageId);
  if (typeof body.token !== 'string' || !tokenPattern.test(body.token)) throw new ApiError(400, 'invalid_invitation', 'The invitation details are invalid.');
  return { garageId, token: body.token };
}

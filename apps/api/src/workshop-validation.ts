import { createHash } from 'node:crypto';
import type { WorkshopLineInput } from '@dakzo/core';
import { ApiError, invalidInput } from './errors.ts';
import { allowFields, emailField, textField, uuidField } from './validation.ts';
import type { JsonObject } from './validation.ts';

export const maximumCents = Number.MAX_SAFE_INTEGER;
export const failure = (code: string, message: string) => new ApiError(409, code, message);

export function integer(value: unknown, name: string, minimum = 0, maximum = maximumCents): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalidInput(`${name} must be a whole number between ${minimum} and ${maximum}.`);
  return value;
}

export function optionalText(value: unknown, name: string, maximum = 4000): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw invalidInput(`${name} must be text.`);
  const trimmed = value.trim();
  if ([...trimmed].length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) throw invalidInput(`${name} is too long or contains invalid characters.`);
  return trimmed;
}

export function nullableText(value: unknown, name: string, maximum: number): string | null {
  const result = optionalText(value, name, maximum);
  return result || null;
}

export function nullableId(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : uuidField(value);
}

export function optionalEmail(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : emailField(value);
}

export function timestamp(value: unknown, name: string): string {
  // A timezone is required so native clients cannot silently change appointment times.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw invalidInput(`${name} must be an ISO timestamp with a timezone.`);
  const [year, month, day, hour, minute, second] = value.slice(0, 19).split(/[-T:]/).map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year!, month! - 1, day!);
  calendar.setUTCHours(hour!, minute!, second!, 0);
  if (year! < 1886 || year! > 2100 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() + 1 !== month || calendar.getUTCDate() !== day || hour! > 23 || minute! > 59 || second! > 59) throw invalidInput(`${name} must be a valid calendar timestamp.`);
  return new Date(value).toISOString();
}

export function enumField<const Values extends readonly string[]>(value: unknown, name: string, values: Values): Values[number] {
  if (typeof value !== 'string' || !values.includes(value)) throw invalidInput(`Choose a supported ${name}.`);
  return value as Values[number];
}

export function versionField(body: JsonObject): number {
  return integer(body.version, 'Record version', 1);
}

export function operation(body: JsonObject, fields: readonly string[], versioned = false): { id: string; version?: number } {
  allowFields(body, ['operationId', ...(versioned ? ['version'] : []), ...fields]);
  return { id: uuidField(body.operationId), ...(versioned ? { version: versionField(body) } : {}) };
}

export function requireChange(body: JsonObject): void {
  if (!Object.keys(body).some(key => key !== 'operationId' && key !== 'version')) throw invalidInput('Supply at least one changed field.');
}

export function documentLines(value: unknown): { lines: Required<WorkshopLineInput>[]; totalCents: number } {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) throw invalidInput('A document needs between 1 and 50 lines.');
  let totalCents = 0;
  const lines = value.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidInput('Each document line must be an object.');
    const line = raw as JsonObject;
    allowFields(line, ['partId', 'description', 'quantity', 'unitPriceCents']);
    const quantity = integer(line.quantity, 'Line quantity', 1);
    const unitPriceCents = integer(line.unitPriceCents, 'Line price');
    const amount = quantity * unitPriceCents;
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(totalCents + amount)) throw invalidInput('The document total is too large.');
    totalCents += amount;
    return { partId: nullableId(line.partId), description: textField(line.description, 'Line description', 500), quantity, unitPriceCents };
  });
  return { lines, totalCents };
}

function stable(value: unknown, depth = 0): string {
  if (depth > 8) throw invalidInput('The request contains too many nested values.');
  if (Array.isArray(value)) return `[${value.map(item => stable(item, depth + 1)).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as JsonObject)[key], depth + 1)}`).join(',')}}`;
  return JSON.stringify(value);
}

export function requestHash(actorId: string, route: string, body: JsonObject): string {
  return createHash('sha256').update(stable({ actorId, route, body })).digest('hex');
}

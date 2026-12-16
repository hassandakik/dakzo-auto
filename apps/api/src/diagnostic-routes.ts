import type { IncomingMessage } from 'node:http';
import type { DiagnosticsService } from './diagnostics.ts';
import { invalidInput } from './errors.ts';
import { readJson, uuidField } from './validation.ts';

export async function diagnosticRoute(service: DiagnosticsService, actorId: string, request: IncomingMessage): Promise<{ status: number; data: unknown } | null> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const evidence = /^\/api\/v1\/garages\/([^/]+)\/diagnostics\/([^/]+)\/evidence(?:\/([^/]+))?$/.exec(url.pathname);
  if (evidence) {
    if (url.searchParams.size) throw invalidInput('Evidence does not accept query parameters.');
    const garage = uuidField(evidence[1]); const capture = uuidField(evidence[2]);
    const id = evidence[3] === undefined ? undefined : uuidField(evidence[3]);
    if (request.method === 'GET') return { status: 200, data: await service.evidence(actorId, garage, capture, id ? { verb: 'read', id } : { verb: 'list' }) };
    if (request.method === 'POST' && !id) return { status: 200, data: await service.evidence(actorId, garage, capture, { verb: 'add', body: await readJson(request, 400 * 1024) }) };
    if (request.method === 'DELETE' && id) return { status: 200, data: await service.evidence(actorId, garage, capture, { verb: 'remove', id }) };
    return null;
  }
  const match = /^\/api\/v1\/garages\/([^/]+)\/diagnostics(?:\/([^/]+))?$/.exec(url.pathname);
  if (!match) return null;
  const garageId = uuidField(match[1]); const captureId = match[2] === undefined ? undefined : uuidField(match[2]);
  const allowed = request.method === 'GET' && !captureId ? ['vehicleId', 'cursor'] : [];
  for (const key of url.searchParams.keys()) if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) throw invalidInput('The diagnostic query contains an unsupported or repeated parameter.');
  if (request.method === 'GET') {
    const vehicleId = url.searchParams.has('vehicleId') ? uuidField(url.searchParams.get('vehicleId')) : undefined;
    const cursor = url.searchParams.has('cursor') ? uuidField(url.searchParams.get('cursor')) : undefined;
    return { status: 200, data: captureId ? await service.read(actorId, garageId, captureId) : await service.list(actorId, garageId, { vehicleId, cursor }) };
  }
  if (request.method === 'POST' && !captureId) {
    // Only evidence upload has this cap; auth and workshop limits are unchanged.
    const body = await readJson(request, 300 * 1024);
    const result = await service.upload(actorId, garageId, body);
    return { status: result.replayed ? 200 : 201, data: result };
  }
  return null;
}

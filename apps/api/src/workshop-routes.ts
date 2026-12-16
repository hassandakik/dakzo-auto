import type { IncomingMessage } from 'node:http';
import type { WorkshopEntity } from '@dakzo/core';
import { invalidInput } from './errors.ts';
import { readJson, uuidField } from './validation.ts';
import { workshopEntities } from './workshop-queries.ts';
import { WorkshopService } from './workshop.ts';

export async function workshopRoute(service: WorkshopService, actorId: string, request: IncomingMessage): Promise<{ status: number; data: unknown } | null> {
  const url = new URL(request.url ?? '/', 'http://local.invalid');
  const match = /^\/api\/v1\/garages\/([^/]+)\/workshop(?:\/(.*))?$/.exec(url.pathname);
  if (!match) return null;
  const garageId = uuidField(match[1]);
  const method = request.method ?? 'GET';
  const tail = match[2] ?? '';
  if (method === 'GET' && !tail) return { status: 200, data: await service.snapshot(actorId, garageId) };
  if (method === 'GET' && tail === 'history') {
    if ([...url.searchParams.keys()].some(key => !['cursor', 'entityType', 'entityId'].includes(key))) throw invalidInput('The history query has an unsupported parameter.');
    const type = url.searchParams.get('entityType');
    if (type && !workshopEntities.includes(type as WorkshopEntity)) throw invalidInput('Choose a supported record type.');
    const query = {
      ...(type ? { entityType: type as WorkshopEntity } : {}),
      ...(url.searchParams.has('entityId') ? { entityId: uuidField(url.searchParams.get('entityId')) } : {}),
      ...(url.searchParams.has('cursor') ? { cursor: uuidField(url.searchParams.get('cursor')) } : {}),
    };
    return { status: 200, data: await service.history(actorId, garageId, query) };
  }
  const [collection, rawId, action, extra] = tail.split('/');
  if (extra !== undefined || !['POST', 'PATCH'].includes(method)) return null;
  const known = ['customers', 'vehicles', 'parts', 'jobs', 'appointments', 'stock-movements', 'estimates', 'invoices', 'payments'];
  if (!known.includes(collection ?? '')) return null;
  const id = rawId === undefined ? undefined : uuidField(rawId);
  // 50 lines of up to 500 Unicode characters fit; authentication bodies keep the 16 KiB cap.
  const body = await readJson(request, 128 * 1024);
  let data: unknown;
  if (collection === 'customers' || collection === 'vehicles' || collection === 'parts') {
    if (!id && !action && method === 'POST') data = await service.createSimple(actorId, garageId, collection, body);
    else if (id && !action && method === 'PATCH') data = await service.updateSimple(actorId, garageId, collection, id, body);
    else if (id && action === 'archive' && method === 'POST') data = await service.archiveSimple(actorId, garageId, collection, id, body);
    else return null;
  } else if (collection === 'jobs') {
    if (!id && !action && method === 'POST') data = await service.createJob(actorId, garageId, body);
    else if (id && !action && method === 'PATCH') data = await service.updateJob(actorId, garageId, id, body);
    else return null;
  } else if (collection === 'appointments') {
    if (!id && !action && method === 'POST') data = await service.createAppointment(actorId, garageId, body);
    else if (id && !action && method === 'PATCH') data = await service.updateAppointment(actorId, garageId, id, body);
    else if (id && action === 'check-in' && method === 'POST') data = await service.checkInAppointment(actorId, garageId, id, body);
    else return null;
  } else if (collection === 'stock-movements') {
    if (!id && !action && method === 'POST') data = await service.createStockMovement(actorId, garageId, body);
    else if (id && action === 'reverse' && method === 'POST') data = await service.reverseStockMovement(actorId, garageId, id, body);
    else return null;
  } else if (collection === 'estimates' || collection === 'invoices') {
    const kind = collection === 'estimates' ? 'estimate' : 'invoice';
    if (!id && !action && method === 'POST') data = await service.createDocument(actorId, garageId, kind, body);
    else if (id && !action && method === 'PATCH') data = await service.updateDocument(actorId, garageId, kind, id, body);
    else if (id && action === 'status' && kind === 'estimate' && method === 'POST') data = await service.estimateStatus(actorId, garageId, id, body);
    else if (id && action === 'convert' && kind === 'estimate' && method === 'POST') data = await service.convertEstimate(actorId, garageId, id, body);
    else if (id && action === 'issue' && kind === 'invoice' && method === 'POST') data = await service.issueInvoice(actorId, garageId, id, body);
    else if (id && action === 'void' && kind === 'invoice' && method === 'POST') data = await service.voidInvoice(actorId, garageId, id, body);
    else if (id && action === 'payments' && kind === 'invoice' && method === 'POST') data = await service.createPayment(actorId, garageId, id, body);
    else return null;
  } else if (collection === 'payments' && id && action === 'reverse' && method === 'POST') data = await service.reversePayment(actorId, garageId, id, body);
  else return null;
  return { status: method === 'POST' && !id ? 201 : 200, data };
}

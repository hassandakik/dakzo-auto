import type { DatabaseClient } from '@dakzo/database';
import { ApiError, invalidInput, notFound } from './errors.ts';
import { allowFields, uuidField } from './validation.ts';
import type { JsonObject } from './validation.ts';

export function parseTextEvidence(body: JsonObject) {
  allowFields(body, ['id', 'filename', 'content']);
  const id = uuidField(body.id);
  const { filename, content } = body;
  if (typeof filename !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}[.]txt$/.test(filename))
    throw invalidInput('Choose a plain-text .txt filename.');
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content, 'utf8') > 65536
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/u.test(content) || Buffer.from(content, 'utf8').toString('utf8') !== content)
    throw invalidInput('Evidence must be valid plain text and no larger than 64 KiB.');
  return { id, filename, content };
}

type Row = { id: string; filename: string; content: string | null; created_at: Date; removed_at: Date | null };
const metadata = (r: Row) => ({ id: r.id, filename: r.filename, createdAt: new Date(r.created_at).toISOString() });
const locate = async (client: DatabaseClient, garageId: string, captureId: string, evidenceId: string) =>
  (await client.query<Row>('SELECT id, filename, content, created_at, removed_at FROM diagnostic_text_evidence WHERE garage_id = $1 AND capture_id = $2 AND id = $3', [garageId, captureId, evidenceId])).rows[0];

export async function listTextEvidence(client: DatabaseClient, garageId: string, captureId: string) {
  const rows = await client.query<Row>('SELECT id, filename, created_at FROM diagnostic_text_evidence WHERE garage_id = $1 AND capture_id = $2 AND removed_at IS NULL ORDER BY slot', [garageId, captureId]);
  return { items: rows.rows.map(metadata) };
}
export async function readTextEvidence(client: DatabaseClient, garageId: string, captureId: string, evidenceId: string) {
  const existing = await locate(client, garageId, captureId, evidenceId);
  if (!existing || existing.content === null) throw notFound();
  return { ...metadata(existing), content: existing.content };
}
async function audit(client: DatabaseClient, garageId: string, actorId: string, captureId: string, evidenceId: string, action: string) {
  await client.query('INSERT INTO audit_events (garage_id, actor_user_id, action, entity_type, entity_id, details) VALUES ($1,$2,$3,\'diagnostic_text_evidence\',$4,jsonb_build_object(\'captureId\', $5::uuid))', [garageId, actorId, action, evidenceId, captureId]);
}
export async function addTextEvidence(client: DatabaseClient, garageId: string, captureId: string, actorId: string, input: ReturnType<typeof parseTextEvidence>) {
  const existing = await locate(client, garageId, captureId, input.id);
  if (existing) {
    if (existing.filename !== input.filename || existing.content !== input.content) throw new ApiError(409, 'idempotency_conflict', 'Evidence cannot be overwritten or restored.');
    return { item: metadata(existing), replayed: true };
  }
  const slots = await client.query<{ slot: number }>('SELECT COALESCE(MAX(slot),0) + 1 AS slot FROM diagnostic_text_evidence WHERE garage_id = $1 AND capture_id = $2', [garageId, captureId]);
  const slot = slots.rows[0]!.slot;
  if (slot > 8) throw new ApiError(409, 'evidence_limit', 'This scan has reached its lifetime evidence limit.');
  const inserted = await client.query<Row>('INSERT INTO diagnostic_text_evidence (id, garage_id, capture_id, slot, filename, content) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING RETURNING id, filename, created_at', [input.id, garageId, captureId, slot, input.filename, input.content]);
  if (!inserted.rows[0]) throw new ApiError(409, 'idempotency_conflict', 'Evidence could not be added with that identifier.');
  await audit(client, garageId, actorId, captureId, input.id, 'evidence_added');
  return { item: metadata(inserted.rows[0]), replayed: false };
}
export async function removeTextEvidence(client: DatabaseClient, garageId: string, captureId: string, actorId: string, evidenceId: string) {
  const existing = await locate(client, garageId, captureId, evidenceId);
  if (!existing) throw notFound();
  if (existing.removed_at) return { removed: true };
  await client.query('UPDATE diagnostic_text_evidence SET content = NULL, removed_at = clock_timestamp() WHERE garage_id = $1 AND capture_id = $2 AND id = $3', [garageId, captureId, evidenceId]);
  await audit(client, garageId, actorId, captureId, evidenceId, 'evidence_removed');
  return { removed: true };
}

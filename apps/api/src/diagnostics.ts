import { addTextEvidence, listTextEvidence, parseTextEvidence, readTextEvidence, removeTextEvidence } from './diagnostic-evidence.ts';
import { OBD_PROFILE_VERSION, validateObdCapture } from '@dakzo/core';
import type { DiagnosticSession, DiagnosticSessionPage, DiagnosticUploadResult, ObdCapture, WorkshopRole } from '@dakzo/core';
import type { Database, DatabaseClient } from '@dakzo/database';
import { ApiError, invalidInput, notFound } from './errors.ts';
import { hasPermission } from './permissions.ts';
import { allowFields, uuidField } from './validation.ts';
import type { JsonObject } from './validation.ts';
import { requestHash } from './workshop-validation.ts';

type SessionRow = {
  id: string; garage_id: string; vehicle_id: string; job_id: string | null;
  captured_by: string; captured_by_name: string; created_at: Date | string; result: unknown;
};
export type DiagnosticListQuery = { vehicleId?: string; cursor?: string };
const selectSession = `SELECT d.id, d.garage_id, d.vehicle_id, d.job_id, d.captured_by,
  u.display_name AS captured_by_name, d.created_at, d.result
  FROM diagnostic_sessions d JOIN users u ON u.id = d.captured_by`;
const session = (row: SessionRow): DiagnosticSession => {
  const capture = validateObdCapture(row.result);
  if (capture.id !== row.id || capture.vehicle.id !== row.vehicle_id || capture.jobId !== row.job_id) throw new Error('Stored diagnostic identity is inconsistent.');
  return { id: row.id, garageId: row.garage_id, vehicleId: row.vehicle_id, jobId: row.job_id, capturedBy: row.captured_by, capturedByName: row.captured_by_name, receivedAt: new Date(row.created_at).toISOString(), capture };
};

/** Persists received evidence only. This service cannot connect to a vehicle. */
export class DiagnosticsService {
  private database: Database;
  private allowFixtures: boolean;
  constructor(database: Database, options: { allowDiagnosticFixtures?: boolean } = {}) {
    this.database = database; this.allowFixtures = options.allowDiagnosticFixtures === true;
  }
  private async authorize(client: DatabaseClient, actorId: string, garageId: string, write: boolean): Promise<WorkshopRole> {
    // Same lock order as membership updates and workshop writes. Replays require
    // the actor's current membership and permission, not the original receipt.
    const garage = await client.query(`SELECT id FROM garages WHERE id = $1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [garageId]);
    if (!garage.rowCount) throw notFound();
    const memberships = await client.query<{ role: WorkshopRole }>('SELECT role FROM garage_memberships WHERE garage_id = $1 AND user_id = $2', [garageId, actorId]);
    const role = memberships.rows[0]?.role;
    if (!role) throw notFound();
    if (!hasPermission(role, write ? 'diagnostics:run' : 'diagnostics:read')) throw new ApiError(403, 'permission_denied', 'Your garage role does not allow this action.');
    return role;
  }
  list(actorId: string, garageId: string, query: DiagnosticListQuery = {}): Promise<DiagnosticSessionPage> {
    return this.database.withGarage(garageId, async client => {
      await this.authorize(client, actorId, garageId, false);
      if (query.cursor) {
        const cursor = await client.query('SELECT id FROM diagnostic_sessions WHERE garage_id = $1 AND id = $2 AND schema_version = 1 AND result->>\'profile\' = $3 AND ($4::uuid IS NULL OR vehicle_id = $4)', [garageId, query.cursor, OBD_PROFILE_VERSION, query.vehicleId ?? null]);
        if (!cursor.rowCount) throw notFound();
      }
      const rows = await client.query<SessionRow>(`${selectSession}
        WHERE d.garage_id = $1 AND d.schema_version = 1 AND d.result->>'profile' = $2
          AND ($3::uuid IS NULL OR d.vehicle_id = $3)
          AND ($4::uuid IS NULL OR (d.created_at, d.id) < (
            SELECT c.created_at, c.id FROM diagnostic_sessions c WHERE c.garage_id = $1 AND c.id = $4
          ))
        ORDER BY d.created_at DESC, d.id DESC LIMIT 51`, [garageId, OBD_PROFILE_VERSION, query.vehicleId ?? null, query.cursor ?? null]);
      const sessions = rows.rows.slice(0, 50).map(session);
      return { sessions, nextCursor: rows.rows.length > 50 ? sessions[sessions.length - 1]!.id : null };
    });
  }
  read(actorId: string, garageId: string, captureId: string): Promise<DiagnosticSession> {
    return this.database.withGarage(garageId, async client => {
      await this.authorize(client, actorId, garageId, false);
      const result = await client.query<SessionRow>(`${selectSession} WHERE d.garage_id = $1 AND d.id = $2 AND d.schema_version = 1 AND d.result->>'profile' = $3`, [garageId, captureId, OBD_PROFILE_VERSION]);
      if (!result.rows[0]) throw notFound();
      return session(result.rows[0]);
    });
  }
  evidence(actorId: string, garageId: string, captureId: string, action:
    { verb: 'list' } | { verb: 'read' | 'remove'; id: string } | { verb: 'add'; body: JsonObject }) {
    const input = action.verb === 'add' ? parseTextEvidence(action.body) : null;
    return this.database.withGarage(garageId, async client => {
      const role = await this.authorize(client, actorId, garageId, action.verb === 'add' || action.verb === 'remove');
      if (action.verb === 'remove' && role !== 'owner' && role !== 'manager')
        throw new ApiError(403, 'permission_denied', 'Only a garage owner or manager can remove evidence.');
      const capture = await client.query("SELECT 1 FROM diagnostic_sessions WHERE garage_id = $1 AND id = $2 AND schema_version = 1 AND result->>'profile' = $3", [garageId, captureId, OBD_PROFILE_VERSION]);
      if (!capture.rowCount) throw notFound();
      if (action.verb === 'list') return listTextEvidence(client, garageId, captureId);
      if (action.verb === 'read') return readTextEvidence(client, garageId, captureId, action.id);
      if (action.verb === 'remove') return removeTextEvidence(client, garageId, captureId, actorId, action.id);
      return addTextEvidence(client, garageId, captureId, actorId, input!);
    });
  }
  async upload(actorId: string, garageId: string, body: JsonObject): Promise<DiagnosticUploadResult> {
    allowFields(body, ['operationId', 'capture']);
    const operationId = uuidField(body.operationId);
    let capture: ObdCapture;
    try { capture = validateObdCapture(body.capture); }
    catch { throw new ApiError(400, 'invalid_diagnostic_capture', 'The diagnostic capture is invalid or incomplete.'); }
    if (capture.source === 'fixture' && !this.allowFixtures) throw new ApiError(400, 'fixture_not_allowed', 'Fixture captures are limited to isolated test environments.');
    const hash = requestHash(actorId, 'POST/diagnostics', { operationId, capture });
    try {
      return await this.database.withGarage(garageId, async client => {
        await this.authorize(client, actorId, garageId, true);
        const receipts = await client.query<{ request_hash: string; response: { session: DiagnosticSession } }>('SELECT request_hash, response FROM operation_receipts WHERE garage_id = $1 AND operation_id = $2', [garageId, operationId]);
        const receipt = receipts.rows[0];
        if (receipt) {
          if (receipt.request_hash !== hash) throw new ApiError(409, 'idempotency_conflict', 'This operation identifier has already been used for a different request.');
          return { session: receipt.response.session, replayed: true };
        }
        const vehicle = await client.query('SELECT id FROM vehicles WHERE garage_id = $1 AND id = $2', [garageId, capture.vehicle.id]);
        if (!vehicle.rowCount) throw notFound();
        if (capture.jobId) {
          const job = await client.query('SELECT id FROM jobs WHERE garage_id = $1 AND id = $2 AND vehicle_id = $3', [garageId, capture.jobId, capture.vehicle.id]);
          if (!job.rowCount) throw invalidInput('The job and vehicle must belong to this garage and match each other.');
        }
        // A historical snapshot must survive later workshop edits. The device
        // checks the selected snapshot at capture start; upload never edits VIN.
        await client.query(`INSERT INTO diagnostic_sessions (id, garage_id, vehicle_id, job_id, source, adapter_metadata, result, schema_version, captured_by, captured_at)
          VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, 1, $8, $9::timestamptz)`, [capture.id, garageId, capture.vehicle.id, capture.jobId, capture.source === 'fixture' ? 'simulation' : 'vehicle', JSON.stringify({ ...capture.adapter, protocol: capture.protocol, profile: capture.profile }), JSON.stringify(capture), actorId, capture.startedAt]);
        const created = await client.query<SessionRow>(`${selectSession} WHERE d.garage_id = $1 AND d.id = $2`, [garageId, capture.id]);
        const saved = session(created.rows[0]!);
        await client.query('INSERT INTO operation_receipts (garage_id, operation_id, request_hash, response) VALUES ($1, $2, $3, $4::jsonb)', [garageId, operationId, hash, JSON.stringify({ session: saved })]);
        return { session: saved, replayed: false };
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === '23505') throw new ApiError(409, 'diagnostic_exists', 'This capture identifier is already recorded. Retry with its original operation identifier.');
      if (code === '23503') throw invalidInput('The linked garage, vehicle or job is unavailable.');
      throw error;
    }
  }
}

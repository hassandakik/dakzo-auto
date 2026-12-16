import type { DatabaseClient } from '@dakzo/database';
import type { WorkshopEntity, WorkshopHistoryPage, WorkshopRole, WorkshopSnapshot } from '@dakzo/core';
import { ApiError } from './errors.ts';
import { permissionsFor, hasPermission } from './permissions.ts';
import { appointmentView, assigneeView, customerView, estimateView, eventView, groupLines, invoiceView, jobView, partView, paymentView, reversalView, stockView, vehicleView } from './workshop-data.ts';
import type { DbRow } from './workshop-data.ts';

export const workshopEntities: readonly WorkshopEntity[] = ['customers', 'vehicles', 'jobs', 'appointments', 'parts', 'stock-movements', 'estimates', 'invoices', 'payments', 'payment-reversals'];
const operationalEntities = workshopEntities.slice(0, 6);
export type HistoryQuery = { cursor?: string; entityType?: WorkshopEntity; entityId?: string };

export async function loadHistory(client: DatabaseClient, garageId: string, role: WorkshopRole, query: HistoryQuery = {}): Promise<WorkshopHistoryPage> {
  const allowed = hasPermission(role, 'invoices:read') ? workshopEntities : operationalEntities;
  if (query.entityType && !allowed.includes(query.entityType)) throw new ApiError(403, 'permission_denied', 'Your role cannot read this record history.');
  const result = await client.query<DbRow>(`
    SELECT a.id, a.actor_user_id, u.display_name AS actor_name, a.action, a.entity_type, a.entity_id, a.details, a.created_at
    FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.garage_id = $1 AND a.entity_type = ANY($2::text[])
      AND ($3::text IS NULL OR a.entity_type = $3)
      AND ($4::uuid IS NULL OR a.entity_id = $4)
      AND ($5::uuid IS NULL OR (a.created_at, a.id) < (
        SELECT cursor_event.created_at, cursor_event.id FROM audit_events cursor_event
        WHERE cursor_event.garage_id = $1 AND cursor_event.id = $5 AND cursor_event.entity_type = ANY($2::text[])
      ))
    ORDER BY a.created_at DESC, a.id DESC LIMIT 101
  `, [garageId, allowed, query.entityType ?? null, query.entityId ?? null, query.cursor ?? null]);
  const events = result.rows.slice(0, 100).map(eventView);
  return { events, nextCursor: result.rows.length > 100 ? events.at(-1)!.id : null };
}

/** Caller holds a garage SHARE lock. Mutations use UPDATE, preserving one coherent snapshot. */
export async function loadWorkshop(client: DatabaseClient, garageId: string, role: WorkshopRole, now: Date): Promise<WorkshopSnapshot> {
  // These are intentionally complete initial-workshop lists, not silently truncated pages.
  // History pagination is explicit. Large-workshop query paging is later scaling work.
  const customers = (await client.query<DbRow>('SELECT * FROM customers WHERE garage_id = $1 ORDER BY display_name, id', [garageId])).rows.map(customerView);
  const vehicles = (await client.query<DbRow>('SELECT * FROM vehicles WHERE garage_id = $1 ORDER BY make, model, id', [garageId])).rows.map(vehicleView);
  const jobs = (await client.query<DbRow>('SELECT * FROM jobs WHERE garage_id = $1 ORDER BY created_at DESC, id', [garageId])).rows.map(jobView);
  const appointments = (await client.query<DbRow>('SELECT * FROM appointments WHERE garage_id = $1 ORDER BY starts_at, id', [garageId])).rows.map(appointmentView);
  const parts = (await client.query<DbRow>(`
    SELECT p.*, COALESCE((SELECT SUM(m.delta::numeric) FROM stock_movements m WHERE m.garage_id = p.garage_id AND m.part_id = p.id), 0) AS quantity
    FROM parts p WHERE p.garage_id = $1 ORDER BY p.name, p.id
  `, [garageId])).rows.map(partView);
  const stockMovements = (await client.query<DbRow>(`
    SELECT m.*, reversed.id AS reversed_by_id FROM stock_movements m
    LEFT JOIN stock_movements reversed ON reversed.garage_id = m.garage_id AND reversed.reverses_id = m.id
    WHERE m.garage_id = $1 ORDER BY m.recorded_at DESC, m.id
  `, [garageId])).rows.map(stockView);
  const assignees = (await client.query<DbRow>(`
    SELECT m.user_id, u.display_name, m.role FROM garage_memberships m JOIN users u ON u.id = m.user_id
    WHERE m.garage_id = $1 ORDER BY u.display_name, m.user_id
  `, [garageId])).rows.map(assigneeView);

  let finance: WorkshopSnapshot['finance'] = null;
  if (hasPermission(role, 'invoices:read')) {
    const estimateLines = groupLines((await client.query<DbRow>('SELECT * FROM estimate_lines WHERE garage_id = $1 ORDER BY estimate_id, position, id', [garageId])).rows, 'estimate_id');
    const estimates = (await client.query<DbRow>(`
      SELECT e.*, i.id AS converted_invoice_id FROM estimates e LEFT JOIN invoices i ON i.garage_id = e.garage_id AND i.estimate_id = e.id
      WHERE e.garage_id = $1 ORDER BY e.created_at DESC, e.id
    `, [garageId])).rows.map(row => estimateView(row, estimateLines.get(row.id as string) ?? []));
    const invoiceLines = groupLines((await client.query<DbRow>('SELECT * FROM invoice_lines WHERE garage_id = $1 ORDER BY invoice_id, position, id', [garageId])).rows, 'invoice_id');
    const invoices = (await client.query<DbRow>(`
      SELECT i.*, COALESCE((SELECT SUM(p.amount_cents::numeric) FROM payments p
        WHERE p.garage_id = i.garage_id AND p.invoice_id = i.id
        AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.garage_id = p.garage_id AND r.payment_id = p.id)), 0) AS paid_cents
      FROM invoices i WHERE i.garage_id = $1 ORDER BY i.created_at DESC, i.id
    `, [garageId])).rows.map(row => invoiceView(row, invoiceLines.get(row.id as string) ?? []));
    const payments = (await client.query<DbRow>(`
      SELECT p.*, r.id AS reversal_id FROM payments p LEFT JOIN payment_reversals r ON r.garage_id = p.garage_id AND r.payment_id = p.id
      WHERE p.garage_id = $1 ORDER BY p.recorded_at DESC, p.id
    `, [garageId])).rows.map(paymentView);
    const paymentReversals = (await client.query<DbRow>(`
      SELECT r.*, p.invoice_id FROM payment_reversals r JOIN payments p ON p.garage_id = r.garage_id AND p.id = r.payment_id
      WHERE r.garage_id = $1 ORDER BY r.recorded_at DESC, r.id
    `, [garageId])).rows.map(reversalView);
    finance = { estimates, invoices, payments, paymentReversals };
  }
  return { garageId, role, permissions: permissionsFor(role), capturedAt: now.toISOString(), customers, vehicles, jobs, appointments, parts, stockMovements, assignees, finance, history: await loadHistory(client, garageId, role) };
}

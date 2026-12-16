import type { Database } from './database.ts';
import { applicationTables, quoteRole } from './tables.ts';
import { lockDatabaseSetup } from './setup-lock.ts';

export async function grantRuntimePrivileges(database: Database, role: string): Promise<void> {
  const target = quoteRole(role);
  await database.transaction(async client => {
    await lockDatabaseSetup(client);
    const found = await client.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolreplication: boolean; has_role_membership: boolean }>(
      'SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, EXISTS (SELECT 1 FROM pg_auth_members membership WHERE membership.member = r.oid) AS has_role_membership FROM pg_roles r WHERE rolname = $1', [role],
    );
    const privileges = found.rows[0];
    if (!privileges || privileges.rolsuper || privileges.rolbypassrls || privileges.rolcreaterole || privileges.rolcreatedb || privileges.rolreplication || privileges.has_role_membership) {
      throw new Error('Create a separate limited PostgreSQL runtime role before granting application access.');
    }
    const tables = applicationTables.map(table => `public.${table}`).join(', ');
    await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await client.query(`REVOKE ALL ON SCHEMA public FROM ${target}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${target}`);
    await client.query(`REVOKE ALL ON TABLE ${tables} FROM PUBLIC`);
    await client.query(`REVOKE ALL ON TABLE ${tables} FROM ${target}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE ON public.users, public.garages TO ${target}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.sessions, public.garage_memberships, public.garage_invitations TO ${target}`);
    await client.query(`GRANT SELECT, INSERT ON public.audit_events, public.stock_movements, public.payments, public.payment_reversals, public.operation_receipts, public.diagnostic_sessions TO ${target}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE ON public.customers, public.vehicles, public.jobs, public.appointments, public.parts, public.estimates, public.estimate_lines, public.invoices, public.invoice_lines TO ${target}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE ON public.document_counters TO ${target}`);
    await client.query(`GRANT SELECT, INSERT ON public.diagnostic_text_evidence TO ${target}`);
    await client.query(`GRANT UPDATE (content, removed_at) ON public.diagnostic_text_evidence TO ${target}`);
    await client.query(`GRANT DELETE ON public.estimate_lines, public.invoice_lines TO ${target}`);
  });
}

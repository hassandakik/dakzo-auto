export const identityTables = ['users', 'sessions', 'garages', 'garage_memberships'] as const;

export const tenantTables = [
  'garage_invitations', 'audit_events', 'customers', 'vehicles', 'jobs',
  'appointments', 'parts', 'stock_movements', 'estimates', 'estimate_lines',
  'invoices', 'invoice_lines', 'payments', 'diagnostic_sessions', 'diagnostic_text_evidence',
  'operation_receipts', 'document_counters', 'payment_reversals',
] as const;

export const applicationTables = [...identityTables, ...tenantTables] as const;

export function quoteRole(role: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
    throw new TypeError('Database role must be a lowercase PostgreSQL identifier.');
  }
  return `"${role}"`;
}

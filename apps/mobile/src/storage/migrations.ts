/** Applied SQL is retained verbatim, so changing an already applied migration fails closed. */
export const localMigrations = [
  {
    version: 1,
    sql: `
CREATE TABLE local_identity (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  origin TEXT NOT NULL,
  user_id TEXT NOT NULL,
  account_json TEXT CHECK (account_json IS NULL OR json_valid(account_json))
);
CREATE TABLE garage_access (
  garage_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);
CREATE TABLE local_snapshots (
  garage_id TEXT PRIMARY KEY REFERENCES garage_access(garage_id) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  history_cursor TEXT
);
CREATE TABLE local_records (
  garage_id TEXT NOT NULL REFERENCES garage_access(garage_id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('customers', 'vehicles', 'jobs', 'appointments', 'parts', 'stock-movements', 'estimates', 'invoices', 'payments', 'payment-reversals', 'assignees', 'history')),
  record_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  PRIMARY KEY (garage_id, entity, record_id)
);
CREATE TABLE local_drafts (
  id TEXT PRIMARY KEY,
  garage_id TEXT NOT NULL REFERENCES garage_access(garage_id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('customers', 'vehicles', 'appointments', 'jobs')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'update')),
  record_id TEXT,
  base_version INTEGER,
  values_json TEXT NOT NULL CHECK (json_valid(values_json)),
  operation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('local', 'ready', 'sending', 'uncertain', 'conflict', 'rejected', 'applied')),
  access_blocked INTEGER NOT NULL DEFAULT 0 CHECK (access_blocked IN (0, 1)),
  ever_uncertain INTEGER NOT NULL DEFAULT 0 CHECK (ever_uncertain IN (0, 1)),
  dependencies_json TEXT NOT NULL CHECK (json_valid(dependencies_json)),
  error_code TEXT,
  prepared_json TEXT CHECK (prepared_json IS NULL OR json_valid(prepared_json)),
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((kind = 'create' AND record_id IS NULL AND base_version IS NULL) OR (kind = 'update' AND record_id IS NOT NULL AND base_version >= 1)),
  CHECK (state NOT IN ('sending', 'uncertain', 'applied') OR prepared_json IS NOT NULL),
  CHECK (state != 'applied' OR result_json IS NOT NULL)
);
CREATE INDEX local_drafts_garage ON local_drafts(garage_id, created_at, id);
CREATE TABLE local_mappings (
  local_id TEXT PRIMARY KEY,
  garage_id TEXT NOT NULL REFERENCES garage_access(garage_id) ON DELETE CASCADE,
  entity TEXT NOT NULL CHECK (entity IN ('customers', 'vehicles', 'appointments', 'jobs')),
  server_id TEXT NOT NULL,
  server_version INTEGER,
  UNIQUE (garage_id, entity, server_id)
);
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE local_diagnostics (
  capture_id TEXT PRIMARY KEY,
  garage_id TEXT NOT NULL REFERENCES garage_access(garage_id) ON DELETE CASCADE,
  vehicle_id TEXT NOT NULL,
  captured_by TEXT NOT NULL,
  capture_json TEXT NOT NULL CHECK (json_valid(capture_json)),
  operation_id TEXT NOT NULL UNIQUE,
  upload_state TEXT NOT NULL CHECK (upload_state IN ('local', 'sending', 'uncertain', 'sent', 'rejected')),
  ever_uncertain INTEGER NOT NULL DEFAULT 0 CHECK (ever_uncertain IN (0, 1)),
  error_code TEXT,
  server_session_json TEXT CHECK (server_session_json IS NULL OR json_valid(server_session_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (upload_state != 'sent' OR server_session_json IS NOT NULL)
);
CREATE INDEX local_diagnostics_garage_vehicle ON local_diagnostics(garage_id, vehicle_id, created_at DESC, capture_id DESC);
`,
  },
] as const;

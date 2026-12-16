CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  password_hash text NOT NULL CHECK (char_length(password_hash) BETWEEN 1 AND 1000),
  locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'ar', 'fr')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX sessions_user_id_idx ON public.sessions(user_id);
CREATE INDEX sessions_expiry_idx ON public.sessions(expires_at);

CREATE TABLE public.garages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.garage_memberships (
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'technician', 'viewer')),
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (garage_id, user_id)
);
CREATE INDEX garage_memberships_user_idx ON public.garage_memberships(user_id, garage_id);

CREATE TABLE public.garage_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'technician', 'viewer')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES public.users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))
);
CREATE INDEX garage_invitations_scope_idx ON public.garage_invitations(garage_id, email, created_at);

CREATE TABLE public.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES public.users(id),
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 120),
  entity_type text NOT NULL CHECK (char_length(entity_type) BETWEEN 1 AND 80),
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id)
);
CREATE INDEX audit_events_scope_idx ON public.audit_events(garage_id, created_at DESC, id);

CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 160),
  email text,
  phone text,
  notes text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id)
);
CREATE INDEX customers_scope_name_idx ON public.customers(garage_id, display_name);

CREATE TABLE public.vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  make text NOT NULL CHECK (char_length(btrim(make)) BETWEEN 1 AND 80),
  model text NOT NULL CHECK (char_length(btrim(model)) BETWEEN 1 AND 120),
  model_year integer NOT NULL CHECK (model_year BETWEEN 1886 AND 2100),
  vin text CHECK (vin IS NULL OR vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  registration_number text,
  notes text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  FOREIGN KEY (garage_id, customer_id) REFERENCES public.customers(garage_id, id)
);
CREATE INDEX vehicles_scope_customer_idx ON public.vehicles(garage_id, customer_id);
CREATE UNIQUE INDEX vehicles_scope_vin_idx ON public.vehicles(garage_id, vin) WHERE vin IS NOT NULL;

CREATE TABLE public.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL,
  reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'inspection' CHECK (status IN ('inspection', 'working', 'ready', 'closed', 'cancelled')),
  assigned_user_id uuid,
  complaint text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, id, vehicle_id),
  UNIQUE (garage_id, reference),
  FOREIGN KEY (garage_id, vehicle_id) REFERENCES public.vehicles(garage_id, id),
  FOREIGN KEY (garage_id, assigned_user_id) REFERENCES public.garage_memberships(garage_id, user_id) ON DELETE SET NULL (assigned_user_id)
);
CREATE INDEX jobs_scope_status_idx ON public.jobs(garage_id, status, created_at);
CREATE INDEX jobs_scope_vehicle_idx ON public.jobs(garage_id, vehicle_id);

CREATE TABLE public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL,
  job_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  service text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'cancelled')),
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  FOREIGN KEY (garage_id, vehicle_id) REFERENCES public.vehicles(garage_id, id),
  FOREIGN KEY (garage_id, job_id, vehicle_id) REFERENCES public.jobs(garage_id, id, vehicle_id)
);
CREATE INDEX appointments_scope_time_idx ON public.appointments(garage_id, starts_at);

CREATE TABLE public.parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  sku text NOT NULL CHECK (char_length(btrim(sku)) BETWEEN 1 AND 100),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  unit_price_cents bigint NOT NULL DEFAULT 0 CHECK (unit_price_cents BETWEEN 0 AND 9007199254740991),
  minimum_quantity bigint NOT NULL DEFAULT 0 CHECK (minimum_quantity BETWEEN 0 AND 9007199254740991),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, sku)
);

CREATE TABLE public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  part_id uuid NOT NULL,
  job_id uuid,
  delta bigint NOT NULL CHECK (delta <> 0 AND delta BETWEEN -9007199254740991 AND 9007199254740991),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 160),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 160),
  recorded_by uuid REFERENCES public.users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, idempotency_key),
  FOREIGN KEY (garage_id, part_id) REFERENCES public.parts(garage_id, id),
  FOREIGN KEY (garage_id, job_id) REFERENCES public.jobs(garage_id, id)
);
CREATE INDEX stock_movements_scope_part_idx ON public.stock_movements(garage_id, part_id, recorded_at);

CREATE TABLE public.estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'void')),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  total_cents bigint NOT NULL DEFAULT 0 CHECK (total_cents BETWEEN 0 AND 9007199254740991),
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, reference),
  FOREIGN KEY (garage_id, job_id) REFERENCES public.jobs(garage_id, id)
);

CREATE TABLE public.estimate_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  estimate_id uuid NOT NULL,
  part_id uuid,
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 500),
  quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 9007199254740991),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  FOREIGN KEY (garage_id, estimate_id) REFERENCES public.estimates(garage_id, id),
  FOREIGN KEY (garage_id, part_id) REFERENCES public.parts(garage_id, id),
  CHECK (quantity::numeric * unit_price_cents <= 9007199254740991)
);
CREATE INDEX estimate_lines_scope_estimate_idx ON public.estimate_lines(garage_id, estimate_id, position);

CREATE TABLE public.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'void')),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  total_cents bigint NOT NULL DEFAULT 0 CHECK (total_cents BETWEEN 0 AND 9007199254740991),
  customer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(customer_snapshot) = 'object'),
  vehicle_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(vehicle_snapshot) = 'object'),
  issued_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, reference),
  FOREIGN KEY (garage_id, job_id) REFERENCES public.jobs(garage_id, id),
  CHECK (status <> 'issued' OR issued_at IS NOT NULL)
);
CREATE INDEX invoices_scope_job_idx ON public.invoices(garage_id, job_id);

CREATE TABLE public.invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  part_id uuid,
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 500),
  quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 9007199254740991),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  FOREIGN KEY (garage_id, invoice_id) REFERENCES public.invoices(garage_id, id),
  FOREIGN KEY (garage_id, part_id) REFERENCES public.parts(garage_id, id),
  CHECK (quantity::numeric * unit_price_cents <= 9007199254740991)
);
CREATE INDEX invoice_lines_scope_invoice_idx ON public.invoice_lines(garage_id, invoice_id, position);

CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 160),
  recorded_by uuid REFERENCES public.users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, idempotency_key),
  FOREIGN KEY (garage_id, invoice_id) REFERENCES public.invoices(garage_id, id)
);
CREATE INDEX payments_scope_invoice_idx ON public.payments(garage_id, invoice_id, recorded_at);

CREATE TABLE public.diagnostic_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL,
  job_id uuid,
  source text NOT NULL CHECK (source IN ('simulation', 'vehicle', 'vendor_report')),
  adapter_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(adapter_metadata) = 'object'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  captured_by uuid REFERENCES public.users(id),
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  FOREIGN KEY (garage_id, vehicle_id) REFERENCES public.vehicles(garage_id, id),
  FOREIGN KEY (garage_id, job_id, vehicle_id) REFERENCES public.jobs(garage_id, id, vehicle_id)
);
CREATE INDEX diagnostic_sessions_scope_vehicle_idx ON public.diagnostic_sessions(garage_id, vehicle_id, captured_at DESC);

CREATE FUNCTION public.dakzo_touch_record() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$function$;

DO $triggers$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['customers', 'vehicles', 'jobs', 'appointments', 'parts', 'estimates', 'estimate_lines', 'invoices', 'invoice_lines']
  LOOP
    EXECUTE format('CREATE TRIGGER dakzo_touch_record BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.dakzo_touch_record()', table_name);
  END LOOP;
END;
$triggers$;

DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['garage_invitations', 'audit_events', 'customers', 'vehicles', 'jobs', 'appointments', 'parts', 'stock_movements', 'estimates', 'estimate_lines', 'invoices', 'invoice_lines', 'payments', 'diagnostic_sessions']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format($policy$
      CREATE POLICY garage_scope ON public.%I
      USING (garage_id = NULLIF(current_setting('dakzo.garage_id', true), '')::uuid)
      WITH CHECK (garage_id = NULLIF(current_setting('dakzo.garage_id', true), '')::uuid)
    $policy$, table_name);
  END LOOP;
END;
$policies$;

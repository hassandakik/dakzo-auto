CREATE TABLE public.operation_receipts (
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (garage_id, operation_id)
);

-- next_value is the last allocated number. Allocation increments it and
-- returns that value while holding the garage transaction lock.
CREATE TABLE public.document_counters (
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('job', 'estimate', 'invoice')),
  next_value bigint NOT NULL CHECK (next_value BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (garage_id, kind)
);

INSERT INTO public.document_counters (garage_id, kind, next_value)
SELECT garage_id, 'job', max(substring(reference FROM '[0-9]+$')::numeric)::bigint
FROM public.jobs WHERE reference ~ '^JOB-[0-9]+$' GROUP BY garage_id;
INSERT INTO public.document_counters (garage_id, kind, next_value)
SELECT garage_id, 'estimate', max(substring(reference FROM '[0-9]+$')::numeric)::bigint
FROM public.estimates WHERE reference ~ '^EST-[0-9]+$' GROUP BY garage_id;
INSERT INTO public.document_counters (garage_id, kind, next_value)
SELECT garage_id, 'invoice', max(substring(reference FROM '[0-9]+$')::numeric)::bigint
FROM public.invoices WHERE reference ~ '^INV-[0-9]+$' GROUP BY garage_id;

ALTER TABLE public.payments
  ADD COLUMN method text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'card', 'bank', 'other')),
  ADD COLUMN reference text NOT NULL DEFAULT '' CHECK (char_length(reference) <= 160),
  ADD CONSTRAINT payments_reversal_amount_key UNIQUE (garage_id, id, amount_cents);

CREATE TABLE public.payment_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 160),
  recorded_by uuid REFERENCES public.users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (garage_id, id),
  UNIQUE (garage_id, payment_id),
  UNIQUE (garage_id, idempotency_key),
  FOREIGN KEY (garage_id, payment_id, amount_cents) REFERENCES public.payments(garage_id, id, amount_cents)
);
CREATE INDEX payment_reversals_scope_time_idx ON public.payment_reversals(garage_id, recorded_at);

ALTER TABLE public.stock_movements
  ADD COLUMN reverses_id uuid,
  ADD CONSTRAINT stock_movements_reversal_scope_fk FOREIGN KEY (garage_id, reverses_id) REFERENCES public.stock_movements(garage_id, id),
  ADD CONSTRAINT stock_movements_reversal_once_key UNIQUE (garage_id, reverses_id),
  ADD CONSTRAINT stock_movements_not_self_reversal CHECK (reverses_id IS NULL OR reverses_id <> id);

ALTER TABLE public.estimates
  ADD COLUMN void_reason text NOT NULL DEFAULT '' CHECK (char_length(void_reason) <= 500),
  ADD CONSTRAINT estimates_job_identity_key UNIQUE (garage_id, id, job_id);

ALTER TABLE public.invoices
  ADD COLUMN estimate_id uuid,
  ADD COLUMN void_reason text NOT NULL DEFAULT '' CHECK (char_length(void_reason) <= 500),
  ADD COLUMN voided_at timestamptz,
  ADD CONSTRAINT invoices_estimate_same_job_fk FOREIGN KEY (garage_id, estimate_id, job_id) REFERENCES public.estimates(garage_id, id, job_id),
  ADD CONSTRAINT invoices_estimate_once_key UNIQUE (garage_id, estimate_id);

DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['operation_receipts', 'document_counters', 'payment_reversals']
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

CREATE FUNCTION public.dakzo_guard_invoice() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  line_count bigint;
  line_total numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'An invoice must begin as a draft.' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF ROW(NEW.id, NEW.garage_id, NEW.job_id, NEW.reference, NEW.currency, NEW.estimate_id, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id, OLD.garage_id, OLD.job_id, OLD.reference, OLD.currency, OLD.estimate_id, OLD.created_at) THEN
      RAISE EXCEPTION 'Invoice identity and source cannot be changed.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'void' OR (OLD.status = 'issued' AND NEW.status <> 'void') THEN
      RAISE EXCEPTION 'A posted invoice is immutable; use an explicit void.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'issued' AND ROW(NEW.total_cents, NEW.customer_snapshot, NEW.vehicle_snapshot, NEW.issued_at)
       IS DISTINCT FROM ROW(OLD.total_cents, OLD.customer_snapshot, OLD.vehicle_snapshot, OLD.issued_at) THEN
      RAISE EXCEPTION 'A posted invoice must retain its amount and snapshots.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE garage_id = NEW.garage_id AND id = NEW.job_id AND deleted_at IS NULL AND status NOT IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'Reopen the job before changing its financial documents.' USING ERRCODE = '23514';
  END IF;
  IF NEW.estimate_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.estimates WHERE garage_id = NEW.garage_id AND id = NEW.estimate_id AND job_id = NEW.job_id AND status = 'accepted'
  ) THEN
    RAISE EXCEPTION 'An invoice source must be an accepted estimate for the same job.' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'draft' THEN
    IF NEW.issued_at IS NOT NULL OR NEW.voided_at IS NOT NULL OR NEW.void_reason <> '' THEN
      RAISE EXCEPTION 'A draft invoice cannot contain posting or void metadata.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status = 'issued' THEN
    SELECT count(*), coalesce(sum(quantity::numeric * unit_price_cents), 0)
      INTO line_count, line_total FROM public.invoice_lines WHERE garage_id = NEW.garage_id AND invoice_id = NEW.id;
    IF line_count = 0 OR line_total <> NEW.total_cents OR NEW.issued_at IS NULL
       OR NEW.customer_snapshot = '{}'::jsonb OR NEW.vehicle_snapshot = '{}'::jsonb
       OR NEW.voided_at IS NOT NULL OR NEW.void_reason <> '' THEN
      RAISE EXCEPTION 'Issuance requires matching lines, a posting time and customer and vehicle snapshots.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status = 'void' THEN
    IF char_length(btrim(NEW.void_reason)) = 0 OR NEW.voided_at IS NULL THEN
      RAISE EXCEPTION 'Voiding requires a reason and time.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.payments p
      LEFT JOIN public.payment_reversals r ON r.garage_id = p.garage_id AND r.payment_id = p.id
      WHERE p.garage_id = NEW.garage_id AND p.invoice_id = NEW.id AND r.id IS NULL
    ) THEN
      RAISE EXCEPTION 'Reverse active payments before voiding an invoice.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_invoice BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_invoice();

CREATE FUNCTION public.dakzo_guard_estimate() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  line_count bigint;
  line_total numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'An estimate must begin as a draft.' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF ROW(NEW.id, NEW.garage_id, NEW.job_id, NEW.reference, NEW.currency, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id, OLD.garage_id, OLD.job_id, OLD.reference, OLD.currency, OLD.created_at) THEN
      RAISE EXCEPTION 'Estimate identity cannot be changed.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'void' OR (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'sent', 'void'))
       OR (OLD.status = 'sent' AND NEW.status NOT IN ('accepted', 'declined', 'void'))
       OR (OLD.status IN ('accepted', 'declined') AND NEW.status <> 'void') THEN
      RAISE EXCEPTION 'This estimate status change is not allowed.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'draft' AND NEW.total_cents IS DISTINCT FROM OLD.total_cents THEN
      RAISE EXCEPTION 'A sent estimate must retain its amount.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE garage_id = NEW.garage_id AND id = NEW.job_id AND deleted_at IS NULL AND status NOT IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'Reopen the job before changing its financial documents.' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'sent' THEN
    SELECT count(*), coalesce(sum(quantity::numeric * unit_price_cents), 0)
      INTO line_count, line_total FROM public.estimate_lines WHERE garage_id = NEW.garage_id AND estimate_id = NEW.id;
    IF line_count = 0 OR line_total <> NEW.total_cents THEN
      RAISE EXCEPTION 'Sending an estimate requires matching nonempty lines.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status = 'void' THEN
    IF char_length(btrim(NEW.void_reason)) = 0 THEN
      RAISE EXCEPTION 'Voiding an estimate requires a reason.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices WHERE garage_id = NEW.garage_id AND estimate_id = NEW.id AND status <> 'void') THEN
      RAISE EXCEPTION 'Void the converted invoice before voiding its estimate.' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.void_reason <> '' THEN
    RAISE EXCEPTION 'Only a void estimate may contain a void reason.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_estimate BEFORE INSERT OR UPDATE ON public.estimates FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_estimate();

CREATE FUNCTION public.dakzo_guard_document_line() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  parent_status text;
  scope_id uuid;
  parent_id uuid;
BEGIN
  scope_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.garage_id ELSE NEW.garage_id END;
  -- The runtime cannot delete garages. This narrow exception lets an
  -- administrator remove a complete disposable garage and its FK cascades.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 AND NOT EXISTS (SELECT 1 FROM public.garages WHERE id = scope_id) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND ROW(NEW.id, NEW.garage_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.garage_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Document line identity cannot be changed.' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'invoice_lines' THEN
    parent_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
    IF TG_OP = 'UPDATE' AND NEW.invoice_id <> OLD.invoice_id THEN
      RAISE EXCEPTION 'An invoice line cannot move to another document.' USING ERRCODE = '23514';
    END IF;
    SELECT status INTO parent_status FROM public.invoices WHERE garage_id = scope_id AND id = parent_id FOR UPDATE;
  ELSE
    parent_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.estimate_id ELSE NEW.estimate_id END;
    IF TG_OP = 'UPDATE' AND NEW.estimate_id <> OLD.estimate_id THEN
      RAISE EXCEPTION 'An estimate line cannot move to another document.' USING ERRCODE = '23514';
    END IF;
    SELECT status INTO parent_status FROM public.estimates WHERE garage_id = scope_id AND id = parent_id FOR UPDATE;
  END IF;
  IF parent_status IS NULL THEN
    RAISE EXCEPTION 'The document line requires a parent in the same garage.' USING ERRCODE = '23503';
  END IF;
  IF parent_status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft document lines can change.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_invoice_line BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_lines FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_document_line();
CREATE TRIGGER dakzo_guard_estimate_line BEFORE INSERT OR UPDATE OR DELETE ON public.estimate_lines FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_document_line();

CREATE FUNCTION public.dakzo_guard_payment() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  document public.invoices%ROWTYPE;
  already_paid numeric;
BEGIN
  SELECT * INTO document FROM public.invoices WHERE garage_id = NEW.garage_id AND id = NEW.invoice_id FOR UPDATE;
  IF document.id IS NULL THEN
    RAISE EXCEPTION 'A payment requires an invoice in the same garage.' USING ERRCODE = '23503';
  END IF;
  IF document.status <> 'issued' THEN
    RAISE EXCEPTION 'Payments require an issued invoice.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE garage_id = NEW.garage_id AND id = document.job_id AND deleted_at IS NULL AND status NOT IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'Reopen the job before changing payments.' USING ERRCODE = '23514';
  END IF;
  SELECT coalesce(sum(p.amount_cents), 0) INTO already_paid
    FROM public.payments p LEFT JOIN public.payment_reversals r ON r.garage_id = p.garage_id AND r.payment_id = p.id
    WHERE p.garage_id = NEW.garage_id AND p.invoice_id = NEW.invoice_id AND r.id IS NULL;
  IF already_paid + NEW.amount_cents > document.total_cents THEN
    RAISE EXCEPTION 'The payment would exceed the invoice balance.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_payment BEFORE INSERT ON public.payments FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_payment();

CREATE FUNCTION public.dakzo_guard_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  original public.payments%ROWTYPE;
  document public.invoices%ROWTYPE;
BEGIN
  SELECT * INTO original FROM public.payments WHERE garage_id = NEW.garage_id AND id = NEW.payment_id;
  IF original.id IS NULL THEN
    RAISE EXCEPTION 'A reversal requires a payment in the same garage.' USING ERRCODE = '23503';
  END IF;
  SELECT * INTO document FROM public.invoices WHERE garage_id = NEW.garage_id AND id = original.invoice_id FOR UPDATE;
  IF document.status <> 'issued' OR NEW.amount_cents <> original.amount_cents THEN
    RAISE EXCEPTION 'A payment correction must reverse the complete original payment on an issued invoice.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE garage_id = NEW.garage_id AND id = document.job_id AND deleted_at IS NULL AND status NOT IN ('closed', 'cancelled')) THEN
    RAISE EXCEPTION 'Reopen the job before changing payments.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_payment_reversal BEFORE INSERT ON public.payment_reversals FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_payment_reversal();

CREATE FUNCTION public.dakzo_guard_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  original public.stock_movements%ROWTYPE;
  part_archived timestamptz;
  balance numeric;
BEGIN
  SELECT deleted_at INTO part_archived FROM public.parts WHERE garage_id = NEW.garage_id AND id = NEW.part_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A stock movement requires a part in the same garage.' USING ERRCODE = '23503';
  END IF;
  IF part_archived IS NOT NULL THEN
    RAISE EXCEPTION 'Restore the part before changing stock.' USING ERRCODE = '23514';
  END IF;
  IF NEW.job_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.jobs WHERE garage_id = NEW.garage_id AND id = NEW.job_id AND deleted_at IS NULL AND status NOT IN ('closed', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'Stock work requires an active job in the same garage.' USING ERRCODE = '23514';
  END IF;
  IF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO original FROM public.stock_movements WHERE garage_id = NEW.garage_id AND id = NEW.reverses_id;
    IF original.id IS NULL THEN
      RAISE EXCEPTION 'A stock reversal requires an original movement in the same garage.' USING ERRCODE = '23503';
    END IF;
    IF original.reverses_id IS NOT NULL OR original.part_id <> NEW.part_id
       OR original.job_id IS DISTINCT FROM NEW.job_id OR original.delta <> -NEW.delta THEN
      RAISE EXCEPTION 'A stock correction must be the exact inverse of the original movement.' USING ERRCODE = '23514';
    END IF;
  ELSIF (NEW.delta < 0 AND NEW.job_id IS NULL) OR (NEW.delta > 0 AND NEW.job_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Receipts have no job; stock issues require an active job.' USING ERRCODE = '23514';
  END IF;
  SELECT coalesce(sum(delta), 0) INTO balance FROM public.stock_movements WHERE garage_id = NEW.garage_id AND part_id = NEW.part_id;
  IF balance + NEW.delta < 0 OR balance + NEW.delta > 9007199254740991 THEN
    RAISE EXCEPTION 'The stock movement would exceed the supported quantity bounds.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER dakzo_guard_stock_movement BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_stock_movement();

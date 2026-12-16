CREATE TABLE public.diagnostic_text_evidence (
  id uuid PRIMARY KEY,
  garage_id uuid NOT NULL REFERENCES public.garages(id) ON DELETE CASCADE,
  capture_id uuid NOT NULL,
  slot integer NOT NULL CHECK (slot BETWEEN 1 AND 8),
  filename text NOT NULL CHECK (filename ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}[.]txt$'),
  content text CHECK (octet_length(content) BETWEEN 1 AND 65536),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  UNIQUE (garage_id, capture_id, slot),
  FOREIGN KEY (garage_id, capture_id) REFERENCES public.diagnostic_sessions(garage_id, id) ON DELETE CASCADE,
  CHECK ((removed_at IS NULL) = (content IS NOT NULL))
);
ALTER TABLE public.diagnostic_text_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diagnostic_text_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY garage_scope ON public.diagnostic_text_evidence
USING (garage_id = NULLIF(current_setting('dakzo.garage_id', true), '')::uuid)
WITH CHECK (garage_id = NULLIF(current_setting('dakzo.garage_id', true), '')::uuid);

CREATE FUNCTION public.dakzo_guard_evidence_removal() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL OR NEW.content IS NOT NULL THEN
    RAISE EXCEPTION 'Diagnostic evidence permits only one removal transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER guard_evidence_removal BEFORE UPDATE ON public.diagnostic_text_evidence
FOR EACH ROW EXECUTE FUNCTION public.dakzo_guard_evidence_removal();

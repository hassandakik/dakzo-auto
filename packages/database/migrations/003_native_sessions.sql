-- Existing browser sessions keep their cookie-only transport during upgrade.
ALTER TABLE public.sessions
  ADD COLUMN transport text NOT NULL DEFAULT 'web',
  ADD CONSTRAINT sessions_transport_valid CHECK (transport IN ('web', 'native'));

-- A retained token cannot change from a browser cookie into a native bearer
-- credential (or vice versa). New logins create new sessions instead.
CREATE FUNCTION public.guard_session_transport() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.transport IS DISTINCT FROM OLD.transport THEN
    RAISE EXCEPTION 'A session transport cannot be changed.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sessions_transport_immutable
BEFORE UPDATE ON public.sessions
FOR EACH ROW EXECUTE FUNCTION public.guard_session_transport();

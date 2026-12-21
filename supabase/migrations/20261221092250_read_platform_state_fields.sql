-- Additive, read-only projection RPC. Install before deploying the application.
-- The existing API remains usable by older application versions.
CREATE OR REPLACE FUNCTION public.read_platform_state_fields(requested_fields text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  snapshot jsonb;
  snapshot_version bigint;
  result jsonb;
  field text;
BEGIN
  SELECT version, data || '{}'::jsonb INTO snapshot_version, snapshot
  FROM public.platform_state WHERE id = 'admissions';
  IF NOT FOUND THEN RETURN NULL; END IF;
  result := jsonb_build_object('version', snapshot_version);
  FOREACH field IN ARRAY coalesce(requested_fields, ARRAY[]::text[]) LOOP
    IF field IS NULL OR field !~ '^[A-Za-z][A-Za-z0-9]*$' OR field = 'version' THEN
      RAISE EXCEPTION 'Invalid projected field' USING ERRCODE = '22023';
    END IF;
    result := result || jsonb_build_object(field, snapshot->field);
  END LOOP;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.read_platform_state_fields(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_platform_state_fields(text[]) TO service_role;
NOTIFY pgrst, 'reload schema';

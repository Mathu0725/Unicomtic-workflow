CREATE OR REPLACE FUNCTION public.read_email_budget_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE snapshot jsonb; snapshot_version bigint; jobs jsonb;
BEGIN
  SELECT version, data || '{}'::jsonb INTO snapshot_version, snapshot FROM public.platform_state WHERE id = 'admissions';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF jsonb_typeof(snapshot->'outbox') = 'array' THEN
    SELECT coalesce(jsonb_agg(j - 'payload' ORDER BY ord), '[]'::jsonb)
      INTO jobs FROM jsonb_array_elements(snapshot->'outbox') WITH ORDINALITY AS rows(j, ord);
  ELSE
    jobs := snapshot->'outbox';
  END IF;
  RETURN jsonb_build_object('version', snapshot_version, 'integrations', snapshot->'integrations', 'emailAccounts', snapshot->'emailAccounts', 'queueControl', snapshot->'queueControl', 'outbox', jobs);
END;
$$;
REVOKE ALL ON FUNCTION public.read_email_budget_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_email_budget_state() TO service_role;
NOTIFY pgrst, 'reload schema';

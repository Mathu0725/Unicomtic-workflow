CREATE OR REPLACE FUNCTION public.read_dashboard_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE snapshot jsonb; snapshot_version bigint; result jsonb; jobs jsonb; submissions jsonb; field text;
BEGIN
  SELECT version, data || '{}'::jsonb INTO snapshot_version, snapshot FROM public.platform_state WHERE id = 'admissions';
  IF NOT FOUND THEN RETURN NULL; END IF;
  result := jsonb_build_object('version', snapshot_version);
  FOREACH field IN ARRAY ARRAY['registrations','applications','students','attendance','selectionDecisions','interviewCandidates','examResults','outbox','customForms','formSubmissions','workshops','workshopBookings'] LOOP
    result := result || jsonb_build_object(field, snapshot->field);
  END LOOP;
  IF jsonb_typeof(snapshot->'outbox') = 'array' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('type', j->'type', 'status', j->'status') ORDER BY ord), '[]'::jsonb)
      INTO jobs FROM jsonb_array_elements(snapshot->'outbox') WITH ORDINALITY AS rows(j, ord);
    result := jsonb_set(result, '{outbox}', jobs);
  END IF;
  IF jsonb_typeof(snapshot->'formSubmissions') = 'array' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('form_id', s->'form_id') ORDER BY ord), '[]'::jsonb)
      INTO submissions FROM jsonb_array_elements(snapshot->'formSubmissions') WITH ORDINALITY AS rows(s, ord);
    result := jsonb_set(result, '{formSubmissions}', submissions);
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.read_dashboard_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_dashboard_state() TO service_role;
NOTIFY pgrst, 'reload schema';

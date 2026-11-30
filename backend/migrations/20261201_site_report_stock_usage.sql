-- Materials used in a daily site report reduce project stock.
-- The report and the stock deduction are saved together: if any material does not
-- have enough stock, nothing is saved.
BEGIN;

CREATE OR REPLACE FUNCTION public.submit_site_report_with_usage(p_report jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_project uuid := nullif(p_report->>'project_id','')::uuid;
  v_item record;
  v_stock public.materials%ROWTYPE;
  v_saved jsonb;
BEGIN
  IF v_project IS NULL THEN RAISE EXCEPTION 'Project is required'; END IF;
  IF NOT coalesce(public.cf_can_record_expense(v_project), false) THEN
    RAISE EXCEPTION 'Only assigned project staff can submit site reports' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.projects WHERE id=v_project FOR UPDATE;

  -- Add up each stock item (the same material may be listed twice) and check it first.
  FOR v_item IN
    SELECT (value->>'material_id')::uuid AS material_id, sum((value->>'qty')::numeric) AS qty
    FROM jsonb_array_elements(coalesce(p_report->'materials_used','[]'::jsonb))
    WHERE nullif(value->>'material_id','') IS NOT NULL
    GROUP BY 1
  LOOP
    IF v_item.qty IS NULL OR v_item.qty <= 0 THEN RAISE EXCEPTION 'Material quantity must be greater than zero'; END IF;
    SELECT * INTO v_stock FROM public.materials WHERE id=v_item.material_id AND project_id=v_project FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'A selected material is not in this project''s stock'; END IF;
    IF coalesce(v_stock.current_stock,0) < v_item.qty THEN
      RAISE EXCEPTION 'Not enough % in stock: % % available, % % reported as used',
        v_stock.name, coalesce(v_stock.current_stock,0), coalesce(v_stock.unit,''), v_item.qty, coalesce(v_stock.unit,'');
    END IF;
    UPDATE public.materials SET current_stock = coalesce(current_stock,0) - v_item.qty WHERE id = v_stock.id;
  END LOOP;

  INSERT INTO public.site_reports(project_id, site_id, site_manager_id, date, work_completed, workers_present_count, materials_used, photos, blockers)
  VALUES (
    v_project,
    nullif(p_report->>'site_id','')::uuid,
    auth.uid(),
    (p_report->>'date')::date,
    p_report->>'work_completed',
    nullif(p_report->>'workers_present_count','')::int,
    p_report->'materials_used',
    coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(p_report->'photos','[]'::jsonb))), '{}'::text[]),
    p_report->>'blockers'
  )
  RETURNING to_jsonb(site_reports.*) INTO v_saved;
  RETURN v_saved;
END $$;

REVOKE ALL ON FUNCTION public.submit_site_report_with_usage(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_site_report_with_usage(jsonb) TO authenticated;

COMMIT;

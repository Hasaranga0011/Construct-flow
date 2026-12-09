-- Site reports: materials used must come from the project's stock (December 2026).
-- Bug: the report form offered generic names (for example "Cement (50kg Bag)") next to the real stock
-- items. Picking one saved the material as free text, so the stock check and deduction were skipped and
-- a report could record 50,000 bags with no stock. Every material line must now carry a stock item of
-- the project; the stock check and deduction then always run. Small cash purchases are project expenses.
-- Run after 20261210_site_report_null_fields.sql. Safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.submit_site_report_with_usage(p_report jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_project uuid := nullif(p_report->>'project_id','')::uuid;
  v_date date := (p_report->>'date')::date;
  v_item record;
  v_stock public.materials%ROWTYPE;
  v_entry jsonb;
  v_ms public.milestones%ROWTYPE;
  v_mid uuid;
  v_pct numeric;
  v_from numeric;
  v_progress jsonb := '[]'::jsonb;
  v_photo text;
  v_saved jsonb;
  -- A field sent as JSON null (for example no materials) is treated as an empty list.
  v_materials jsonb := CASE WHEN jsonb_typeof(p_report->'materials_used')='array' THEN p_report->'materials_used' ELSE '[]'::jsonb END;
  v_photos jsonb := CASE WHEN jsonb_typeof(p_report->'photos')='array' THEN p_report->'photos' ELSE '[]'::jsonb END;
  v_milestones jsonb := CASE WHEN jsonb_typeof(p_report->'milestone_progress')='array' THEN p_report->'milestone_progress' ELSE '[]'::jsonb END;
BEGIN
  IF v_project IS NULL THEN RAISE EXCEPTION 'Project is required'; END IF;
  IF NOT coalesce(public.cf_can_record_expense(v_project), false) THEN
    RAISE EXCEPTION 'Only assigned project staff can submit site reports' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.projects WHERE id=v_project FOR UPDATE;

  -- 0. Every material in a report is stock used on site: it must be a stock item of this project
  --    (a typed name such as "Cement (50kg Bag)" would otherwise skip the stock check).
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_materials) WHERE nullif(btrim(value->>'material_id'),'') IS NULL) THEN
    RAISE EXCEPTION 'Select each material used from this project''s stock. Materials not in stock must be ordered and received first; small cash purchases go in project expenses.';
  END IF;

  -- 1. Stock used: add up each stock item (the same material may be listed twice) and check it first.
  FOR v_item IN
    SELECT (value->>'material_id')::uuid AS material_id, sum((value->>'qty')::numeric) AS qty
    FROM jsonb_array_elements(v_materials)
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

  -- 2. Milestone progress reached today.
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_milestones) LOOP
    v_mid := nullif(v_entry->>'milestone_id','')::uuid;
    IF v_mid IS NULL THEN RAISE EXCEPTION 'Select the milestone for each progress entry'; END IF;
    IF v_progress @> jsonb_build_array(jsonb_build_object('milestone_id', v_mid::text)) THEN
      RAISE EXCEPTION 'Each milestone can be updated only once in a report';
    END IF;
    BEGIN
      v_pct := (v_entry->>'completion_percentage')::numeric;
    EXCEPTION WHEN others THEN v_pct := NULL;
    END;
    IF v_pct IS NULL OR v_pct::text IN ('NaN','Infinity','-Infinity') OR v_pct < 0 OR v_pct > 100 OR v_pct <> trunc(v_pct) THEN
      RAISE EXCEPTION 'Milestone progress must be a whole number from 0 to 100';
    END IF;
    SELECT * INTO v_ms FROM public.milestones WHERE id=v_mid AND project_id=v_project FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'A selected milestone is not part of this project'; END IF;
    v_from := coalesce(v_ms.completion_percentage, 0);
    IF v_ms.status = 'Completed' THEN
      RAISE EXCEPTION 'Milestone "%" is already completed', v_ms.title;
    END IF;
    IF v_pct < v_from THEN
      RAISE EXCEPTION 'Progress for "%" cannot go down in a site report (it is already % percent). Correct it on the Milestones page.', v_ms.title, v_from;
    END IF;
    IF v_pct = v_from THEN CONTINUE; END IF;  -- no change, nothing to record

    UPDATE public.milestones
    SET status = CASE WHEN v_pct >= 100 THEN 'Completed' ELSE 'In Progress' END,
        completion_percentage = v_pct,
        actual_date = CASE WHEN v_pct >= 100 THEN v_date ELSE actual_date END
    WHERE id = v_mid;

    FOR v_photo IN SELECT DISTINCT value FROM jsonb_array_elements_text(v_photos) LOOP
      IF v_photo ~ '^https://' THEN
        INSERT INTO public.milestone_media(milestone_id,url,media_url,media_type,uploaded_by)
        SELECT v_mid, v_photo, v_photo, 'photo', auth.uid()
        WHERE NOT EXISTS (SELECT 1 FROM public.milestone_media WHERE milestone_id=v_mid AND url=v_photo);
      END IF;
    END LOOP;

    v_progress := v_progress || jsonb_build_array(jsonb_build_object(
      'milestone_id', v_mid::text, 'title', v_ms.title, 'from', v_from, 'to', v_pct, 'completed', v_pct >= 100));
  END LOOP;

  -- 3. The report itself.
  INSERT INTO public.site_reports(project_id, site_id, site_manager_id, date, work_completed, workers_present_count, materials_used, photos, blockers, milestone_progress)
  VALUES (
    v_project,
    nullif(p_report->>'site_id','')::uuid,
    auth.uid(),
    v_date,
    p_report->>'work_completed',
    nullif(p_report->>'workers_present_count','')::int,
    CASE WHEN jsonb_array_length(v_materials) > 0 THEN v_materials END,
    coalesce(ARRAY(SELECT jsonb_array_elements_text(v_photos)), '{}'::text[]),
    p_report->>'blockers',
    v_progress
  )
  RETURNING to_jsonb(site_reports.*) INTO v_saved;
  RETURN v_saved;
END $$;

REVOKE ALL ON FUNCTION public.submit_site_report_with_usage(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_site_report_with_usage(jsonb) TO authenticated;

COMMIT;

SELECT 'report_materials_from_stock_ok' AS result;

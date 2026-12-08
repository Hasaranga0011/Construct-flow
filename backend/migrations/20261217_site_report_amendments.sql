-- Daily site report corrections (December 2026).
-- A submitted report is a site diary entry: it is never deleted, and it has already changed stock and
-- milestone progress. A mistake in its text is corrected with an amendment that keeps the old and new
-- values, who made it, when, and why. Stock and progress are corrected at their source (stock
-- adjustment, Milestones page), so the report's materials and progress lines are not editable here.
--
-- Who may amend:
--   * the site manager who wrote the report, on the report day (Sri Lanka date);
--   * the project's PM or an admin, at any time.
-- A reason is always required. Direct UPDATE on site_reports is removed, so every change goes through
-- amend_site_report and is recorded. Safe to run again.
BEGIN;

ALTER TABLE public.site_reports ADD COLUMN IF NOT EXISTS amended_at timestamptz;
ALTER TABLE public.site_reports ADD COLUMN IF NOT EXISTS amendment_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.site_report_amendments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id       uuid NOT NULL REFERENCES public.site_reports(id) ON DELETE CASCADE,
  project_id      uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  amended_by      uuid REFERENCES public.profiles(id),
  amended_by_role text NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 5),
  before_data     jsonb NOT NULL,
  after_data      jsonb NOT NULL,
  amended_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_report_amendments_report_idx ON public.site_report_amendments(report_id, amended_at DESC);

ALTER TABLE public.site_report_amendments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_report_amendments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.site_report_amendments TO authenticated;
-- Anyone who can read the project's reports can read their correction history.
DROP POLICY IF EXISTS site_report_amendments_read ON public.site_report_amendments;
CREATE POLICY site_report_amendments_read ON public.site_report_amendments
  FOR SELECT TO authenticated
  USING (
    public.cf_current_role() = 'super_admin'
    OR (public.cf_current_role() IN ('pm', 'site_manager', 'client') AND public.cf_project_access(project_id))
  );

-- History is append-only.
CREATE OR REPLACE FUNCTION public.cf_report_amendment_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN RAISE EXCEPTION 'Report amendments cannot be changed or deleted' USING ERRCODE = '42501'; END $$;
DROP TRIGGER IF EXISTS site_report_amendments_immutable ON public.site_report_amendments;
CREATE TRIGGER site_report_amendments_immutable BEFORE UPDATE OR DELETE ON public.site_report_amendments
  FOR EACH ROW EXECUTE FUNCTION public.cf_report_amendment_immutable();

-- Edits only through the amendment function (the old same-day policy used the UTC date and kept no history).
DROP POLICY IF EXISTS site_reports_sm_update ON public.site_reports;

CREATE OR REPLACE FUNCTION public.amend_site_report(
  p_report_id uuid,
  p_work_completed text,
  p_workers_present_count integer,
  p_blockers text,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  actor_role text := public.cf_current_role();
  report public.site_reports%ROWTYPE;
  today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
  before_data jsonb;
  after_data jsonb;
  new_work text := btrim(coalesce(p_work_completed, ''));
  new_blockers text := nullif(btrim(coalesce(p_blockers, '')), '');
BEGIN
  IF actor_role IS NULL THEN
    RAISE EXCEPTION 'Your account cannot change reports' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO report FROM public.site_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;

  IF actor_role = 'super_admin' THEN
    NULL;
  ELSIF actor_role = 'pm' AND public.cf_project_access(report.project_id) THEN
    NULL;
  ELSIF actor_role = 'site_manager' AND report.site_manager_id = auth.uid() THEN
    IF report.date <> today THEN
      RAISE EXCEPTION 'Site managers can correct only today''s report. Ask the project manager to correct an earlier report.' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'You cannot change this report' USING ERRCODE = '42501';
  END IF;

  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for the correction (at least 5 characters)' USING ERRCODE = 'P0001';
  END IF;
  IF length(new_work) < 3 THEN
    RAISE EXCEPTION 'Describe the work completed (at least 3 characters)' USING ERRCODE = 'P0001';
  END IF;
  IF p_workers_present_count IS NOT NULL AND (p_workers_present_count < 0 OR p_workers_present_count > 1000) THEN
    RAISE EXCEPTION 'Workers present must be between 0 and 1000' USING ERRCODE = 'P0001';
  END IF;

  before_data := jsonb_build_object('work_completed', report.work_completed,
    'workers_present_count', report.workers_present_count, 'blockers', report.blockers);
  after_data := jsonb_build_object('work_completed', new_work,
    'workers_present_count', p_workers_present_count, 'blockers', new_blockers);
  IF before_data = after_data THEN
    RAISE EXCEPTION 'Nothing was changed' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.site_report_amendments(report_id, project_id, amended_by, amended_by_role, reason, before_data, after_data)
  VALUES (report.id, report.project_id, auth.uid(), actor_role, btrim(p_reason), before_data, after_data);

  UPDATE public.site_reports
  SET work_completed = new_work,
      workers_present_count = p_workers_present_count,
      blockers = new_blockers,
      amended_at = now(),
      amendment_count = amendment_count + 1
  WHERE id = report.id
  RETURNING * INTO report;

  RETURN to_jsonb(report);
END $$;

REVOKE ALL ON FUNCTION public.amend_site_report(uuid, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.amend_site_report(uuid, text, integer, text, text) TO authenticated;

COMMIT;

SELECT 'site_report_amendments_ok' AS result,
       (SELECT count(*) FROM pg_proc WHERE proname = 'amend_site_report') AS amend_function;

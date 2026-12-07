-- Site reports, variations and payment schedule: role checks use the normalised role (December 2026).
-- The first policies on these tables compared profiles.role with the literal text 'super_admin' / 'pm'.
-- Accounts whose stored role is 'admin', 'Admin' or 'project_manager' therefore matched no policy and
-- saw an empty list (the admin "Daily Site Reports" page showed "No reports yet" although reports exist).
-- cf_current_role() is the one place that normalises roles (admin -> super_admin, manager -> pm) and
-- rejects unapproved or deactivated accounts, so every policy here now uses it.
-- Writes stay as before: reports are created through submit_site_report and edited only by their author.
-- Safe to run again.
BEGIN;

-- Site reports -----------------------------------------------------------------------------------
DROP POLICY IF EXISTS site_reports_admin ON public.site_reports;
CREATE POLICY site_reports_admin ON public.site_reports
  FOR ALL TO authenticated
  USING (public.cf_current_role() = 'super_admin')
  WITH CHECK (public.cf_current_role() = 'super_admin');

-- PM: read reports of projects they manage (as project owner or by assignment).
DROP POLICY IF EXISTS site_reports_pm_select ON public.site_reports;
CREATE POLICY site_reports_pm_select ON public.site_reports
  FOR SELECT TO authenticated
  USING (public.cf_current_role() = 'pm' AND public.cf_project_access(project_id));

-- Site manager: own reports, and every report of a project they are assigned to.
DROP POLICY IF EXISTS site_reports_sm_select ON public.site_reports;
CREATE POLICY site_reports_sm_select ON public.site_reports
  FOR SELECT TO authenticated
  USING (
    public.cf_current_role() = 'site_manager'
    AND (site_manager_id = auth.uid() OR public.cf_project_access(project_id))
  );

-- Client: read-only on their own projects.
DROP POLICY IF EXISTS site_reports_client_select ON public.site_reports;
CREATE POLICY site_reports_client_select ON public.site_reports
  FOR SELECT TO authenticated
  USING (
    public.cf_current_role() = 'client'
    AND project_id IN (SELECT id FROM public.projects WHERE client_id = auth.uid())
  );

-- Variations and payment schedule: same admin check ------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.variation_orders') IS NOT NULL THEN
    DROP POLICY IF EXISTS variation_orders_admin ON public.variation_orders;
    CREATE POLICY variation_orders_admin ON public.variation_orders
      FOR ALL TO authenticated
      USING (public.cf_current_role() = 'super_admin')
      WITH CHECK (public.cf_current_role() = 'super_admin');
  END IF;
  IF to_regclass('public.client_payment_schedule') IS NOT NULL THEN
    DROP POLICY IF EXISTS payment_schedule_admin ON public.client_payment_schedule;
    CREATE POLICY payment_schedule_admin ON public.client_payment_schedule
      FOR ALL TO authenticated
      USING (public.cf_current_role() = 'super_admin')
      WITH CHECK (public.cf_current_role() = 'super_admin');
  END IF;
END $$;

COMMIT;

SELECT 'site_reports_read_roles_ok' AS result,
       (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'site_reports') AS site_report_policies;

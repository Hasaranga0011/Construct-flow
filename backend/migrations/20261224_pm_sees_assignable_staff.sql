-- A project manager creating or staffing a project must see the approved staff who can be
-- assigned (site managers, workers, clients, suppliers, other PMs), not only people already
-- on their projects. Before this, a PM could not see free workers or site managers in the
-- New Project form. Everything else in cf_profile_access is unchanged.
BEGIN;
CREATE OR REPLACE FUNCTION public.cf_profile_access(p_profile_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    p_profile_id = auth.uid()
    OR public.cf_is_admin()
    OR (SELECT role FROM public.profiles WHERE id = p_profile_id) = 'super_admin'
    OR (public.cf_role() = 'pm' AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = p_profile_id AND coalesce(p.is_approved, false)
        AND lower(replace(coalesce(p.role, ''), ' ', '_')) IN
            ('site_manager', 'worker', 'client', 'supplier', 'pm', 'project_manager')
    ))
    OR (public.cf_role() IN ('pm','site_manager') AND EXISTS (
      SELECT 1 FROM public.workers w
      WHERE w.user_id = p_profile_id AND public.cf_worker_access(w.id)
    ))
    OR (public.cf_role() IN ('pm','site_manager','client') AND EXISTS (
      SELECT 1 FROM public.project_role_assignments a
      WHERE a.user_id = p_profile_id AND public.cf_project_access(a.project_id)
    ))
  )
$$;
COMMIT;

-- Admin can deactivate (and later reactivate) a user account without deleting it.
-- A deactivated user keeps all their history (reports, attendance, payroll, orders) but cannot sign in:
--   * profiles.is_active = false is checked by the API on every request,
--   * cf_current_role() returns NULL, so every row-level policy built on it denies access,
--   * the API also bans the sign-in account in Supabase Auth, so no new session can be started.
BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS deactivated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS deactivation_reason text;

CREATE OR REPLACE FUNCTION public.cf_current_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT CASE WHEN lower(replace(role,' ','_')) IN ('admin','super_admin') THEN 'super_admin'
 WHEN lower(replace(role,' ','_')) IN ('manager','project_manager','pm') THEN 'pm'
 ELSE lower(replace(role,' ','_')) END
 FROM public.profiles WHERE id=auth.uid() AND is_approved IS TRUE AND is_active IS NOT FALSE;
$$;

-- Only administrators (or the service role) may change account status, as with role and approval.
CREATE OR REPLACE FUNCTION public.protect_profile_authority() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND coalesce(auth.role(),'')<>'service_role'
 AND public.cf_current_role() IS DISTINCT FROM 'super_admin' AND
 (NEW.role IS DISTINCT FROM OLD.role OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
 OR NEW.daily_rate IS DISTINCT FROM OLD.daily_rate OR NEW.id IS DISTINCT FROM OLD.id
 OR NEW.is_active IS DISTINCT FROM OLD.is_active OR NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at
 OR NEW.deactivated_by IS DISTINCT FROM OLD.deactivated_by OR NEW.deactivation_reason IS DISTINCT FROM OLD.deactivation_reason) THEN
 RAISE EXCEPTION 'Only administrators can change account authority or wage rates' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;

COMMIT;

SELECT 'user_active_status_ok' AS result, count(*) FILTER (WHERE is_active) AS active_users FROM public.profiles;

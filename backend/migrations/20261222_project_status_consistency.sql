-- One spelling per project status, and archive/restore that keeps the old status.
-- Planning, In Progress (shown as Active), On Hold, Completed, Cancelled, Archived.
-- Before this, restore always set 'active', so a Completed or On Hold project
-- came back In Progress, and archive/restore wrote lowercase values.
BEGIN;
CREATE OR REPLACE FUNCTION public.cf_project_status(value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT CASE lower(replace(trim(value),'_',' '))
 WHEN 'active' THEN 'In Progress' WHEN 'in progress' THEN 'In Progress'
 WHEN 'planning' THEN 'Planning' WHEN 'completed' THEN 'Completed' WHEN 'done' THEN 'Completed'
 WHEN 'on hold' THEN 'On Hold' WHEN 'cancelled' THEN 'Cancelled' WHEN 'canceled' THEN 'Cancelled'
 WHEN 'archived' THEN 'Archived' ELSE value END;
$$;

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS status_before_archive text;

-- Every write stores the one spelling, whichever screen or script sent it.
CREATE OR REPLACE FUNCTION public.cf_project_status_canonical()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.status := public.cf_project_status(NEW.status);
  IF NEW.status_before_archive IS NOT NULL THEN
    NEW.status_before_archive := public.cf_project_status(NEW.status_before_archive);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cf_project_status_canonical ON public.projects;
CREATE TRIGGER cf_project_status_canonical
  BEFORE INSERT OR UPDATE OF status, status_before_archive ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.cf_project_status_canonical();

-- Fix rows already stored as 'active', 'archived', 'completed', 'on_hold' ...
UPDATE public.projects SET status = public.cf_project_status(status)
WHERE status IS DISTINCT FROM public.cf_project_status(status);
COMMIT;

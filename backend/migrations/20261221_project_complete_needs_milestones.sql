-- A project can be marked Completed only when every milestone is Completed.
-- Found when a project with unfinished milestones was set to Completed, which
-- also freed its site manager for another project.
BEGIN;
CREATE OR REPLACE FUNCTION public.cf_project_complete_needs_milestones()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF lower(coalesce(NEW.status, '')) IN ('completed', 'done')
     AND lower(coalesce(OLD.status, '')) NOT IN ('completed', 'done')
     AND EXISTS (SELECT 1 FROM public.milestones m
                 WHERE m.project_id = NEW.id AND m.status IS DISTINCT FROM 'Completed') THEN
    RAISE EXCEPTION 'Complete every milestone before marking the project Completed';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cf_project_complete_needs_milestones ON public.projects;
CREATE TRIGGER cf_project_complete_needs_milestones
  BEFORE UPDATE OF status ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.cf_project_complete_needs_milestones();
COMMIT;

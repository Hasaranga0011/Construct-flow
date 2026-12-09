-- Milestones are signed off in order, and not before the project starts.
-- Stages may overlap (partial progress on a later stage is allowed), but a stage cannot be marked
-- Completed while an earlier stage (earlier due date) is unfinished. A manually added milestone takes
-- its place in this order by its due date. Applies to every path: Mark Complete, Update progress
-- and site reports, because it runs on the milestones table.
BEGIN;
CREATE OR REPLACE FUNCTION public.cf_milestone_completion_order()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_start date;
  v_today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
  v_open record;
BEGIN
  SELECT start_date INTO v_start FROM public.projects WHERE id = NEW.project_id;
  IF v_start IS NOT NULL AND v_today < v_start
     AND coalesce(NEW.completion_percentage, 0) > coalesce(OLD.completion_percentage, 0) THEN
    RAISE EXCEPTION 'The project starts on %; progress can be recorded from that date', v_start;
  END IF;

  IF NEW.status = 'Completed' AND OLD.status IS DISTINCT FROM 'Completed' AND NEW.due_date IS NOT NULL THEN
    SELECT title, due_date INTO v_open
    FROM public.milestones
    WHERE project_id = NEW.project_id AND id <> NEW.id
      AND due_date IS NOT NULL AND due_date < NEW.due_date
      AND coalesce(status, '') NOT IN ('Completed', 'Cancelled', 'Archived')
    ORDER BY due_date
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Complete "%" (due %) first: milestones are completed in order', v_open.title, v_open.due_date;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cf_milestone_completion_order ON public.milestones;
CREATE TRIGGER cf_milestone_completion_order
  BEFORE UPDATE OF status, completion_percentage ON public.milestones
  FOR EACH ROW EXECUTE FUNCTION public.cf_milestone_completion_order();
COMMIT;

-- Staff salary costing and site manager assignment (Dec 2026).
--  1. A project manager's monthly salary is company overhead. It is NOT added to any
--     project's spent cost. A site manager's monthly salary is charged to their project.
--     Worker (daily) payroll is still charged to the project as before.
--  2. A site manager can be assigned to only one active project at a time
--     (a completed, cancelled or archived project does not count).
-- Safe to run again.
BEGIN;

-- 1a. Which paid slips count towards project cost
ALTER TABLE public.salary_slips ADD COLUMN IF NOT EXISTS counts_in_project_cost boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.cf_salary_slip_cost_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF lower(coalesce(NEW.pay_basis,'')) = 'monthly' THEN
    NEW.counts_in_project_cost := EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW.worker_id AND lower(replace(p.role,' ','_')) IN ('site_manager','sitemanager'));
  ELSE
    NEW.counts_in_project_cost := true;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS salary_slip_cost_flag ON public.salary_slips;
CREATE TRIGGER salary_slip_cost_flag BEFORE INSERT OR UPDATE OF worker_id, pay_basis ON public.salary_slips
FOR EACH ROW EXECUTE FUNCTION public.cf_salary_slip_cost_flag();

-- Existing slips: project manager monthly slips stop counting
UPDATE public.salary_slips s
SET counts_in_project_cost = NOT (lower(coalesce(s.pay_basis,'')) = 'monthly' AND NOT EXISTS (
  SELECT 1 FROM public.profiles p WHERE p.id = s.worker_id AND lower(replace(p.role,' ','_')) IN ('site_manager','sitemanager')))
WHERE counts_in_project_cost IS DISTINCT FROM NOT (lower(coalesce(s.pay_basis,'')) = 'monthly' AND NOT EXISTS (
  SELECT 1 FROM public.profiles p WHERE p.id = s.worker_id AND lower(replace(p.role,' ','_')) IN ('site_manager','sitemanager')));

-- 1b. Project spend uses only slips that count
CREATE OR REPLACE FUNCTION public.refresh_project_spend(p_project_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE po_total numeric; wages numeric; expenses numeric; commitments numeric; budget numeric; manager uuid; threshold integer;
BEGIN
 PERFORM 1 FROM public.projects WHERE id=p_project_id FOR UPDATE;
 SELECT coalesce(sum(CASE WHEN status='Received' THEN total_price
 WHEN status='Delivered' AND quantity_ordered>0 THEN total_price*least(1,quantity_received/quantity_ordered) ELSE 0 END),0)
 INTO po_total FROM public.purchase_orders WHERE project_id=p_project_id;
 SELECT coalesce(sum(coalesce(total_amount,total_pay,0)),0) INTO wages FROM public.salary_slips
 WHERE project_id=p_project_id AND status='Paid' AND counts_in_project_cost;
 SELECT coalesce(sum(amount),0) INTO expenses FROM public.project_expenses WHERE project_id=p_project_id;
 UPDATE public.projects SET spent_cost=po_total+wages+expenses WHERE id=p_project_id;
 SELECT total_budget,pm_id INTO budget,manager FROM public.projects WHERE id=p_project_id;
 SELECT coalesce(sum(CASE WHEN status IN ('Pending Delivery','Confirmed') THEN total_price
 WHEN status='Delivered' AND quantity_ordered>0 THEN total_price*(1-least(1,quantity_received/quantity_ordered)) ELSE 0 END),0)
 INTO commitments FROM public.purchase_orders WHERE project_id=p_project_id;
 IF budget>0 THEN
   FOREACH threshold IN ARRAY ARRAY[90,100] LOOP
     IF (po_total+wages+expenses+commitments)/budget>=threshold/100.0 THEN
       INSERT INTO public.project_budget_alerts(project_id,threshold_pct) VALUES(p_project_id,threshold) ON CONFLICT DO NOTHING;
       IF FOUND THEN
         INSERT INTO public.notifications(user_id,target_role,project_id,title,message,type)
         VALUES(auth.uid(),'super_admin',p_project_id,'Budget '||threshold||'% Exceeded','Project commitments and actual spend reached '||threshold||'% of budget.','general');
         -- skip a project manager whose profile no longer exists (deleted account)
         IF manager IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles WHERE id = manager) THEN
           INSERT INTO public.notifications(user_id,target_user_id,target_role,project_id,title,message,type)
           VALUES(auth.uid(),manager,'pm',p_project_id,'Budget '||threshold||'% Exceeded','Project commitments and actual spend reached '||threshold||'% of budget.','general');
         END IF;
       END IF;
     END IF;
   END LOOP;
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.refresh_project_spend(uuid) FROM PUBLIC;

-- Recalculate every project once with the new rule
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT id FROM public.projects LOOP PERFORM public.refresh_project_spend(r.id); END LOOP;
END $$;

-- 2. One active project per site manager
CREATE OR REPLACE FUNCTION public.cf_one_site_manager_project() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE person uuid; other_name text;
BEGIN
  IF TG_TABLE_NAME = 'project_role_assignments' THEN
    IF lower(replace(coalesce(NEW.role,''),' ','_')) NOT IN ('site_manager','sitemanager') THEN RETURN NEW; END IF;
    person := NEW.user_id;
  ELSE
    person := NEW.site_manager_id;
  END IF;
  IF person IS NULL THEN RETURN NEW; END IF;
  -- Only check when the target project itself is active
  IF EXISTS (SELECT 1 FROM public.projects WHERE id = NEW.project_id AND lower(replace(coalesce(status,''),' ','_')) IN ('completed','cancelled','archived')) THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = person FOR UPDATE;
  SELECT p.name INTO other_name FROM public.projects p
  WHERE p.id <> NEW.project_id
    AND lower(replace(coalesce(p.status,''),' ','_')) NOT IN ('completed','cancelled','archived')
    AND (EXISTS (SELECT 1 FROM public.site_manager_sites s WHERE s.project_id = p.id AND s.site_manager_id = person)
      OR EXISTS (SELECT 1 FROM public.project_role_assignments a WHERE a.project_id = p.id AND a.user_id = person
                 AND lower(replace(a.role,' ','_')) IN ('site_manager','sitemanager')))
  LIMIT 1;
  IF other_name IS NOT NULL THEN
    RAISE EXCEPTION 'Site manager is assigned to another active project. Remove the previous assignment before assigning a new project.'
      USING ERRCODE = '23505', DETAIL = other_name;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS one_site_manager_project ON public.site_manager_sites;
CREATE TRIGGER one_site_manager_project BEFORE INSERT OR UPDATE ON public.site_manager_sites
FOR EACH ROW EXECUTE FUNCTION public.cf_one_site_manager_project();
DROP TRIGGER IF EXISTS one_site_manager_role_project ON public.project_role_assignments;
CREATE TRIGGER one_site_manager_role_project BEFORE INSERT OR UPDATE ON public.project_role_assignments
FOR EACH ROW EXECUTE FUNCTION public.cf_one_site_manager_project();

COMMIT;

-- Check afterwards: site managers who are ALREADY on more than one active project
-- (the rule blocks new ones; fix any listed here by editing those projects).
-- SELECT pr.full_name, string_agg(p.name, ', ') AS projects
-- FROM public.site_manager_sites s
-- JOIN public.projects p ON p.id = s.project_id AND lower(replace(coalesce(p.status,''),' ','_')) NOT IN ('completed','cancelled','archived')
-- JOIN public.profiles pr ON pr.id = s.site_manager_id
-- GROUP BY pr.full_name HAVING count(DISTINCT p.id) > 1;

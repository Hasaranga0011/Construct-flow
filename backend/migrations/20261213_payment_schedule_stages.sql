-- Client payment schedule works like a real contract schedule (December 2026).
-- Before: each client payment had to point at ONE BOQ work item and could not be larger than that
-- item's amount, so a normal stage payment (for example a 20% advance or "30% on completion of the
-- substructure") could not be entered, and choosing the item overwrote the typed amount.
-- Now:
--   * a payment can be linked to a project stage (milestone), or to nothing for an advance /
--     retention payment; a BOQ work item is still accepted but no longer required;
--   * the total of all scheduled payments cannot be more than the contract value
--     (project budget, which already includes client-approved variations);
--   * waived payments do not count towards that total.
-- Safe to run again.
BEGIN;

ALTER TABLE public.client_payment_schedule ADD COLUMN IF NOT EXISTS milestone_id uuid;

CREATE OR REPLACE FUNCTION public.cf_guard_payment_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE contract numeric; scheduled numeric;
BEGIN
  SELECT total_budget INTO contract FROM public.projects WHERE id = NEW.project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found' USING ERRCODE='P0002'; END IF;

  IF NEW.milestone_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.milestones WHERE id = NEW.milestone_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Choose a stage (milestone) from this project';
  END IF;
  IF NEW.boq_item_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.project_boq_lines WHERE id = NEW.boq_item_id AND project_id = NEW.project_id AND active) THEN
    RAISE EXCEPTION 'Choose an active BOQ item from this project';
  END IF;

  IF coalesce(NEW.status,'Pending') <> 'Waived'
     AND (TG_OP = 'INSERT' OR NEW.amount IS DISTINCT FROM OLD.amount OR OLD.status = 'Waived')
     AND coalesce(contract,0) > 0 THEN
    SELECT coalesce(sum(amount),0) INTO scheduled FROM public.client_payment_schedule
     WHERE project_id = NEW.project_id AND id <> NEW.id AND coalesce(status,'Pending') <> 'Waived';
    IF scheduled + NEW.amount > contract + 0.005 THEN
      RAISE EXCEPTION 'Scheduled payments (Rs. %) would be more than the contract value (Rs. %). Reduce the amount, or get a variation approved first.',
        to_char(scheduled + NEW.amount, 'FM999,999,999,990.00'), to_char(contract, 'FM999,999,999,990.00');
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Payments no longer go through the per-BOQ-item check.
DROP TRIGGER IF EXISTS zz_boq_link ON public.client_payment_schedule;
DROP TRIGGER IF EXISTS zz_payment_schedule_guard ON public.client_payment_schedule;
CREATE TRIGGER zz_payment_schedule_guard BEFORE INSERT OR UPDATE ON public.client_payment_schedule
FOR EACH ROW EXECUTE FUNCTION public.cf_guard_payment_schedule();

CREATE OR REPLACE FUNCTION public.create_project_commercial_record(p_project_id uuid,p_kind text,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE saved jsonb; amount_value numeric;
BEGIN
 IF auth.uid() IS NULL OR coalesce(public.cf_current_role(),'') NOT IN ('super_admin','pm') OR NOT coalesce(public.cf_can_manage_project(p_project_id),false) THEN
   RAISE EXCEPTION 'Project management access required' USING ERRCODE='42501'; END IF;
 BEGIN amount_value := (p_data->>'amount')::numeric; EXCEPTION WHEN others THEN amount_value := NULL; END;
 IF amount_value IS NULL OR amount_value<=0 OR amount_value::text IN ('NaN','Infinity','-Infinity') OR nullif(trim(p_data->>'description'),'') IS NULL THEN
   RAISE EXCEPTION 'A description and positive amount are required'; END IF;
 PERFORM 1 FROM public.projects WHERE id=p_project_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Project not found' USING ERRCODE='P0002'; END IF;
 IF p_kind='payment' THEN
   IF p_data->>'due_date' IS NULL THEN RAISE EXCEPTION 'Payment due date required'; END IF;
   INSERT INTO public.client_payment_schedule(project_id,description,amount,due_date,status,created_by,boq_item_id,milestone_id)
   VALUES(p_project_id,trim(p_data->>'description'),amount_value,(p_data->>'due_date')::date,'Pending',auth.uid(),
          nullif(p_data->>'boq_item_id','')::uuid,nullif(p_data->>'milestone_id','')::uuid)
   RETURNING to_jsonb(client_payment_schedule.*) INTO saved;
 ELSIF p_kind='variation' THEN
   IF nullif(trim(p_data->>'title'),'') IS NULL THEN RAISE EXCEPTION 'Variation title required'; END IF;
   INSERT INTO public.variation_orders(project_id,title,description,amount,status,created_by,boq_item_id)
   VALUES(p_project_id,trim(p_data->>'title'),trim(p_data->>'description'),amount_value,'Pending',auth.uid(),nullif(p_data->>'boq_item_id','')::uuid)
   RETURNING to_jsonb(variation_orders.*) INTO saved;
 ELSE RAISE EXCEPTION 'Invalid commercial record kind';
 END IF;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.create_project_commercial_record(uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_project_commercial_record(uuid,text,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

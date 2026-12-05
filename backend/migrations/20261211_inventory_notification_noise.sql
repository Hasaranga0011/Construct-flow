-- Fewer "Project inventory updated" notifications (December 2026).
-- Problem: one site report or delivery sent many identical notifications, because
--   (a) after each report the system recalculates the reorder point of EVERY material in the
--       project, and each of those automatic row updates raised its own notification, and
--   (b) each material row changed in one action raised a separate notification.
-- Fix:
--   (a) a materials update notifies only when something a person changed is different
--       (stock, name, unit, price, status ...), not the automatic reorder-point columns;
--   (b) all material changes of one project in one action give ONE notification per person.
-- Safe to run again.
BEGIN;

-- (a) Ignore automatic reorder-point / timestamp updates.
DROP TRIGGER IF EXISTS cf_role_activity_notification ON public.materials;
DROP TRIGGER IF EXISTS cf_role_activity_notification_change ON public.materials;
CREATE TRIGGER cf_role_activity_notification AFTER INSERT OR DELETE ON public.materials
FOR EACH ROW EXECUTE FUNCTION public.cf_role_activity_notification();
CREATE TRIGGER cf_role_activity_notification_change AFTER UPDATE ON public.materials
FOR EACH ROW
WHEN ((to_jsonb(OLD) - ARRAY['avg_daily_usage','lead_time_days','minimum_threshold','reorder_updated_at','last_updated','updated_at'])
      IS DISTINCT FROM
      (to_jsonb(NEW) - ARRAY['avg_daily_usage','lead_time_days','minimum_threshold','reorder_updated_at','last_updated','updated_at']))
EXECUTE FUNCTION public.cf_role_activity_notification();

-- (b) One inventory notification per project, action and person.
-- The engine's key is "<txid>:materials:<material id>:<operation>:<recipient>"; the material id is
-- replaced by the project id, so the existing unique key merges them.
CREATE OR REPLACE FUNCTION public.cf_group_inventory_notification() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.source_table = 'materials' AND NEW.event_key IS NOT NULL AND NEW.project_id IS NOT NULL THEN
    NEW.event_key := regexp_replace(NEW.event_key, '^([0-9]+:materials:)[^:]+:', '\1' || NEW.project_id::text || ':');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cf_group_inventory_notification ON public.notifications;
CREATE TRIGGER cf_group_inventory_notification BEFORE INSERT ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.cf_group_inventory_notification();

COMMIT;

-- Optional: clear the duplicate inventory notices that were already created
-- (keeps the newest one per person and project).
-- DELETE FROM public.notifications n USING (
--   SELECT id, row_number() OVER (PARTITION BY target_user_id, project_id, title ORDER BY created_at DESC) rn
--   FROM public.notifications WHERE title = 'Project inventory updated') d
-- WHERE n.id = d.id AND d.rn > 1;

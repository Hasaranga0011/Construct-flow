-- Materials: reorder point from usage and lead time, closing delivered orders short,
-- and one stock-usage path (daily site reports).
-- Run once in the Supabase SQL editor. Safe to run again.
BEGIN;

-- 1. Reorder point -----------------------------------------------------------
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS base_minimum numeric;
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS avg_daily_usage numeric;
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS lead_time_days numeric;
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS reorder_updated_at timestamptz;
-- The existing minimum (10% of the BOQ quantity, at least 10) becomes the floor.
UPDATE public.materials SET base_minimum = minimum_threshold WHERE base_minimum IS NULL;

-- Reorder point = average daily usage x supplier lead time x 1.5 (50% safety stock),
-- never below the BOQ-based floor. Usage: site report materials taken from stock (last 30 days,
-- or since the project started). Lead time: average days from order to receipt for this
-- material (last 180 days); 7 days when there is no receipt history.
CREATE OR REPLACE FUNCTION public.recalculate_reorder_points(p_project_id uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE updated integer := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF p_project_id IS NULL AND public.cf_current_role() IS DISTINCT FROM 'super_admin' THEN
      RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';
    END IF;
    IF p_project_id IS NOT NULL AND NOT (public.cf_current_role()='super_admin'
       OR coalesce(public.cf_can_manage_project(p_project_id),false)
       OR coalesce(public.cf_can_record_expense(p_project_id),false)) THEN
      RAISE EXCEPTION 'Project access required' USING ERRCODE='42501';
    END IF;
  END IF;

  WITH scope AS (
    SELECT m.id, m.project_id, coalesce(m.base_minimum, m.minimum_threshold, 10) AS floor_min,
           greatest(7, least(30, (current_date - coalesce(p.start_date, current_date - 30))::int)) AS window_days
    FROM public.materials m JOIN public.projects p ON p.id = m.project_id
    WHERE p_project_id IS NULL OR m.project_id = p_project_id
  ), usage AS (
    SELECT (item->>'material_id')::uuid AS material_id, sum((item->>'qty')::numeric) AS used
    FROM public.site_reports r, jsonb_array_elements(coalesce(r.materials_used,'[]'::jsonb)) item
    WHERE nullif(item->>'material_id','') IS NOT NULL AND r.date >= current_date - 30
      AND (p_project_id IS NULL OR r.project_id = p_project_id)
    GROUP BY 1
  ), lead AS (
    SELECT o.material_id, avg(greatest(1, (o.received_at::date - o.created_at::date)))::numeric AS days
    FROM public.purchase_orders o
    WHERE o.received_at IS NOT NULL AND o.received_at >= now() - interval '180 days'
      AND (p_project_id IS NULL OR o.project_id = p_project_id)
    GROUP BY 1
  ), calc AS (
    SELECT s.id, s.floor_min,
           round(coalesce(u.used,0) / s.window_days, 2) AS daily,
           round(least(60, greatest(1, coalesce(l.days, 7))), 1) AS lead_days
    FROM scope s LEFT JOIN usage u ON u.material_id = s.id LEFT JOIN lead l ON l.material_id = s.id
  )
  UPDATE public.materials m
     SET avg_daily_usage = c.daily,
         lead_time_days = c.lead_days,
         minimum_threshold = greatest(c.floor_min, ceil(c.daily * c.lead_days * 1.5)),
         reorder_updated_at = now()
    FROM calc c
   WHERE m.id = c.id;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated;
END $$;
REVOKE ALL ON FUNCTION public.recalculate_reorder_points(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_reorder_points(uuid) TO authenticated, service_role;

-- 2. Close a delivered order short --------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_purchase_order_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor text:=public.cf_current_role();
BEGIN
 IF auth.uid() IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Approved account required' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
   IF actor NOT IN ('super_admin','pm') OR NOT public.cf_can_manage_project(NEW.project_id) THEN
     RAISE EXCEPTION 'Project management access required' USING ERRCODE='42501'; END IF;
   IF coalesce(NEW.quantity_received,0)<>0 OR NEW.received_at IS NOT NULL OR NEW.received_by IS NOT NULL THEN RAISE EXCEPTION 'New orders cannot contain receipt evidence'; END IF;
   IF NEW.status IS DISTINCT FROM 'Pending Delivery' THEN RAISE EXCEPTION 'New orders must await supplier confirmation'; END IF;
 ELSE
   -- Closing a delivered order short (only via close_purchase_order_short): the ordered quantity
   -- becomes the received quantity so the unreceived balance is released back to the BOQ.
   IF current_setting('cf.po_close_short', true) = 'on' THEN
     IF OLD.status='Delivered' AND NEW.status='Received' AND NEW.quantity_received=OLD.quantity_received
        AND NEW.quantity_ordered=OLD.quantity_received AND OLD.quantity_received>0
        AND (NEW.project_id,NEW.supplier_id,NEW.material_id,NEW.unit_price) IS NOT DISTINCT FROM (OLD.project_id,OLD.supplier_id,OLD.material_id,OLD.unit_price) THEN
       NEW.total_price:=round(NEW.quantity_ordered*NEW.unit_price,2);
       RETURN NEW;
     END IF;
     RAISE EXCEPTION 'Invalid short close';
   END IF;
   IF NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id THEN
     RAISE EXCEPTION 'Order ownership is immutable'; END IF;
   IF NOT (actor='super_admin' OR public.cf_can_manage_project(OLD.project_id)
     OR (actor='supplier' AND OLD.supplier_id=auth.uid())
     OR (actor='site_manager' AND EXISTS(SELECT 1 FROM public.site_manager_sites WHERE project_id=OLD.project_id AND site_manager_id=auth.uid()))) THEN
     RAISE EXCEPTION 'Not your order' USING ERRCODE='42501'; END IF;
   IF actor='site_manager' AND ((NEW.quantity_ordered,NEW.unit_price,NEW.material_id,NEW.expected_date) IS DISTINCT FROM
     (OLD.quantity_ordered,OLD.unit_price,OLD.material_id,OLD.expected_date)
     OR (NEW.status IS DISTINCT FROM OLD.status AND NEW.status<>'Received')) THEN
     RAISE EXCEPTION 'Site managers may only confirm receipt' USING ERRCODE='42501'; END IF;
   IF actor='pm' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('Confirmed','Rejected','Suggested') AND OLD.status<>'Suggested' THEN
     RAISE EXCEPTION 'Managers may only review supplier counter-offers'; END IF;
   IF actor='supplier' THEN
     IF (NEW.quantity_ordered,NEW.unit_price,NEW.material_id,NEW.total_price,NEW.expected_date)
       IS DISTINCT FROM (OLD.quantity_ordered,OLD.unit_price,OLD.material_id,OLD.total_price,OLD.expected_date) THEN
       RAISE EXCEPTION 'Suppliers must propose terms through a counter-offer'; END IF;
     IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status='Pending Delivery' AND NEW.status IN ('Confirmed','Rejected','Suggested'))
       OR (OLD.status='Confirmed' AND NEW.status='Delivered')) THEN
       RAISE EXCEPTION 'Supplier cannot approve its own counter-offer or reopen orders'; END IF;
   END IF;
   IF NEW.status='Delivered' AND OLD.status IS DISTINCT FROM 'Delivered' AND OLD.status<>'Confirmed' THEN
     RAISE EXCEPTION 'Confirm the order before delivery'; END IF;
   IF NEW.status='Delivered' AND NEW.status IS DISTINCT FROM OLD.status AND actor NOT IN ('supplier','super_admin') THEN
     RAISE EXCEPTION 'Supplier delivery confirmation required' USING ERRCODE='42501'; END IF;
   IF OLD.status IN ('Delivered','Received') AND (NEW.quantity_ordered,NEW.unit_price,NEW.total_price,NEW.material_id)
     IS DISTINCT FROM (OLD.quantity_ordered,OLD.unit_price,OLD.total_price,OLD.material_id) THEN
     RAISE EXCEPTION 'Delivered order terms are immutable'; END IF;
   IF OLD.status='Confirmed' AND NEW.status='Confirmed' AND (NEW.quantity_ordered,NEW.unit_price,NEW.material_id)
     IS DISTINCT FROM (OLD.quantity_ordered,OLD.unit_price,OLD.material_id) THEN
     RAISE EXCEPTION 'Confirmed terms require a counter-offer'; END IF;
   IF OLD.status IN ('Received','Rejected','Cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
     RAISE EXCEPTION 'Final orders cannot be reopened'; END IF;
   IF NEW.quantity_received IS DISTINCT FROM OLD.quantity_received OR (NEW.status='Received' AND OLD.status<>'Received') THEN
     IF actor NOT IN ('super_admin','pm','site_manager') OR NEW.quantity_received IS DISTINCT FROM (
       SELECT coalesce(sum(quantity),0) FROM public.delivery_receipts WHERE order_id=NEW.id)
       OR NEW.quantity_received>NEW.quantity_ordered OR (NEW.status='Received' AND NEW.quantity_received<>NEW.quantity_ordered) THEN
       RAISE EXCEPTION 'Stock receipts must use the quantity-aware receipt transaction'; END IF;
   END IF;
 END IF;
 IF NEW.status IS NULL OR NEW.status NOT IN ('Pending Delivery','Confirmed','Suggested','Rejected','Cancelled','Delivered','Received')
 OR NEW.quantity_ordered IS NULL OR NEW.unit_price IS NULL OR NEW.quantity_ordered<=0 OR NEW.unit_price<0 OR NEW.quantity_ordered::text IN ('NaN','Infinity','-Infinity')
 OR NEW.unit_price::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid order quantities or prices'; END IF;
 NEW.total_price:=round(NEW.quantity_ordered*NEW.unit_price,2);
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.close_purchase_order_short(p_order_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.purchase_orders%ROWTYPE; saved jsonb;
BEGIN
  SELECT * INTO o FROM public.purchase_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE='P0002'; END IF;
  IF NOT (public.cf_current_role()='super_admin' OR (public.cf_current_role()='pm' AND coalesce(public.cf_can_manage_project(o.project_id),false))) THEN
    RAISE EXCEPTION 'Project management access required' USING ERRCODE='42501';
  END IF;
  IF length(trim(coalesce(p_reason,''))) < 3 THEN RAISE EXCEPTION 'Enter the reason for closing this order short'; END IF;
  IF o.status <> 'Delivered' THEN RAISE EXCEPTION 'Only a delivered order can be closed short'; END IF;
  IF coalesce(o.quantity_received,0) <= 0 THEN RAISE EXCEPTION 'Receive the accepted quantity before closing the order short'; END IF;
  IF o.quantity_received >= o.quantity_ordered THEN RAISE EXCEPTION 'Nothing is outstanding on this order'; END IF;

  PERFORM set_config('cf.po_close_short', 'on', true);
  UPDATE public.purchase_orders
     SET quantity_ordered = o.quantity_received, status = 'Received'
   WHERE id = o.id
  RETURNING to_jsonb(purchase_orders.*) INTO saved;
  PERFORM set_config('cf.po_close_short', 'off', true);

  INSERT INTO public.workflow_audit(project_id, entity_id, entity, actor_id, event, previous, current)
  VALUES (o.project_id, o.id, 'purchase_orders', auth.uid(), 'CLOSE_SHORT', to_jsonb(o),
          jsonb_build_object('reason', trim(p_reason), 'ordered', o.quantity_ordered, 'received', o.quantity_received,
                             'released_to_boq', o.quantity_ordered - o.quantity_received));
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.close_purchase_order_short(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_purchase_order_short(uuid, text) TO authenticated;

COMMIT;

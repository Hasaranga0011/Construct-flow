-- Fix: approving a site material request failed with "Order material unit must match its BOQ baseline".
-- The order used a global catalog entry found by name only (its unit could differ from the BOQ line),
-- and a catalog id is not the project's stock material, so receipts would not update project stock.
-- Now the order uses the project's own material for the same BOQ line (or same name and unit).
-- Safe to run again.
CREATE OR REPLACE FUNCTION public.review_material_request(p_request_id uuid,p_approve boolean,p_supplier_id uuid DEFAULT NULL,p_unit_price numeric DEFAULT 0,p_expected_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE request public.material_requests%ROWTYPE; new_order public.purchase_orders%ROWTYPE; catalog uuid; supplier text;
BEGIN
 SELECT * INTO request FROM public.material_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE='P0002'; END IF;
 IF auth.uid() IS NULL OR coalesce(public.cf_current_role(),'') NOT IN ('super_admin','pm') OR NOT public.cf_can_manage_project(request.project_id) THEN
 RAISE EXCEPTION 'Not your project request' USING ERRCODE='42501'; END IF;
 IF request.status<>'Pending Approval' THEN RAISE EXCEPTION 'Request has already been reviewed'; END IF;
 IF NOT p_approve THEN
   UPDATE public.material_requests SET status='Rejected',reviewed_by=auth.uid(),reviewed_at=now() WHERE id=p_request_id RETURNING * INTO request;
   RETURN to_jsonb(request);
 END IF;
 IF p_expected_date IS NULL OR p_expected_date < (now() AT TIME ZONE 'Asia/Colombo')::date OR p_unit_price<0
 OR p_unit_price::text IN ('NaN','Infinity','-Infinity') OR request.quantity<=0 THEN RAISE EXCEPTION 'Invalid order terms'; END IF;
 SELECT full_name INTO supplier FROM public.profiles WHERE id=p_supplier_id AND role='supplier' AND is_approved IS TRUE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.project_role_assignments WHERE project_id=request.project_id AND user_id=p_supplier_id AND role='supplier') THEN
 RAISE EXCEPTION 'Choose an approved supplier assigned to this project'; END IF;
 -- Order the project's own stock material (linked to the same BOQ line, else same name and unit), so the
 -- BOQ unit check passes and the site manager's receipt updates this project's stock.
 SELECT m.id INTO catalog FROM public.materials m
 WHERE m.project_id=request.project_id
   AND ((request.boq_item_id IS NOT NULL AND m.boq_item_id=request.boq_item_id)
     OR (lower(trim(m.name))=lower(trim(request.item_name)) AND lower(trim(coalesce(m.unit,'')))=lower(trim(coalesce(request.unit,'')))))
 ORDER BY (request.boq_item_id IS NOT NULL AND m.boq_item_id=request.boq_item_id) DESC
 LIMIT 1;
 IF catalog IS NULL THEN
   SELECT id INTO catalog FROM public.material_catalog
   WHERE lower(name)=lower(request.item_name) AND lower(trim(coalesce(unit,'')))=lower(trim(coalesce(request.unit,''))) LIMIT 1;
 END IF;
 IF catalog IS NULL THEN
 INSERT INTO public.material_catalog(name,unit,category,reference_price) VALUES(request.item_name,request.unit,'General',p_unit_price) RETURNING id INTO catalog;
 END IF;
 INSERT INTO public.purchase_orders(project_id,supplier_id,supplier_name,material_id,quantity_ordered,unit_price,total_price,po_number,items,expected_date,status,request_id)
 VALUES(request.project_id,p_supplier_id,supplier,catalog,request.quantity,p_unit_price,round(request.quantity*p_unit_price,2),
 'PO-'||upper(substr(gen_random_uuid()::text,1,8)),request.item_name,p_expected_date,'Pending Delivery',p_request_id) RETURNING * INTO new_order;
 UPDATE public.material_requests SET status='Ordered',purchase_order_id=new_order.id,reviewed_by=auth.uid(),reviewed_at=now() WHERE id=p_request_id;
 INSERT INTO public.notifications(user_id,target_user_id,target_role,project_id,title,message,type)
 VALUES(auth.uid(),p_supplier_id,'supplier',request.project_id,'New purchase order','Your assigned project has a new material order.','general');
 RETURN to_jsonb(new_order);
END $$;
REVOKE ALL ON FUNCTION public.review_material_request(uuid,boolean,uuid,numeric,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_material_request(uuid,boolean,uuid,numeric,date) TO authenticated;

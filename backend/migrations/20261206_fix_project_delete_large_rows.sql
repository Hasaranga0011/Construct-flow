-- Fix permanent project deletion (December 2026).
-- 1. It failed with "index row size ... exceeds btree maximum" when a project had large rows
--    (project_boq_revisions stores the whole BOQ as JSON) because whole rows were used as index keys.
-- 2. It was too slow for the API's statement timeout: every step turned whole tables into JSON
--    (to_jsonb(row) @> key) instead of joining on key columns.
-- This version tracks each row by its primary-key values only, joins on those columns, and keeps
-- the same behaviour: admin only, exact-name confirmation, project row deleted last, all-or-nothing.
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.permanently_delete_project(p_project_id uuid,p_confirmation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
 project public.projects%ROWTYPE; t record; fk record;
 excluded constant text[] := ARRAY['profiles','workers','audit_events','username_accounts','staff_compensation'];
 parent_keys text[]; child_cols text[]; ref_cols text[]; cond text; key_expr text; match text;
 inserted integer; additions integer; removed integer; progress integer; total integer:=0; attempts integer:=0;
BEGIN
 IF auth.uid() IS NULL OR coalesce(public.cf_current_role(),'')<>'super_admin' THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501'; END IF;
 SELECT * INTO project FROM public.projects WHERE id=p_project_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Project not found' USING ERRCODE='P0002'; END IF;
 IF p_confirmation IS DISTINCT FROM project.name THEN RAISE EXCEPTION 'Type the exact project name to confirm permanent deletion' USING ERRCODE='23514'; END IF;
 PERFORM set_config('cf.deleting_project',p_project_id::text,true);
 PERFORM set_config('cf.deleting_project_recipients',(
  SELECT coalesce(jsonb_agg(DISTINCT person),'[]'::jsonb)::text FROM (
   SELECT pm_id person FROM public.projects WHERE id=p_project_id
   UNION SELECT client_id FROM public.projects WHERE id=p_project_id
   UNION SELECT user_id FROM public.project_role_assignments WHERE project_id=p_project_id
   UNION SELECT coalesce(w.user_id,s.worker_id) FROM public.site_workers s LEFT JOIN public.workers w ON w.id=s.worker_id WHERE s.project_id=p_project_id
   UNION SELECT site_manager_id FROM public.site_manager_sites WHERE project_id=p_project_id
   UNION SELECT pm_id FROM public.pm_projects WHERE project_id=p_project_id
  ) participants WHERE person IS NOT NULL),true);

 -- Primary-key columns of every public table (tables without one fall back to whole-row matching).
 DROP TABLE IF EXISTS pg_temp.cf_rel_keys;
 CREATE TEMP TABLE cf_rel_keys(rel oid PRIMARY KEY, relname text, cols text[]) ON COMMIT DROP;
 INSERT INTO pg_temp.cf_rel_keys
 SELECT c.oid, c.relname,
  (SELECT array_agg(a.attname ORDER BY k.ord) FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(num,ord)
    JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num
   WHERE i.indrelid=c.oid AND i.indisprimary)
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind='r';

 -- Rows to delete, identified by their key values as text (small, so the index never overflows).
 DROP TABLE IF EXISTS pg_temp.cf_delete_rows;
 CREATE TEMP TABLE cf_delete_rows(rel oid, row_key jsonb NOT NULL,
  row_hash text GENERATED ALWAYS AS (md5(row_key::text)) STORED,
  PRIMARY KEY(rel,row_hash)) ON COMMIT DROP;
 INSERT INTO pg_temp.cf_delete_rows(rel,row_key) VALUES('public.projects'::regclass,jsonb_build_object('id',p_project_id::text));

 -- Seed: rows linked by project_id, and rows linked to the project's sites by site_id.
 FOR t IN SELECT k.rel,k.relname,k.cols,a.attname AS linkcol FROM pg_temp.cf_rel_keys k
  JOIN pg_attribute a ON a.attrelid=k.rel AND a.attname IN ('project_id','site_id') AND NOT a.attisdropped
  WHERE k.relname<>ALL(excluded) LOOP
  key_expr := CASE WHEN t.cols IS NULL THEN 'to_jsonb(r)'
   ELSE 'jsonb_build_object('||(SELECT string_agg(format('%L,r.%I::text',col,col),',') FROM unnest(t.cols) col)||')' END;
  IF t.linkcol='project_id' THEN
   EXECUTE format('INSERT INTO pg_temp.cf_delete_rows(rel,row_key) SELECT %s,%s FROM public.%I r WHERE r.project_id=$1 ON CONFLICT DO NOTHING',t.rel,key_expr,t.relname) USING p_project_id;
  ELSIF to_regclass('public.sites') IS NOT NULL THEN
   EXECUTE format('INSERT INTO pg_temp.cf_delete_rows(rel,row_key) SELECT %s,%s FROM public.%I r WHERE r.site_id IN (SELECT id FROM public.sites WHERE project_id=$1) ON CONFLICT DO NOTHING',t.rel,key_expr,t.relname) USING p_project_id;
  END IF;
 END LOOP;

 -- Follow foreign keys: any row that references a row already in the set is added too.
 LOOP
  additions:=0;
  FOR fk IN SELECT c.conrelid, c.confrelid, c.conkey, c.confkey, ck.relname AS child, ck.cols AS child_keys, pk.relname AS parent, pk.cols AS parent_keys
   FROM pg_constraint c
   JOIN pg_temp.cf_rel_keys ck ON ck.rel=c.conrelid
   JOIN pg_temp.cf_rel_keys pk ON pk.rel=c.confrelid
   WHERE c.contype='f' AND ck.relname<>ALL(excluded)
     AND EXISTS (SELECT 1 FROM pg_temp.cf_delete_rows d WHERE d.rel=c.confrelid) LOOP
   SELECT array_agg(a.attname ORDER BY k.ord) INTO child_cols FROM unnest(fk.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=fk.conrelid AND a.attnum=k.num;
   SELECT array_agg(a.attname ORDER BY k.ord) INTO ref_cols FROM unnest(fk.confkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=fk.confrelid AND a.attnum=k.num;
   key_expr := CASE WHEN fk.child_keys IS NULL THEN 'to_jsonb(c)'
    ELSE 'jsonb_build_object('||(SELECT string_agg(format('%L,c.%I::text',col,col),',') FROM unnest(fk.child_keys) col)||')' END;
   IF fk.parent_keys IS NOT NULL AND ref_cols <@ fk.parent_keys THEN
    -- Usual case: the FK points at the parent's key, so join straight on the stored key values.
    SELECT string_agg(format('c.%I::text = d.row_key->>%L',child_cols[i],ref_cols[i]),' AND ') INTO cond FROM generate_subscripts(child_cols,1) i;
    EXECUTE format('INSERT INTO pg_temp.cf_delete_rows(rel,row_key) SELECT %s,%s FROM public.%I c JOIN pg_temp.cf_delete_rows d ON d.rel=%s AND %s ON CONFLICT DO NOTHING',
     fk.conrelid,key_expr,fk.child,fk.confrelid,cond);
   ELSE
    -- Rare case: FK to a non-key unique column; locate the parent rows first.
    match := CASE WHEN fk.parent_keys IS NULL THEN 'to_jsonb(p) @> d.row_key'
     ELSE (SELECT string_agg(format('p.%I::text = d.row_key->>%L',col,col),' AND ') FROM unnest(fk.parent_keys) col) END;
    EXECUTE format('INSERT INTO pg_temp.cf_delete_rows(rel,row_key) SELECT %s,%s FROM public.%I c WHERE (%s) IN (SELECT %s FROM public.%I p JOIN pg_temp.cf_delete_rows d ON d.rel=%s AND %s) ON CONFLICT DO NOTHING',
     fk.conrelid,key_expr,fk.child,
     (SELECT string_agg(format('c.%I',col),',') FROM unnest(child_cols) col),
     (SELECT string_agg(format('p.%I',col),',') FROM unnest(ref_cols) col),
     fk.parent,fk.confrelid,match);
   END IF;
   GET DIAGNOSTICS inserted=ROW_COUNT; additions:=additions+inserted;
  END LOOP;
  EXIT WHEN additions=0;
 END LOOP;

 IF to_regclass('public.sites') IS NOT NULL THEN
  UPDATE public.workers SET site_id=NULL WHERE site_id IN(SELECT id FROM public.sites WHERE project_id=p_project_id);
 END IF;

 -- Delete children in passes until nothing more can go; FK order is resolved by retrying.
 LOOP
  attempts:=attempts+1;
  IF attempts>100 THEN RAISE EXCEPTION 'Project dependencies could not be resolved. No project records were deleted.'; END IF;
  progress:=0;
  FOR t IN SELECT DISTINCT d.rel,k.relname,k.cols FROM pg_temp.cf_delete_rows d JOIN pg_temp.cf_rel_keys k ON k.rel=d.rel ORDER BY k.relname LOOP
   IF t.rel='public.projects'::regclass THEN CONTINUE; END IF;
   match := CASE WHEN t.cols IS NULL THEN 'to_jsonb(r) @> d.row_key'
    ELSE (SELECT string_agg(format('r.%I::text = d.row_key->>%L',col,col),' AND ') FROM unnest(t.cols) col) END;
   BEGIN
    EXECUTE format('DELETE FROM public.%I r USING pg_temp.cf_delete_rows d WHERE d.rel=%s AND %s',t.relname,t.rel,match);
    GET DIAGNOSTICS removed=ROW_COUNT; progress:=progress+removed; total:=total+removed;
   EXCEPTION WHEN foreign_key_violation THEN NULL;
   END;
  END LOOP;
  EXIT WHEN progress=0;
 END LOOP;

 -- Delete the project LAST: financial-history guards must see cleared children.
 BEGIN
  DELETE FROM public.projects WHERE id=p_project_id;
  GET DIAGNOSTICS removed=ROW_COUNT; total:=total+removed;
 EXCEPTION WHEN foreign_key_violation THEN
  RAISE EXCEPTION 'A linked record prevents deletion. No project records were deleted.';
 END;

 -- Nothing that was meant to go may remain.
 FOR t IN SELECT DISTINCT d.rel,k.relname,k.cols FROM pg_temp.cf_delete_rows d JOIN pg_temp.cf_rel_keys k ON k.rel=d.rel LOOP
  match := CASE WHEN t.cols IS NULL THEN 'to_jsonb(r) @> d.row_key'
   ELSE (SELECT string_agg(format('r.%I::text = d.row_key->>%L',col,col),' AND ') FROM unnest(t.cols) col) END;
  EXECUTE format('SELECT count(*) FROM public.%I r JOIN pg_temp.cf_delete_rows d ON d.rel=%s AND %s',t.relname,t.rel,match) INTO removed;
  IF removed>0 THEN RAISE EXCEPTION 'A linked record prevents deletion. No project records were deleted.'; END IF;
 END LOOP;
 RETURN jsonb_build_object('status','deleted','message',format('Project %s permanently deleted',project.name),'deleted_rows',total);
END $$;
REVOKE ALL ON FUNCTION public.permanently_delete_project(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.permanently_delete_project(uuid,text) TO authenticated;

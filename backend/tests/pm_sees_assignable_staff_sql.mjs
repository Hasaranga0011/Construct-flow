// A PM sees approved assignable staff; other roles keep their narrower view.
// Run: node backend/tests/pm_sees_assignable_staff_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
await db.exec(`
 CREATE SCHEMA auth; CREATE TABLE auth.me(id uuid, role text);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM auth.me LIMIT 1 $$;
 CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text, is_approved boolean, full_name text);
 CREATE TABLE public.workers(id uuid, user_id uuid);
 CREATE TABLE public.project_role_assignments(user_id uuid, project_id uuid);
 CREATE FUNCTION public.cf_role() RETURNS text LANGUAGE sql AS $$ SELECT role FROM auth.me LIMIT 1 $$;
 CREATE FUNCTION public.cf_is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT public.cf_role() = 'super_admin' $$;
 CREATE FUNCTION public.cf_worker_access(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
 CREATE FUNCTION public.cf_project_access(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
 INSERT INTO public.profiles VALUES
  ('00000000-0000-0000-0000-000000000001','pm',true,'PM1'),
  ('00000000-0000-0000-0000-000000000002','site_manager',true,'Sitemanager2'),
  ('00000000-0000-0000-0000-000000000003','worker',true,'Worker 3'),
  ('00000000-0000-0000-0000-000000000004','worker',false,'Unapproved'),
  ('00000000-0000-0000-0000-000000000005','Site Manager',true,'Old spelling');`);
await db.exec(await readFile(new URL('../migrations/20261224_pm_sees_assignable_staff.sql', import.meta.url), 'utf8'));
const sees = async (who, role, target) => {
  await db.exec(`DELETE FROM auth.me; INSERT INTO auth.me VALUES ('${who}','${role}')`);
  return (await db.query(`SELECT public.cf_profile_access('${target}') ok`)).rows[0].ok;
};
const PM = '00000000-0000-0000-0000-000000000001';
assert.equal(await sees(PM, 'pm', '00000000-0000-0000-0000-000000000002'), true);
assert.equal(await sees(PM, 'pm', '00000000-0000-0000-0000-000000000003'), true);
assert.equal(await sees(PM, 'pm', '00000000-0000-0000-0000-000000000005'), true);
assert.equal(await sees(PM, 'pm', '00000000-0000-0000-0000-000000000004'), false);
assert.equal(await sees('00000000-0000-0000-0000-000000000003', 'worker', '00000000-0000-0000-0000-000000000002'), false);
assert.equal(await sees('00000000-0000-0000-0000-000000000002', 'site_manager', '00000000-0000-0000-0000-000000000003'), false);
console.log('PASS a PM sees approved assignable staff; workers and site managers do not');

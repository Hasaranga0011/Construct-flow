// Who can read daily site reports (site_reports policies). Run: node backend/tests/site_reports_visibility_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [ADMIN, ADMIN_LEGACY, PM, PM_LEGACY, SM, CLIENT, WORKER, WREC, SUP, OTHER_PM, OTHER_SM, P, P2] =
  [1, 11, 2, 22, 3, 4, 5, 55, 6, 7, 8, 100, 200].map(id);
await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated' $$;
 CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_approved boolean DEFAULT true, is_active boolean DEFAULT true);
 CREATE TABLE projects(id uuid PRIMARY KEY, pm_id uuid, client_id uuid);
 CREATE TABLE project_role_assignments(project_id uuid, user_id uuid, role text);
 CREATE TABLE site_manager_sites(project_id uuid, site_manager_id uuid);
 CREATE TABLE workers(id uuid PRIMARY KEY, user_id uuid);
 CREATE TABLE site_workers(project_id uuid, worker_id uuid);
 CREATE TABLE purchase_orders(project_id uuid, supplier_id uuid);
 CREATE TABLE sites(id uuid PRIMARY KEY, project_id uuid);
 CREATE TABLE variation_orders(id serial PRIMARY KEY, project_id uuid);
 CREATE TABLE client_payment_schedule(id serial PRIMARY KEY, project_id uuid);
 GRANT USAGE ON SCHEMA auth TO authenticated;
`);
// The live table and its original policies, as first created.
await db.exec((await readFile(new URL('../migrations/20260926_site_reports.sql', import.meta.url), 'utf8')));
await db.exec(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;`);
// The live role helpers (same bodies as the migrations).
const userStatus = await readFile(new URL('../migrations/20261214_user_active_status.sql', import.meta.url), 'utf8');
const roleFn = userStatus.slice(userStatus.indexOf('CREATE OR REPLACE FUNCTION public.cf_current_role'), userStatus.indexOf('$$;', userStatus.indexOf('CREATE OR REPLACE FUNCTION public.cf_current_role')) + 3);
await db.exec(roleFn);
const sec = await readFile(new URL('../migrations/20261116_workflow_security_boundaries.sql', import.meta.url), 'utf8');
const accessStart = sec.indexOf('CREATE OR REPLACE FUNCTION public.cf_project_access');
await db.exec(sec.slice(accessStart, sec.indexOf('$$;', accessStart) + 3));
// The restrictive policies that also apply to this table in production.
await db.exec(`
 CREATE POLICY approved_account_required ON site_reports AS RESTRICTIVE FOR ALL TO authenticated USING (cf_current_role() IS NOT NULL);
 CREATE POLICY project_scope_required ON site_reports AS RESTRICTIVE FOR ALL TO authenticated USING (cf_project_access(project_id));
`);

for (const [u, r] of [[ADMIN, 'super_admin'], [ADMIN_LEGACY, 'admin'], [PM, 'pm'], [PM_LEGACY, 'project_manager'], [SM, 'site_manager'],
  [CLIENT, 'client'], [WORKER, 'worker'], [SUP, 'supplier'], [OTHER_PM, 'pm'], [OTHER_SM, 'site_manager']]) {
  await db.query('INSERT INTO profiles(id,role) VALUES($1,$2)', [u, r]);
}
await db.query('INSERT INTO projects VALUES($1,$2,$3),($4,$5,NULL)', [P, PM, CLIENT, P2, OTHER_PM]);
await db.query('INSERT INTO project_role_assignments VALUES($1,$2,$3)', [P, PM_LEGACY, 'pm']);
await db.query('INSERT INTO site_manager_sites VALUES($1,$2),($3,$4)', [P, SM, P2, OTHER_SM]);
await db.query('INSERT INTO workers VALUES($1,$2)', [WREC, WORKER]);
await db.query('INSERT INTO site_workers VALUES($1,$2)', [P, WREC]);
await db.query('INSERT INTO purchase_orders VALUES($1,$2)', [P, SUP]);
const report = (project, sm, date) => db.query(
  'INSERT INTO site_reports(project_id,site_manager_id,date,work_completed) VALUES($1,$2,$3,$4)', [project, sm, date, `report ${date}`]);
await report(P, SM, '2026-12-02');
await report(P, SM, '2026-12-04');
await report(P2, OTHER_SM, '2026-12-05');

const sees = async u => {
  await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [u]); await db.exec('SET ROLE authenticated');
  const rows = (await db.query('SELECT work_completed FROM site_reports ORDER BY date')).rows.map(r => r.work_completed);
  await db.exec('RESET ROLE'); return rows;
};
assert.deepEqual(await sees(ADMIN_LEGACY), [], 'bug reproduced');
console.log('BUG REPRODUCED: an admin whose stored role is "admin" sees no site reports');

const migration = await readFile(new URL('../migrations/20261216_site_reports_read_roles.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration); // re-runnable

const ALL = ['report 2026-12-02', 'report 2026-12-04', 'report 2026-12-05'];
const P_ONLY = ['report 2026-12-02', 'report 2026-12-04'];
const expect = {
  'admin (role super_admin)': [ADMIN, ALL],
  'admin (role "admin")': [ADMIN_LEGACY, ALL],
  'project PM': [PM, P_ONLY],
  'assigned PM (role project_manager)': [PM_LEGACY, P_ONLY],
  'assigned site manager': [SM, P_ONLY],
  'client of the project': [CLIENT, P_ONLY],
  'worker': [WORKER, []],
  'supplier': [SUP, []],
  'PM of another project': [OTHER_PM, ['report 2026-12-05']],
  'SM of another project': [OTHER_SM, ['report 2026-12-05']],
};
for (const [who, [u, want]] of Object.entries(expect)) {
  assert.deepEqual(await sees(u), want, who);
  console.log('PASS', who.padEnd(36), want.length, 'reports');
}
await db.query('UPDATE profiles SET is_active=false WHERE id=$1', [ADMIN_LEGACY]);
assert.deepEqual(await sees(ADMIN_LEGACY), [], 'deactivated admin');
console.log('PASS deactivated admin sees nothing');
await db.query("UPDATE profiles SET is_approved=false WHERE id=$1", [CLIENT]);
assert.deepEqual(await sees(CLIENT), [], 'unapproved client');
console.log('PASS unapproved client sees nothing');

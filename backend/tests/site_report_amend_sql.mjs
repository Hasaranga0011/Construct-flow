// Correcting a site report (amend_site_report). Run: node backend/tests/site_report_amend_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [ADMIN, PM, SM, SM2, CLIENT, WORKER, OTHER_PM, P, P2] = [1, 2, 3, 4, 5, 6, 7, 100, 200].map(id);
await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated' $$;
 CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_approved boolean DEFAULT true, is_active boolean DEFAULT true, full_name text);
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
await db.exec(await readFile(new URL('../migrations/20260926_site_reports.sql', import.meta.url), 'utf8'));
const userStatus = await readFile(new URL('../migrations/20261214_user_active_status.sql', import.meta.url), 'utf8');
const r0 = userStatus.indexOf('CREATE OR REPLACE FUNCTION public.cf_current_role');
await db.exec(userStatus.slice(r0, userStatus.indexOf('$$;', r0) + 3));
const sec = await readFile(new URL('../migrations/20261116_workflow_security_boundaries.sql', import.meta.url), 'utf8');
const a0 = sec.indexOf('CREATE OR REPLACE FUNCTION public.cf_project_access');
await db.exec(sec.slice(a0, sec.indexOf('$$;', a0) + 3));
await db.exec(await readFile(new URL('../migrations/20261216_site_reports_read_roles.sql', import.meta.url), 'utf8'));
await db.exec(`GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA public TO authenticated;`);
const migration = await readFile(new URL('../migrations/20261217_site_report_amendments.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration); // re-runnable

for (const [u, r] of [[ADMIN, 'admin'], [PM, 'pm'], [SM, 'site_manager'], [SM2, 'site_manager'], [CLIENT, 'client'], [WORKER, 'worker'], [OTHER_PM, 'pm']]) {
  await db.query('INSERT INTO profiles(id,role,full_name) VALUES($1,$2,$3)', [u, r, r]);
}
await db.query('INSERT INTO projects VALUES($1,$2,$3),($4,$5,NULL)', [P, PM, CLIENT, P2, OTHER_PM]);
await db.query('INSERT INTO site_manager_sites VALUES($1,$2),($1,$3)', [P, SM, SM2]);
const today = (await db.query("SELECT ((now() AT TIME ZONE 'Asia/Colombo')::date)::text AS d")).rows[0].d;
const yesterday = (await db.query("SELECT ((now() AT TIME ZONE 'Asia/Colombo')::date - 1)::text AS d")).rows[0].d;
const add = async (date) => (await db.query(
  'INSERT INTO site_reports(project_id,site_manager_id,date,work_completed,workers_present_count) VALUES($1,$2,$3,$4,3) RETURNING id', [P, SM, date, 'colum flootings'])).rows[0].id;
const todayReport = await add(today);
const oldReport = await add(yesterday);

const as = async (u, sql, params = []) => {
  await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [u]); await db.exec('SET ROLE authenticated');
  try { return await db.query(sql, params); } finally { await db.exec('RESET ROLE'); }
};
const amend = (u, report, text, workers, reason) => as(u, 'SELECT amend_site_report($1,$2,$3,NULL,$4) AS r', [report, text, workers, reason]);
const fails = async (fn, pattern, label) => { await assert.rejects(fn, e => pattern.test(e.message), label); console.log('PASS', label); };
const ok = async (fn, label) => { await fn(); console.log('PASS', label); };

await ok(() => amend(SM, todayReport, 'Column footings excavated and reinforcement fixed', 2, 'Spelling and worker count'), 'site manager corrects own report on the report day');
const row = (await db.query('SELECT work_completed, workers_present_count, amendment_count, amended_at FROM site_reports WHERE id=$1', [todayReport])).rows[0];
assert.equal(row.work_completed, 'Column footings excavated and reinforcement fixed');
assert.equal(row.workers_present_count, 2);
assert.equal(row.amendment_count, 1);
assert.ok(row.amended_at);
const history = (await db.query('SELECT amended_by_role, reason, before_data, after_data FROM site_report_amendments WHERE report_id=$1', [todayReport])).rows;
assert.equal(history.length, 1);
assert.equal(history[0].before_data.work_completed, 'colum flootings');
assert.equal(history[0].before_data.workers_present_count, 3);
assert.equal(history[0].after_data.workers_present_count, 2);
console.log('PASS old and new values and the reason are kept');

await fails(() => amend(SM, oldReport, 'Column footings', 2, 'Late correction'), /only today's report/, "site manager cannot correct an earlier day's report");
await fails(() => amend(SM2, todayReport, 'Other text here', 2, 'Not my report'), /cannot change this report/, "another site manager cannot correct someone else's report");
await ok(() => amend(PM, oldReport, 'Column footings excavated', 2, 'Corrected after site visit'), 'project PM corrects an earlier report');
await ok(() => amend(ADMIN, oldReport, 'Column footings excavated fully', 2, 'Admin correction for records'), 'admin (stored role "admin") corrects any report');
await fails(() => amend(OTHER_PM, todayReport, 'Some other text', 2, 'Not my project'), /cannot change this report/, 'PM of another project cannot correct it');
await fails(() => amend(CLIENT, todayReport, 'Some other text', 2, 'Client edit'), /cannot change this report/, 'client cannot correct a report');
await fails(() => amend(WORKER, todayReport, 'Some other text', 2, 'Worker edit'), /cannot change this report/, 'worker cannot correct a report');
await fails(() => amend(PM, oldReport, 'Column footings excavated fully', 2, 'Same text again'), /Nothing was changed/, 'an amendment must change something');
await fails(() => amend(PM, oldReport, 'New text here', 2, 'no'), /reason/, 'a reason is required');
await fails(() => amend(PM, oldReport, 'New text', -1, 'Bad worker count'), /between 0 and 1000/, 'worker count is checked');

await fails(() => as(SM, "UPDATE site_reports SET work_completed='silent change' WHERE id=$1 RETURNING id", [todayReport]).then(r => { if (!r.rows.length) throw new Error('no row updated'); }), /no row updated|permission|policy/, 'direct edit without an amendment is not possible');
await fails(() => as(ADMIN, 'DELETE FROM site_report_amendments'), /permission|cannot be changed/, 'amendment history cannot be deleted');

const seen = async u => (await as(u, 'SELECT count(*)::int AS n FROM site_report_amendments')).rows[0].n;
assert.equal(await seen(PM), 3); assert.equal(await seen(CLIENT), 3); assert.equal(await seen(OTHER_PM), 0); assert.equal(await seen(WORKER), 0);
console.log('PASS history is visible to the project team and client only');

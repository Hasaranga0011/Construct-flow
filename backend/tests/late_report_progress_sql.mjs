// A late site report cannot move milestone progress (submit_site_report_with_usage).
// Run: node backend/tests/late_report_progress_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
const P = '00000000-0000-0000-0000-000000000100', FOUNDATION = '00000000-0000-0000-0000-0000000000f1', CEMENT = '00000000-0000-0000-0000-0000000000c1';
await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000003'::uuid $$;
 CREATE TABLE projects(id uuid PRIMARY KEY);
 CREATE TABLE materials(id uuid PRIMARY KEY, project_id uuid, name text, unit text, current_stock numeric);
 CREATE TABLE milestones(id uuid PRIMARY KEY, project_id uuid, title text, status text, completion_percentage numeric, actual_date date);
 CREATE TABLE milestone_media(milestone_id uuid, url text, media_url text, media_type text, uploaded_by uuid);
 CREATE TABLE site_reports(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid, site_id uuid, site_manager_id uuid, date date,
   work_completed text, workers_present_count int, materials_used jsonb, photos text[], blockers text, milestone_progress jsonb);
 CREATE FUNCTION public.cf_can_record_expense(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
`);
await db.exec(await readFile(new URL('../migrations/20261219_late_report_no_progress.sql', import.meta.url), 'utf8'));
await db.query('INSERT INTO projects VALUES($1)', [P]);
await db.query("INSERT INTO milestones VALUES($1,$2,'2. Foundation','In Progress',35,NULL)", [FOUNDATION, P]);
await db.query("INSERT INTO materials VALUES($1,$2,'Cement (OPC 50kg bag)','Bag',40)", [CEMENT, P]);

const submit = (date, pct, materials = []) => db.query('SELECT submit_site_report_with_usage($1::jsonb)', [JSON.stringify({
  project_id: P, date, work_completed: 'Footings', materials_used: materials,
  milestone_progress: pct == null ? [] : [{ milestone_id: FOUNDATION, completion_percentage: pct }] })]);
const progress = async () => Number((await db.query('SELECT completion_percentage FROM milestones WHERE id=$1', [FOUNDATION])).rows[0].completion_percentage);

await submit('2026-12-08', 60);
await submit('2026-12-09', 70);
assert.equal(await progress(), 70);
console.log('PASS reports in date order move progress (35 → 60 → 70)');

await assert.rejects(() => submit('2026-12-03', 91), /only in the newest report\. A report for 09 Dec 2026 already exists/);
assert.equal(await progress(), 70);
assert.equal(Number((await db.query("SELECT count(*) FROM site_reports WHERE date='2026-12-03'")).rows[0].count), 0);
console.log('PASS a late report (3 Dec, after 9 Dec) cannot change progress; nothing saved');

await submit('2026-12-03', null, [{ name: 'Cement (OPC 50kg bag)', qty: 5, unit: 'Bag', material_id: CEMENT }]);
assert.equal(Number((await db.query('SELECT current_stock FROM materials WHERE id=$1', [CEMENT])).rows[0].current_stock), 35);
console.log('PASS the same late report without progress is saved (work, workers, stock used)');

await submit('2026-12-10', 80);
assert.equal(await progress(), 80);
console.log('PASS the newest report still moves progress');

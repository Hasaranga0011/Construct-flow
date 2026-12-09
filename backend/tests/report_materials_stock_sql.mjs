// Site report materials must come from project stock (submit_site_report_with_usage).
// Run: node backend/tests/report_materials_stock_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
const P = '00000000-0000-0000-0000-000000000100', CEMENT = '00000000-0000-0000-0000-0000000000c1', SM = '00000000-0000-0000-0000-000000000003';
await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${SM}'::uuid $$;
 CREATE TABLE projects(id uuid PRIMARY KEY);
 CREATE TABLE materials(id uuid PRIMARY KEY, project_id uuid, name text, unit text, current_stock numeric);
 CREATE TABLE milestones(id uuid PRIMARY KEY, project_id uuid, title text, status text, completion_percentage numeric, actual_date date);
 CREATE TABLE milestone_media(milestone_id uuid, url text, media_url text, media_type text, uploaded_by uuid);
 CREATE TABLE site_reports(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid, site_id uuid, site_manager_id uuid, date date,
   work_completed text, workers_present_count int, materials_used jsonb, photos text[], blockers text, milestone_progress jsonb);
 CREATE FUNCTION public.cf_can_record_expense(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
`);
const migration = await readFile(new URL(process.env.MIGRATION || '../migrations/20261218_report_materials_from_stock.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration); // re-runnable
await db.query('INSERT INTO projects VALUES($1)', [P]);
await db.query("INSERT INTO materials VALUES($1,$2,'Cement (OPC 50kg bag)','Bag',40)", [CEMENT, P]);

const submit = materials => db.query('SELECT submit_site_report_with_usage($1::jsonb) AS r', [JSON.stringify({
  project_id: P, date: '2026-12-09', work_completed: 'Column footing concrete', materials_used: materials })]);
const stock = async () => Number((await db.query('SELECT current_stock FROM materials WHERE id=$1', [CEMENT])).rows[0].current_stock);
const reports = async () => Number((await db.query('SELECT count(*) FROM site_reports')).rows[0].count);

await assert.rejects(() => submit([{ name: 'Cement (50kg Bag)', qty: 50000, unit: 'bags' }]), /from this project's stock/);
assert.equal(await stock(), 40); assert.equal(await reports(), 0);
console.log('PASS a typed material name (not a stock item) is refused; nothing saved');

await assert.rejects(() => submit([{ name: 'Cement', qty: 5, material_id: CEMENT }, { name: 'Nails', qty: 2 }]), /from this project's stock/);
assert.equal(await stock(), 40); assert.equal(await reports(), 0);
console.log('PASS one free-text line in a mixed report refuses the whole report');

await assert.rejects(() => submit([{ name: 'Cement', qty: 50000, material_id: CEMENT }]), /Not enough Cement \(OPC 50kg bag\) in stock: 40/);
assert.equal(await stock(), 40);
console.log('PASS more than the stock is refused');

await submit([{ name: 'Cement (OPC 50kg bag)', qty: 8, unit: 'Bag', material_id: CEMENT }]);
assert.equal(await stock(), 32); assert.equal(await reports(), 1);
console.log('PASS stock item within stock: report saved and 8 bags deducted');

await submit([]);
assert.equal(await reports(), 2);
console.log('PASS a report without materials is still saved');

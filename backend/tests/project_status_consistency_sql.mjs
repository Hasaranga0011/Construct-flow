// Project statuses keep one spelling, including old rows and raw writes.
// Run: node backend/tests/project_status_consistency_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
await db.exec(`
 CREATE TABLE public.projects(id int PRIMARY KEY, status text);
 CREATE TABLE public.milestones(id serial PRIMARY KEY, project_id int, status text);
 INSERT INTO public.projects VALUES (1,'active'),(2,'archived'),(3,'completed'),(4,'on_hold'),(5,'Planning'),(6,'In Progress');
 INSERT INTO public.milestones(project_id,status) VALUES (6,'Pending');`);
const read = name => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
await db.exec(await read('20261221_project_complete_needs_milestones.sql'));
const sql = await read('20261222_project_status_consistency.sql');
await db.exec(sql); await db.exec(sql);
const statuses = async () => (await db.query(`SELECT status FROM public.projects ORDER BY id`)).rows.map(r => r.status);
assert.deepEqual(await statuses(), ['In Progress', 'Archived', 'Completed', 'On Hold', 'Planning', 'In Progress']);
await db.exec(`INSERT INTO public.projects(id,status) VALUES (7,'active')`);
await db.exec(`UPDATE public.projects SET status='archived', status_before_archive='on_hold' WHERE id=4`);
assert.deepEqual((await db.query(`SELECT status, status_before_archive b FROM public.projects WHERE id=4`)).rows[0], { status: 'Archived', b: 'On Hold' });
assert.equal((await db.query(`SELECT status FROM public.projects WHERE id=7`)).rows[0].status, 'In Progress');
await assert.rejects(db.exec(`UPDATE public.projects SET status='completed' WHERE id=6`), /Complete every milestone/);
console.log('PASS project statuses are stored in one spelling and archive keeps the old status');

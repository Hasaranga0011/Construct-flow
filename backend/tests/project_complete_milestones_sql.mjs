// A project cannot become Completed while a milestone is unfinished.
// Run: node backend/tests/project_complete_milestones_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
await db.exec(`
 CREATE TABLE public.projects(id int PRIMARY KEY, name text, status text);
 CREATE TABLE public.milestones(id serial PRIMARY KEY, project_id int, status text);
 INSERT INTO public.projects VALUES (1,'Galle','Active'),(2,'Empty','Active'),(3,'Old','completed');
 INSERT INTO public.milestones(project_id,status) VALUES (1,'Completed'),(1,'In Progress'),(3,'Pending');`);
const sql = await readFile(new URL('../migrations/20261221_project_complete_needs_milestones.sql', import.meta.url), 'utf8');
await db.exec(sql); await db.exec(sql);
for (const status of ['Completed', 'completed', 'done'])
  await assert.rejects(db.exec(`UPDATE public.projects SET status='${status}' WHERE id=1`), /Complete every milestone/);
await db.exec(`UPDATE public.projects SET name='Galle Karapitiya', status='On Hold' WHERE id=1`);
await db.exec(`UPDATE public.milestones SET status='Completed' WHERE project_id=1`);
await db.exec(`UPDATE public.projects SET status='Completed' WHERE id=1`);
await db.exec(`UPDATE public.projects SET status='Completed' WHERE id=2`);
await db.exec(`UPDATE public.projects SET name='Old renamed' WHERE id=3`);
const rows = (await db.query(`SELECT id,status FROM public.projects ORDER BY id`)).rows;
assert.deepEqual(rows.map(r => r.status), ['Completed', 'Completed', 'completed']);
console.log('PASS project completes only when every milestone is Completed');

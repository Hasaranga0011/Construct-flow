// Milestones are completed in order, and no progress is recorded before the project starts.
// Run: node backend/tests/milestone_completion_order_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
await db.exec(`
 CREATE TABLE public.projects(id int PRIMARY KEY, start_date date);
 CREATE TABLE public.milestones(id int PRIMARY KEY, project_id int, title text, due_date date, status text, completion_percentage numeric);
 INSERT INTO public.projects VALUES (1, '2026-01-01'), (2, '2099-01-01');
 INSERT INTO public.milestones VALUES
  (1,1,'Phase 1 - Preliminaries','2026-02-01','Pending',0),
  (2,1,'Phase 2 - Substructure','2026-03-01','Pending',0),
  (3,1,'Phase 3 - Superstructure','2026-04-01','Pending',0),
  (4,1,'Boundary wall (manual)','2026-03-01','Pending',0),
  (5,2,'Future phase','2099-02-01','Pending',0);`);
const sql = await readFile(new URL('../migrations/20261223_milestone_completion_order.sql', import.meta.url), 'utf8');
await db.exec(sql); await db.exec(sql);
const done = id => db.exec(`UPDATE public.milestones SET status='Completed', completion_percentage=100 WHERE id=${id}`);

await assert.rejects(done(3), /Complete "Phase 1 - Preliminaries" \(due 2026-02-01\) first/);
await db.exec(`UPDATE public.milestones SET status='In Progress', completion_percentage=40 WHERE id=3`); // overlap allowed
await done(1);
await done(2);                       // same due date as the manual milestone: treated as parallel
await assert.rejects(done(3), /Complete "Boundary wall \(manual\)" \(due 2026-03-01\) first/);
await done(4);
await done(3);
await assert.rejects(db.exec(`UPDATE public.milestones SET status='In Progress', completion_percentage=10 WHERE id=5`), /starts on 2099-01-01/);
await db.exec(`UPDATE public.milestones SET title='Renamed' WHERE id=5`);
const rows = (await db.query(`SELECT status FROM public.milestones WHERE project_id=1 ORDER BY id`)).rows.map(r => r.status);
assert.deepEqual(rows, ['Completed', 'Completed', 'Completed', 'Completed']);
console.log('PASS milestones complete in order and not before the project starts');

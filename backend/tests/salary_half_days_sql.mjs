// Half-day pay migration: salary_slips.total_days becomes numeric in 0.5 steps.
// Run: node backend/tests/salary_half_days_sql.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
await db.exec(`CREATE TABLE public.salary_slips(id serial primary key, total_days INTEGER DEFAULT 0, basic_pay numeric);
INSERT INTO public.salary_slips(total_days,basic_pay) VALUES (3,10500);`);
const sql = readFileSync(new URL('../migrations/20261220_salary_half_days.sql', import.meta.url), 'utf8');
await db.exec(sql);
await db.exec(sql); // safe to run twice
await db.exec(`INSERT INTO public.salary_slips(total_days,basic_pay) VALUES (2.5,8750)`);
const rows = (await db.query(`SELECT total_days::text d FROM public.salary_slips ORDER BY id`)).rows.map(r => r.d);
assert.deepEqual(rows, ['3.0', '2.5']);
await assert.rejects(db.exec(`INSERT INTO public.salary_slips(total_days) VALUES (2.3)`));
await assert.rejects(db.exec(`INSERT INTO public.salary_slips(total_days) VALUES (-1)`));
console.log('PASS salary slips keep existing days and accept half days only');

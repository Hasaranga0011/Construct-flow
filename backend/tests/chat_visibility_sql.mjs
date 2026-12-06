// Who can read which chat message (client_messages read policy). Run: node backend/tests/chat_visibility_sql.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../.validation-db/node_modules/@electric-sql/pglite/dist/index.js';
const db = new PGlite();
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [ADMIN, PM, SM, CLIENT, WORKER, WREC, SUP, OTHER_PM, OTHER_WORKER, P, P2] = [1, 2, 3, 4, 5, 55, 6, 7, 8, 100, 200].map(id);
await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE TABLE profiles(id uuid PRIMARY KEY, role text, is_approved boolean DEFAULT true, is_active boolean DEFAULT true);
 CREATE TABLE projects(id uuid PRIMARY KEY, pm_id uuid, client_id uuid);
 CREATE TABLE pm_projects(project_id uuid, pm_id uuid);
 CREATE TABLE project_role_assignments(project_id uuid, user_id uuid, role text);
 CREATE TABLE site_manager_sites(project_id uuid, site_manager_id uuid);
 CREATE TABLE workers(id uuid PRIMARY KEY, user_id uuid);
 CREATE TABLE site_workers(project_id uuid, worker_id uuid);
 CREATE TABLE purchase_orders(project_id uuid, supplier_id uuid);
 CREATE TABLE client_messages(id serial PRIMARY KEY, project_id uuid, sender_id uuid, receiver_id uuid, sender_role text, receiver_role text, message_text text);
 ALTER TABLE client_messages ENABLE ROW LEVEL SECURITY; ALTER TABLE client_messages FORCE ROW LEVEL SECURITY;
 GRANT USAGE ON SCHEMA auth TO authenticated; GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
 -- the live helper functions (same bodies as the migrations)
 CREATE FUNCTION cf_current_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT CASE WHEN role IN ('admin','super_admin') THEN 'super_admin' ELSE role END FROM profiles WHERE id=auth.uid() AND is_approved AND is_active IS NOT FALSE $$;
 CREATE FUNCTION cf_is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce(cf_current_role()='super_admin',false) $$;
`);
const fx = await readFile(new URL('../migrations/20261010_fix_admin_messaging.sql', import.meta.url), 'utf8');
const fn = fx.slice(fx.indexOf('CREATE OR REPLACE FUNCTION public.cf_user_project_access'), fx.indexOf('$$;', fx.indexOf('CREATE OR REPLACE FUNCTION public.cf_user_project_access')) + 3);
await db.exec(fn);
// the old (live) policy, to prove the bug, then the new migration
await db.exec(`CREATE POLICY cf_client_messages_select ON client_messages FOR SELECT TO authenticated USING (cf_is_admin() OR sender_id = auth.uid() OR receiver_id = auth.uid());`);
for (const [u, r] of [[ADMIN,'super_admin'],[PM,'pm'],[SM,'site_manager'],[CLIENT,'client'],[WORKER,'worker'],[SUP,'supplier'],[OTHER_PM,'pm'],[OTHER_WORKER,'worker']]) await db.query('INSERT INTO profiles(id,role) VALUES($1,$2)', [u, r]);
await db.query('INSERT INTO projects VALUES($1,$2,$3),($4,$5,NULL)', [P, PM, CLIENT, P2, OTHER_PM]);
await db.query('INSERT INTO site_manager_sites VALUES($1,$2)', [P, SM]);
await db.query('INSERT INTO workers VALUES($1,$2)', [WREC, WORKER]);
await db.query('INSERT INTO site_workers VALUES($1,$2),($3,$4)', [P, WREC, P2, OTHER_WORKER]);
await db.query('INSERT INTO purchase_orders VALUES($1,$2)', [P, SUP]);
const msg = (sender, srole, receiver, rrole, text, project = P) => db.query('INSERT INTO client_messages(project_id,sender_id,receiver_id,sender_role,receiver_role,message_text) VALUES($1,$2,$3,$4,$5,$6)', [project, sender, receiver, srole, rrole, text]);
await msg(WORKER, 'worker', null, 'All', 'worker group');
await msg(PM, 'pm', null, 'All', 'pm group');
await msg(CLIENT, 'client', null, 'All', 'client group');
await msg(CLIENT, 'client', PM, 'pm', 'client to pm private');
await msg(PM, 'pm', CLIENT, 'client', 'pm to client private');
await msg(CLIENT, 'client', SM, 'site_manager', 'client to sm private');
await msg(CLIENT, 'client', null, 'site_manager', 'client to sm channel, no person');
await msg(OTHER_PM, 'pm', null, 'All', 'other project group', P2);
const sees = async u => {
  await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [u]); await db.exec('SET ROLE authenticated');
  const rows = (await db.query('SELECT message_text FROM client_messages ORDER BY id')).rows.map(r => r.message_text);
  await db.exec('RESET ROLE'); return rows;
};
const before = await sees(CLIENT);
assert(!before.includes('worker group'), 'bug reproduced: client could not see the worker group message');
console.log('BUG REPRODUCED: before the fix the client sees', before.length, 'messages, no worker/pm group messages');
await db.exec(await readFile(new URL('../migrations/20261215_group_chat_visibility.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/20261215_group_chat_visibility.sql', import.meta.url), 'utf8')); // re-runnable
const G = ['worker group', 'pm group', 'client group'];
const expect = {
  client: [CLIENT, [...G, 'client to pm private', 'pm to client private', 'client to sm private', 'client to sm channel, no person']],
  pm: [PM, [...G, 'client to pm private', 'pm to client private']],
  site_manager: [SM, [...G, 'client to sm private', 'client to sm channel, no person']],
  worker: [WORKER, G],
  supplier: [SUP, G],
  admin: [ADMIN, [...G, 'client to pm private', 'pm to client private', 'client to sm private', 'client to sm channel, no person', 'other project group']],
  'pm of another project': [OTHER_PM, ['other project group']],
  'worker of another project': [OTHER_WORKER, ['other project group']],
};
for (const [who, [u, want]] of Object.entries(expect)) {
  const got = await sees(u);
  assert.deepEqual([...got].sort(), [...want].sort(), who);
  console.log('PASS', who.padEnd(26), got.length, 'messages');
}
await db.query('UPDATE profiles SET is_active=false WHERE id=$1', [WORKER]);
assert.deepEqual(await sees(WORKER), ['worker group'], 'deactivated worker keeps only own messages');
console.log('PASS deactivated worker sees only what they sent');

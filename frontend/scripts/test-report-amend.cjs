// Site report corrections and the check before submitting (src/utils/reportAmend.ts).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/utils/reportAmend.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(compiled, sandbox);
const r = sandbox.exports;
let count = 0;
function test(name, run) { run(); count++; console.log('PASS', name); }
const today = '2026-12-08';
const report = { date: '2026-12-08', site_manager_id: 'sm1', work_completed: 'colum flootings', workers_present_count: 3, blockers: null };

test('Site manager corrects own report only on the report day; PM and admin any time', () => {
  assert.equal(r.canAmendReport('site_manager', 'sm1', report, today), true);
  assert.equal(r.canAmendReport('site_manager', 'sm1', { ...report, date: '2026-12-07' }, today), false);
  assert.equal(r.canAmendReport('site_manager', 'sm2', report, today), false);
  assert.equal(r.canAmendReport('pm', 'pm1', { ...report, date: '2026-12-01' }, today), true);
  assert.equal(r.canAmendReport('admin', 'a1', report, today), true);
  assert.equal(r.canAmendReport('client', 'c1', report, today), false);
  assert.equal(r.canAmendReport('worker', 'w1', report, today), false);
});

test('A correction needs a reason and a real change', () => {
  const form = r.amendFormFrom(report);
  assert.ok(r.amendFormErrors(report, form).some(e => e.includes('reason')));
  assert.ok(r.amendFormErrors(report, { ...form, reason: 'Spelling fix' }).some(e => e.includes('Nothing was changed')));
  assert.deepEqual(Array.from(r.amendFormErrors(report, { ...form, work_completed: 'Column footings', workers: '2', reason: 'Spelling fix' })), []);
  assert.ok(r.amendFormErrors(report, { ...form, workers: '2.5', reason: 'Wrong count' }).some(e => e.includes('whole number')));
});

test('History shows what changed, old to new', () => {
  const changes = r.amendmentChanges({ before_data: { work_completed: 'colum flootings', workers_present_count: 3, blockers: null }, after_data: { work_completed: 'Column footings', workers_present_count: 2, blockers: null } });
  assert.deepEqual(Array.from(changes, c => `${c.label}: ${c.from} → ${c.to}`), ['Work completed: colum flootings → Column footings', 'Workers present: 3 → 2']);
  assert.equal(r.amenderName({ amended_by_role: 'pm', amender: [{ full_name: 'Project Manager 1' }] }), 'Project Manager 1 (Project manager)');
});

test('Submitting without progress or materials asks for a second look', () => {
  assert.equal(r.reportSubmitWarnings({ progressChanges: 0, materials: 0, workers: '2', attendance: 2 }).length, 1);
  assert.equal(r.reportSubmitWarnings({ progressChanges: 1, materials: 1, workers: '2', attendance: 2 }).length, 0);
  assert.ok(r.reportSubmitWarnings({ progressChanges: 1, materials: 0, workers: '3', attendance: 2 })[0].includes('1 more than'));
  assert.equal(r.reportSubmitWarnings({ progressChanges: 1, materials: 0, workers: '3', attendance: null }).length, 0);
});

console.log(`${count} report correction tests passed`);

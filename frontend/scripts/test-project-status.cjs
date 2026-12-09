// Project statuses (src/utils/projectStatus.ts) match public.cf_project_status in the database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/utils/projectStatus.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(compiled, sandbox);
const s = sandbox.exports;
let count = 0;
function test(name, run) { run(); count++; console.log('PASS', name); }

test('Every spelling maps to the stored status', () => {
  const cases = { active: 'In Progress', 'In Progress': 'In Progress', in_progress: 'In Progress', planning: 'Planning', on_hold: 'On Hold',
    'On Hold': 'On Hold', completed: 'Completed', done: 'Completed', canceled: 'Cancelled', archived: 'Archived' };
  for (const [raw, expected] of Object.entries(cases)) assert.equal(s.canonicalProjectStatus(raw), expected, raw);
});

test('The edit screens select the current status, whatever its spelling', () => {
  assert.equal(s.sameProjectStatus('In Progress', 'active'), true);
  assert.equal(s.sameProjectStatus('on_hold', 'On Hold'), true);
  assert.equal(s.sameProjectStatus('Completed', 'In Progress'), false);
  assert.deepEqual(Array.from(s.PROJECT_STATUS_CHOICES, c => c.value), ['Planning', 'In Progress', 'On Hold', 'Completed']);
  assert.equal(s.projectStatusLabel('active'), 'Active');
  assert.equal(s.projectStatusLabel('archived'), 'Archived');
});

console.log(`${count} project status tests passed`);

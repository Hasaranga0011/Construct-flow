// BOQ upload check (src/utils/boqChecks.ts): line arithmetic, missing amounts, file grand total, reviewer tick.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/utils/boqChecks.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(compiled, sandbox);
const b = sandbox.exports;
let count = 0;
function test(name, run) { run(); count++; console.log('PASS', name); }
const line = (description, quantity, rate, amount) => ({ description, quantity, rate, amount });
const uploaded = (items, declared = null) => ({ items, checks: { declared_total: declared } });

test('A BOQ typed in by hand (no uploaded file) needs no tick', () => {
  assert.equal(b.currentBoqChecks({ items: [line('Site clearing', 1, 100, 100)] }), null);
  assert.equal(b.boqNeedsConfirmation({ items: [] }, false), false);
});

test('A correct uploaded BOQ passes but still needs the reviewer tick', () => {
  const boq = uploaded([line('Site clearing', 100, 150, 15000), line('Excavation', 20, 2500, 50000)], 65000);
  const checks = b.currentBoqChecks(boq);
  assert.equal(checks.passed, true);
  assert.equal(checks.computed_total, 65000);
  assert.equal(b.boqNeedsConfirmation(boq, false), true);
  assert.equal(b.boqNeedsConfirmation(boq, true), false);
});

test('A wrong line amount is listed with the expected amount', () => {
  const checks = b.currentBoqChecks(uploaded([line('Excavation', 20, 2500, 60000)]));
  assert.equal(checks.passed, false);
  assert.equal(checks.arithmetic_issue_count, 1);
  assert.equal(checks.arithmetic_issues[0].expected_amount, 50000);
});

test('Fixing the line in the editor clears the warning', () => {
  const boq = uploaded([line('Excavation', 20, 2500, 60000)]);
  boq.items[0].amount = 50000;
  assert.equal(b.currentBoqChecks(boq).passed, true);
});

test('Lines that do not add up to the file grand total are reported', () => {
  const checks = b.currentBoqChecks(uploaded([line('Site clearing', 100, 150, 15000)], 20000));
  assert.equal(checks.total_matches, false);
  assert.equal(checks.total_difference, -5000);
});

test('A line without an amount is reported', () => {
  const checks = b.currentBoqChecks(uploaded([line('Waterproofing', 40, 0, 0)]));
  assert.deepEqual(Array.from(checks.zero_amount_items), ['Waterproofing']);
  assert.equal(checks.passed, false);
});

test('Project budget = measured works + contingency, and contingency follows edited lines', () => {
  const boq = { ...uploaded([line('Site clearing', 100, 1000, 100000)]), contingency: { percent: 10, amount: 10000, source: 'file' } };
  assert.equal(b.boqWorksTotal(boq), 100000);
  assert.equal(b.boqProjectBudget(boq), 110000);
  const edited = { ...boq, items: [line('Site clearing', 200, 1000, 200000)] };
  assert.equal(b.boqContingency(edited).amount, 20000);
  assert.equal(b.boqProjectBudget(edited), 220000);
});

test('Changing the contingency percentage sets the project budget; it is capped at 50%', () => {
  const boq = uploaded([line('Site clearing', 100, 1000, 100000)]);
  assert.equal(b.boqProjectBudget(boq), 100000);
  assert.equal(b.boqProjectBudget(b.withContingencyPercent(boq, 5)), 105000);
  assert.equal(b.withContingencyPercent(boq, 80).contingency.percent, 50);
});

test("A project budget line in the file that does not match is reported", () => {
  const boq = { ...uploaded([line('Site clearing', 100, 1000, 100000)]), contingency: { percent: 10 } };
  boq.checks = { ...boq.checks, declared_budget: 125000 };
  const checks = b.currentBoqChecks(boq);
  assert.equal(checks.budget_matches, false);
  assert.equal(checks.budget_difference, -15000);
  assert.equal(checks.passed, false);
});

console.log(`${count} BOQ check tests passed`);

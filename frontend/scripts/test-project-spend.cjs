// Project spend breakdown (src/utils/projectSpend.ts) matches the database rule for spent_cost.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/utils/projectSpend.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(compiled, sandbox);
const s = sandbox.exports;
let count = 0;
function test(name, run) { run(); count++; console.log('PASS', name); }

test('Recorded spend = materials received + paid wages + other expenses', () => {
  const result = s.projectSpendBreakdown(
    [{ status: 'Received', total_price: 500000 }, { status: 'Pending Delivery', total_price: 1100000 },
     { status: 'Delivered', total_price: 200000, quantity_ordered: 100, quantity_received: 50 }, { status: 'Rejected', total_price: 90000 }],
    [{ status: 'Paid', total_amount: 40000 }, { status: 'Pending', total_amount: 30000 },
     { status: 'Paid', total_pay: 25000 }, { status: 'Paid', total_amount: 80000, counts_in_project_cost: false }],
    [{ amount: 18000 }, { amount: 12500 }, { amount: 0, quantity_used: 10, material_id: 'm1' }],
  );
  assert.equal(result.materials, 600000);
  assert.equal(result.wages, 65000);
  assert.equal(result.other, 30500);
  assert.equal(result.total, 695500);
});

test('Material usage from a site report is not a money expense', () => {
  assert.equal(s.isMaterialUsageOnly({ amount: 0, quantity_used: 10, material_id: 'm1' }), true);
  assert.equal(s.isMaterialUsageOnly({ amount: 18000 }), false);
  assert.equal(s.isMaterialUsageOnly({ amount: 0 }), false);
});

console.log(`${count} project spend tests passed`);

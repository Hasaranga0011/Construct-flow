// Dashboard rules: live projects, planned progress and site schedule state (src/services/dashboardData.ts).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/services/dashboardData.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {}, require: (name) => name === '@/lib/supabase' ? { supabase: {} } : require(name) };
vm.runInNewContext(compiled, sandbox);
const d = sandbox.exports;
let count = 0;
function test(name, run) { run(); count++; console.log('PASS', name); }
const m = (due, budget = 0, status = 'Pending') => ({ project_id: 'p', title: 't', status, due_date: due, completion_percentage: 0, allocated_budget: budget });

test('Only live, non-test projects count', () => {
  assert.equal(d.isLiveProject({ status: 'In Progress' }), true);
  assert.equal(d.isLiveProject({ status: 'Archived' }), false);
  assert.equal(d.isLiveProject({ status: 'active', is_test: true }), false);
});
test('Planned progress follows budget-weighted milestone windows', () => {
  const planned = d.plannedProgress([m('2026-11-26', 300), m('2026-12-16', 100)], '2026-11-16', '2027-01-30', '2026-12-06');
  assert(Math.abs(planned - 87.5) < 0.01);
});
test('Planned progress falls back to a straight line, or none', () => {
  const planned = d.plannedProgress([{ ...m('2026-12-16'), due_date: null }], '2026-12-01', '2026-12-11', '2026-12-06');
  assert(Math.abs(planned - 50) < 0.01);
  assert.equal(d.plannedProgress([], null, null, '2026-12-06'), null);
});
test('Schedule state reads like a site status sheet', () => {
  assert.equal(d.scheduleState(90, 100, '2026-12-01', '2026-12-06', '2026-06-01'), 'Delayed');
  assert.equal(d.scheduleState(20, 40, '2027-06-01', '2026-12-06', '2026-06-01'), 'Behind');
  assert.equal(d.scheduleState(35, 40, '2027-06-01', '2026-12-06', '2026-06-01'), 'On track');
  assert.equal(d.scheduleState(0, 0, '2027-06-01', '2026-12-06', '2027-01-01'), 'Not started');
  assert.equal(d.scheduleState(10, null, null, '2026-12-06', null), 'No plan');
});
test('Client payments due: overdue by date or status, later items kept apart', () => {
  const rows = [
    { project_id: 'a', amount: 100, status: 'Pending', due_date: '2026-12-01' },
    { project_id: 'a', amount: 50, status: 'Pending', due_date: '2026-12-06' },
    { project_id: 'a', amount: 70, status: 'Overdue', due_date: '2026-12-20' },
    { project_id: 'a', amount: 30, status: 'Pending', due_date: '2027-01-10' },
    { project_id: 'a', amount: 999, status: 'Paid', due_date: '2026-11-01' },
    { project_id: 'a', amount: 999, status: 'Waived', due_date: '2026-11-01' },
    { project_id: 'archived', amount: 999, status: 'Pending', due_date: '2026-11-01' },
  ];
  const r = d.receivableSummary(rows, new Set(['a']), '2026-12-06');
  assert.deepEqual({ ...r }, { dueNow: 220, dueNowCount: 3, overdue: 170, overdueCount: 2, later: 30, laterCount: 1 });
});

test('Supplier scorecard: received value pro rata, open orders, on-time deliveries', () => {
  const o = (status, extra = {}) => ({ supplier_id: 's', status, total_price: 1000, quantity_ordered: 10, quantity_received: 0, expected_date: '2026-12-05', ...extra });
  const r = d.supplierScore([
    o('Received', { quantity_received: 10, received_at: '2026-12-04T10:00:00Z' }),
    o('Delivered', { quantity_received: 4, delivered_at: '2026-12-06T08:00:00Z' }),
    o('Confirmed'),
    o('Pending Delivery'),
    o('Rejected'),
    o('Received', { quantity_received: 10, received_at: '2026-11-01T10:00:00Z', expected_date: '2026-10-25' }),
  ], '2026-12-06');
  assert.deepEqual({ ...r }, { totalOrders: 5, openOrders: 3, openValue: 2600, awaitingCheck: 1, receivedValue: 2400, deliveredLast7: 2, onTime: 1, rated: 3 });
});

console.log(`${count} dashboard rule tests passed.`);

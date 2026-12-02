/* Browser tests for the December fixes. All network traffic is intercepted; nothing is written anywhere.
 * Run against a web build made with the fixture environment (see scripts/run-ui-tests.cjs). */
const assert = require('node:assert/strict');
const { playwright, launchOptions } = require('./browser-options.cjs');
const { chromium } = playwright();
const preview = process.env.UI_AUDIT_URL || 'http://127.0.0.1:8096';
const uid = '00000000-0000-0000-0000-000000000001';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range', 'content-range': '0-0/1' };

// Answers one Supabase table (or API path) with our rows; registered after the shared fixture so it wins.
async function table(page, name, rows) {
  await page.route(`https://fixture.supabase.co/rest/v1/${name}*`, route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const single = request.headers().accept?.includes('object+json');
    return route.fulfill({ headers: cors, json: single ? rows[0] || null : rows });
  });
}

// The app shows Alert/notify messages in its own in-app dialog (AppMessageProvider).
async function expectMessage(page, pattern) {
  await page.getByText(pattern).first().waitFor({ timeout: 15000 });
  const ok = page.getByText('OK', { exact: true });
  if (await ok.count()) await ok.last().click();
}

(async () => {
  const browser = await chromium.launch(launchOptions());
  const seen = [];
  const pageFor = require('./workflow-browser-fixture.cjs')({ browser, seen, preview });
  let passed = 0;
  const pass = text => { passed += 1; console.log(`PASS ${text}`); };
  try {
    // 1-3. Expense form: two categories, "Other" needs a reason, amount must be positive, payload is money only.
    {
      const { page, context } = await pageFor('admin');
      page.setDefaultTimeout(60000);
      await page.goto(`${preview}/admin/projects/${uid}/expenses/create`);
      await page.getByText('Expense Category', { exact: true }).waitFor();
      const categories = page.getByText('Expense Category', { exact: true }).locator('xpath=..');
      assert.equal(await categories.getByText('Material', { exact: true }).count(), 0);
      assert.equal(await categories.getByText('Labour', { exact: true }).count(), 0);
      assert.equal(await categories.getByText('Equipment', { exact: true }).count(), 1);
      assert.equal(await categories.getByText('Other', { exact: true }).count(), 1);
      assert(await page.getByText(/added to the project cost automatically/).count());
      pass('expense form offers only Equipment and Other and explains automatic PO and payroll costs');

      await page.getByText('Other', { exact: true }).click();
      await page.getByText('Reason *', { exact: true }).waitFor();
      await page.getByPlaceholder('e.g., Concrete mixer hire, Transport').fill('Tea for site meeting');
      await page.getByPlaceholder('0.00').fill('1200');
      await page.getByText('Save Expense', { exact: true }).click();
      await expectMessage(page, /Enter the reason/);
      assert(!seen.some(row => row.path.endsWith('/expenses')));
      pass('"Other" without a reason shows an error message and sends nothing');

      await page.getByPlaceholder('0.00').fill('0');
      await page.getByPlaceholder('Add any extra details about this expense...').fill('Monthly progress meeting');
      await page.getByText('Save Expense', { exact: true }).click();
      await expectMessage(page, /greater than zero/);
      assert(!seen.some(row => row.path.endsWith('/expenses')));

      await page.getByPlaceholder('0.00').fill('');
      await page.getByPlaceholder('0.00').pressSequentially('125000');
      assert.equal(await page.getByPlaceholder('0.00').inputValue(), '125,000');
      await page.getByText('Save Expense', { exact: true }).click();
      for (let i = 0; i < 50 && !seen.some(row => row.path.endsWith('/expenses')); i++) await page.waitForTimeout(100);
      const sent = seen.find(row => row.path.endsWith('/expenses'));
      assert(sent, 'expense was not sent');
      assert.equal(sent.data.category, 'Other');
      assert.equal(sent.data.description, 'Monthly progress meeting');
      assert.equal(sent.data.amount, 125000);
      assert(!('material_id' in sent.data) && !('quantity_used' in sent.data));
      pass('zero amount is refused; typing 125000 shows 125,000 and sends 125000 with its reason');
      await context.close();
    }

    // 4. Close a delivered order short.
    {
      const { page, context } = await pageFor('admin');
      page.setDefaultTimeout(60000);
      const order = { id: uid, project_id: uid, supplier_id: uid, material_id: uid, po_number: 'PO-2026-000777', status: 'Delivered', quantity_ordered: 200, quantity_received: 190, unit: 'bags', unit_price: 2500, total_price: 500000, expected_date: '2026-12-01', created_at: '2026-11-20T08:00:00Z', project: { name: 'Matara House' } };
      await table(page, 'purchase_orders', [order]);
      let closeRequest = null;
      await page.route(`https://api.fixture.invalid/api/purchase-orders/${uid}/close-short`, route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        closeRequest = route.request().postDataJSON();
        return route.fulfill({ headers: cors, json: { ...order, status: 'Received', quantity_ordered: 190 } });
      });
      await page.goto(`${preview}/admin/materials/orders/${uid}`);
      await page.getByText('Close order short', { exact: true }).waitFor();
      assert(await page.getByText(/190 of 200/).count());
      await page.getByPlaceholder('e.g. 10 bags damaged, supplier will not replace').fill('x');
      await page.getByText('Close with 190 received', { exact: true }).click();
      await page.getByText(/Enter the reason/).waitFor();
      assert.equal(closeRequest, null);
      await page.getByPlaceholder('e.g. 10 bags damaged, supplier will not replace').fill('10 bags damaged in transport');
      await page.getByText('Close with 190 received', { exact: true }).click();
      for (let i = 0; i < 50 && !closeRequest; i++) await page.waitForTimeout(100);
      assert.deepEqual(closeRequest, { reason: '10 bags damaged in transport' });
      pass('delivered order with 190 of 200 received can be closed short only with a reason');
      await context.close();
    }

    // 5. Client documents can be opened; unsafe links are not offered.
    {
      const { page, context } = await pageFor('client');
      page.setDefaultTimeout(60000);
      await table(page, 'shared_documents', [
        { id: 'd1', name: 'Approved architectural plan', category: 'Drawings', status: 'Active', created_at: '2026-11-30T08:00:00Z', project_id: uid, url: 'https://drive.example.invalid/plan.pdf' },
        { id: 'd2', name: 'Unsafe link', category: 'General', status: 'Active', created_at: '2026-11-30T08:00:00Z', project_id: uid, url: 'javascript:alert(1)' },
      ]);
      await page.goto(`${preview}/client/documents`);
      await page.getByText('Approved architectural plan', { exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Open Approved architectural plan' }).count(), 1);
      assert.equal(await page.getByRole('link', { name: 'Open Unsafe link' }).count(), 0);
      assert(await page.getByText('Link not available', { exact: true }).count());
      pass('client can open an https document; a javascript: link is never offered');
      await context.close();
    }

    // 6. Site report: stock materials show their stock, over-use is stopped, usage is linked to stock.
    {
      const { page, context } = await pageFor('site-manager');
      page.setDefaultTimeout(60000);
      await table(page, 'materials', [{ id: 'cement-1', name: 'Cement (OPC) 50 kg', unit: 'bags', current_stock: 160 }]);
      await table(page, 'site_reports', []);
      await page.goto(`${preview}/site-manager/reports/create`);
      await page.getByText('Materials Used Today', { exact: true }).waitFor();
      await page.getByText('Add Material', { exact: true }).click();
      const chip = page.getByText('Cement (OPC) 50 kg (160 bags)', { exact: true });
      await chip.waitFor();
      await chip.click();
      const qty = page.getByPlaceholder('e.g. 12', { exact: true });
      await qty.fill('200');
      await page.getByText('Add to Report', { exact: true }).click();
      await expectMessage(page, /Only 160 bags of Cement/);
      await qty.fill('120');
      await page.getByText('Add to Report', { exact: true }).click();
      await page.getByText(/Cement \(OPC\) 50 kg: 120 bags · from stock/).waitFor();
      pass('site report shows stock on the chip, refuses more than stock and links usage to stock');
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${passed} UI checks passed`);
})().catch(error => { console.error(error); process.exit(1); });

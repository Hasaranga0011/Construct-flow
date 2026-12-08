// Project spend breakdown for the expenses page, the same rule as refresh_project_spend in the database:
// recorded spend = goods received on purchase orders + paid wages that count to the project + logged expenses.

export type SpendOrder = { status?: string | null; total_price?: number | string | null; quantity_ordered?: number | string | null; quantity_received?: number | string | null };
export type SpendSlip = { status?: string | null; total_amount?: number | string | null; total_pay?: number | string | null; counts_in_project_cost?: boolean | null };
export type SpendExpense = { amount?: number | string | null; quantity_used?: number | string | null; material_id?: string | null };

/** Value of goods actually received; part-delivered orders count pro rata. */
export function orderReceivedValue(o: SpendOrder): number {
  const total = Number(o.total_price) || 0;
  if (o.status === 'Received') return total;
  if (o.status !== 'Delivered') return 0;
  const ordered = Number(o.quantity_ordered) || 0;
  return ordered > 0 ? total * Math.min(1, (Number(o.quantity_received) || 0) / ordered) : 0;
}

/** A stock-usage line from a site report: no money, so it does not belong in the expense log. */
export function isMaterialUsageOnly(e: SpendExpense): boolean {
  return !(Number(e.amount) > 0) && (Number(e.quantity_used) > 0 || !!e.material_id);
}

const round = (value: number) => Math.round(value * 100) / 100;

export function projectSpendBreakdown(orders: SpendOrder[], slips: SpendSlip[], expenses: SpendExpense[]) {
  const materials = round(orders.reduce((sum, o) => sum + orderReceivedValue(o), 0));
  const wages = round(slips
    .filter(s => s.status === 'Paid' && s.counts_in_project_cost !== false)
    .reduce((sum, s) => sum + (Number(s.total_amount ?? s.total_pay) || 0), 0));
  const other = round(expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0));
  return { materials, wages, other, total: round(materials + wages + other) };
}

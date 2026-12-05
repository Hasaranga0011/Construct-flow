import { supabase } from '@/lib/supabase';

// Shared rules for dashboard figures, so every card and chart counts the same projects and money.

/** A completed, cancelled or archived project is no longer live; test projects are never counted. */
export const CLOSED_PROJECT_STATUSES = ['completed', 'done', 'cancelled', 'canceled', 'archived'];

export type LiveProject = {
  id: string; name: string; status?: string | null; location?: string | null; is_test?: boolean | null;
  total_budget?: number | null; spent_cost?: number | null; completion_percentage?: number | null;
  start_date?: string | null; end_date?: string | null; pm_id?: string | null;
};

export function isLiveProject(p: { status?: string | null; is_test?: boolean | null }): boolean {
  return !p.is_test && !CLOSED_PROJECT_STATUSES.includes(String(p.status || '').trim().toLowerCase());
}

// is_test is not in the generated types, so these reads use an untyped client.
const db: any = supabase;

/** Live (not closed, not test) projects, optionally only one project manager's. */
export async function loadLiveProjects(pmId?: string): Promise<LiveProject[]> {
  let query = db.from('projects')
    .select('id, name, status, location, is_test, total_budget, spent_cost, completion_percentage, start_date, end_date, pm_id');
  if (pmId) query = query.eq('pm_id', pmId);
  const { data, error } = await query;
  if (error) throw error;
  return ((data || []) as LiveProject[]).filter(p => p.id && isLiveProject(p));
}

export type SpendEvent = { project_id: string; amount: number; date: string };

/**
 * Money spent per project and date, using the same rule as the project's spent cost
 * (database function refresh_project_spend): received purchase orders (part-received orders
 * in proportion), paid wages that count towards project cost, and project expenses.
 */
export async function loadSpendEvents(projectIds: string[]): Promise<SpendEvent[]> {
  if (!projectIds.length) return [];
  const [expenses, orders, wages] = await Promise.all([
    db.from('project_expenses').select('project_id, amount, expense_date, created_at').in('project_id', projectIds),
    db.from('purchase_orders').select('project_id, status, total_price, quantity_ordered, quantity_received, received_at, created_at')
      .in('project_id', projectIds).in('status', ['Delivered', 'Received']),
    db.from('salary_slips').select('project_id, status, total_amount, total_pay, period_end, created_at, counts_in_project_cost')
      .in('project_id', projectIds).eq('status', 'Paid'),
  ]);
  for (const res of [expenses, orders, wages]) if (res.error) throw res.error;
  const events: SpendEvent[] = [];
  for (const e of expenses.data || []) {
    const amount = Number(e.amount) || 0;
    if (amount) events.push({ project_id: e.project_id, amount, date: String(e.expense_date || e.created_at || '').slice(0, 10) });
  }
  for (const o of orders.data || []) {
    const total = Number(o.total_price) || 0;
    const ordered = Number(o.quantity_ordered) || 0;
    const amount = o.status === 'Received' ? total
      : ordered > 0 ? total * Math.min(1, (Number(o.quantity_received) || 0) / ordered) : 0;
    if (amount) events.push({ project_id: o.project_id, amount, date: String(o.received_at || o.created_at || '').slice(0, 10) });
  }
  for (const w of wages.data || []) {
    if (w.counts_in_project_cost === false) continue; // project manager salary is company overhead
    const amount = Number(w.total_amount ?? w.total_pay) || 0;
    if (amount) events.push({ project_id: w.project_id, amount, date: String(w.period_end || w.created_at || '').slice(0, 10) });
  }
  return events.filter(e => e.date);
}

import { supabase } from '@/lib/supabase';

// Shared rules for dashboard figures, so every card and chart counts the same projects and money.

/** A completed, cancelled or archived project is no longer live; test projects are never counted. */
export const CLOSED_PROJECT_STATUSES = ['completed', 'done', 'cancelled', 'canceled', 'archived'];

export type LiveProject = {
  id: string; name: string; status?: string | null; location?: string | null; is_test?: boolean | null;
  total_budget?: number | null; spent_cost?: number | null; completion_percentage?: number | null;
  start_date?: string | null; end_date?: string | null; pm_id?: string | null; client_id?: string | null;
};

export function isLiveProject(p: { status?: string | null; is_test?: boolean | null }): boolean {
  return !p.is_test && !CLOSED_PROJECT_STATUSES.includes(String(p.status || '').trim().toLowerCase());
}

// is_test is not in the generated types, so these reads use an untyped client.
const db: any = supabase;

/** Live (not closed, not test) projects, optionally only one project manager's. */
export async function loadLiveProjects(pmId?: string): Promise<LiveProject[]> {
  let query = db.from('projects')
    .select('id, name, status, location, is_test, total_budget, spent_cost, completion_percentage, start_date, end_date, pm_id, client_id');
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

// ---------------------------------------------------------------------------------------------
// Site status board: one card per live project, like a construction site's daily status sheet.

export type ScheduleState = 'On track' | 'Behind' | 'Delayed' | 'Not started' | 'No plan';
export type ProjectHealth = {
  id: string; name: string; location: string | null; status: string | null;
  progress: number; planned: number | null; state: ScheduleState;
  budget: number; spent: number; budgetUsed: number | null;
  nextMilestone: { title: string; due_date: string; progress: number; daysLeft: number } | null;
  overdueMilestones: number; workersToday: number; reportToday: boolean;
  endDate: string | null; daysToFinish: number | null;
};
export type SiteToday = { date: string; workersOnSite: number; reportsToday: number; projects: number; deliveriesThisWeek: number; milestonesNext14: number };

type MilestoneRow = { project_id: string; title: string | null; status: string | null; due_date: string | null; completion_percentage: number | null; allocated_budget: number | null };

const dayMs = 86_400_000;
const toDay = (value: string) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
const daysBetween = (from: string, to: string) => Math.round((toDay(to) - toDay(from)) / dayMs);

/**
 * Planned progress by today, the same way the delay-risk index plans it: each milestone runs from the
 * previous milestone's due date (or the project start) to its own due date, weighted by its stage budget.
 */
export function plannedProgress(milestones: MilestoneRow[], start: string | null, end: string | null, today: string): number | null {
  const dated = milestones.filter(m => m.due_date && !['cancelled', 'canceled', 'archived'].includes(String(m.status || '').toLowerCase()))
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
  if (dated.length && dated.length === milestones.length) {
    let weights = dated.map(m => Math.max(0, Number(m.allocated_budget) || 0));
    if (!weights.some(Boolean)) weights = dated.map(() => 1);
    const total = weights.reduce((a, b) => a + b, 0);
    let previous = start, earned = 0;
    dated.forEach((m, i) => {
      const due = String(m.due_date).slice(0, 10);
      const windowStart = previous && previous < due ? previous : null;
      const fraction = today >= due ? 1 : !windowStart || today <= windowStart ? 0 : daysBetween(windowStart, today) / daysBetween(windowStart, due);
      earned += weights[i] * fraction;
      previous = due;
    });
    return earned / total * 100;
  }
  if (start && end && end > start) return Math.max(0, Math.min(100, daysBetween(start, today) / daysBetween(start, end) * 100));
  return null;
}

export function scheduleState(progress: number, planned: number | null, end: string | null, today: string, start: string | null): ScheduleState {
  if (end && today > end && progress < 100) return 'Delayed';
  if (start && today < start && progress <= 0) return 'Not started';
  if (planned === null) return 'No plan';
  return planned - progress > 10 ? 'Behind' : 'On track';
}

export async function loadSiteStatus(today: string, pmId?: string): Promise<{ projects: ProjectHealth[]; summary: SiteToday }> {
  const live = await loadLiveProjects(pmId);
  const ids = live.map(p => p.id);
  const empty = { projects: [], summary: { date: today, workersOnSite: 0, reportsToday: 0, projects: 0, deliveriesThisWeek: 0, milestonesNext14: 0 } };
  if (!ids.length) return empty;
  const weekEnd = new Date(toDay(today) + 7 * dayMs).toISOString().slice(0, 10);
  const [milestones, reports, sites, orders] = await Promise.all([
    db.from('milestones').select('project_id, title, status, due_date, completion_percentage, allocated_budget').in('project_id', ids),
    db.from('site_reports').select('project_id').in('project_id', ids).eq('date', today),
    db.from('sites').select('id, project_id').in('project_id', ids),
    db.from('purchase_orders').select('project_id, status, expected_date').in('project_id', ids)
      .in('status', ['Pending Delivery', 'Confirmed']).gte('expected_date', today).lte('expected_date', weekEnd),
  ]);
  if (milestones.error) throw milestones.error;
  // Site activity is shown when it can be read; a missing permission only hides those counts.
  const siteProject = new Map<string, string>((sites.error ? [] : sites.data || []).map((s: any) => [s.id, s.project_id]));
  const attendance = siteProject.size
    ? await db.from('attendance').select('site_id, check_in_time, check_out_time').eq('date', today).in('site_id', [...siteProject.keys()])
    : { data: [], error: null };

  const workers = new Map<string, number>();
  let onSiteNow = 0;
  for (const a of attendance.error ? [] : attendance.data || []) {
    if (!a.check_in_time) continue;
    const project = siteProject.get(a.site_id);
    if (project) workers.set(project, (workers.get(project) || 0) + 1);
    if (!a.check_out_time) onSiteNow += 1;
  }
  const reported = new Set((reports.error ? [] : reports.data || []).map((r: any) => r.project_id));
  const byProject = new Map<string, MilestoneRow[]>();
  for (const m of (milestones.data || []) as MilestoneRow[]) byProject.set(m.project_id, [...(byProject.get(m.project_id) || []), m]);
  const fortnight = new Date(toDay(today) + 14 * dayMs).toISOString().slice(0, 10);
  let milestonesNext14 = 0;

  const projects = live.map((p): ProjectHealth => {
    const rows = byProject.get(p.id) || [];
    const open = rows.filter(m => m.status !== 'Completed' && Number(m.completion_percentage || 0) < 100 && m.due_date)
      .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    milestonesNext14 += open.filter(m => String(m.due_date) >= today && String(m.due_date) <= fortnight).length;
    const next = open[0];
    const progress = Math.max(0, Math.min(100, Number(p.completion_percentage) || 0));
    const start = p.start_date ? String(p.start_date).slice(0, 10) : null;
    const end = p.end_date ? String(p.end_date).slice(0, 10) : null;
    const planned = plannedProgress(rows, start, end, today);
    const budget = Number(p.total_budget) || 0, spent = Number(p.spent_cost) || 0;
    return {
      id: p.id, name: p.name, location: p.location ?? null, status: p.status ?? null,
      progress, planned, state: scheduleState(progress, planned, end, today, start),
      budget, spent, budgetUsed: budget > 0 ? spent / budget * 100 : null,
      nextMilestone: next ? { title: next.title || 'Milestone', due_date: String(next.due_date).slice(0, 10), progress: Number(next.completion_percentage) || 0, daysLeft: daysBetween(today, String(next.due_date).slice(0, 10)) } : null,
      overdueMilestones: open.filter(m => String(m.due_date) < today).length,
      workersToday: workers.get(p.id) || 0, reportToday: reported.has(p.id),
      endDate: end, daysToFinish: end ? daysBetween(today, end) : null,
    };
  });
  return {
    projects,
    summary: { date: today, workersOnSite: onSiteNow, reportsToday: reported.size, projects: projects.length, deliveriesThisWeek: orders.error ? 0 : (orders.data || []).length, milestonesNext14 },
  };
}

/**
 * Projects to offer in a picker (stock, payroll, attendance, orders): never test or archived projects.
 * Completed projects are offered only where late records are normal (e.g. final payroll).
 */
export async function loadProjectOptions(options: { pmId?: string; includeCompleted?: boolean } = {}): Promise<{ id: string; name: string }[]> {
  let query = db.from('projects').select('id, name, status, is_test').order('name');
  if (options.pmId) query = query.eq('pm_id', options.pmId);
  const { data, error } = await query;
  if (error) throw error;
  return ((data || []) as LiveProject[])
    .filter(p => p.id && (isLiveProject(p) || (options.includeCompleted && !p.is_test && ['completed', 'done'].includes(String(p.status || '').trim().toLowerCase()))))
    .map(p => ({ id: p.id, name: p.name }));
}

/** Same as loadProjectOptions, shaped like a Supabase result for code that awaits several queries. */
export async function projectOptionsResult(options: { pmId?: string; includeCompleted?: boolean } = {}) {
  try { return { data: await loadProjectOptions(options), error: null }; }
  catch (error) { return { data: null, error: error as Error }; }
}

/**
 * Project ids a materials / orders panel may show: the ids the page passed in, otherwise the live
 * projects (the project manager's own when isPM). Archived, completed and test projects never appear.
 */
export async function scopedProjectIds(allowed: string[] | undefined, pmId?: string): Promise<string[]> {
  if (allowed) return allowed;
  return (await loadLiveProjects(pmId)).map(p => p.id);
}

// ---------------------------------------------------------------------------------------------
// Client accounts: what each client owes on the agreed payment schedule (accounts receivable).

export type ClientPaymentRow = { project_id: string; amount: number | null; status: string | null; due_date: string | null };
export type ReceivableSummary = { dueNow: number; dueNowCount: number; overdue: number; overdueCount: number; later: number; laterCount: number };

/**
 * Open (unpaid, not waived) schedule items of the given projects, split into what is due by today
 * and what falls due later. An item past its due date is overdue even if its status still says Pending.
 */
export function receivableSummary(rows: ClientPaymentRow[], projectIds: Set<string>, today: string): ReceivableSummary {
  const out: ReceivableSummary = { dueNow: 0, dueNowCount: 0, overdue: 0, overdueCount: 0, later: 0, laterCount: 0 };
  for (const r of rows) {
    const status = String(r.status || '').toLowerCase();
    if (!projectIds.has(r.project_id) || (status !== 'pending' && status !== 'overdue')) continue;
    const amount = Number(r.amount) || 0;
    const due = String(r.due_date || '').slice(0, 10);
    if (status === 'overdue' || (due && due < today)) { out.overdue += amount; out.overdueCount += 1; }
    if (status === 'overdue' || (due && due <= today)) { out.dueNow += amount; out.dueNowCount += 1; }
    else { out.later += amount; out.laterCount += 1; }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Supplier scorecard, from purchase orders. Order flow: Pending Delivery → (Suggested) → Confirmed
// → Delivered (supplier says it is on site) → Received (site manager checked it in).

export type SupplierOrderRow = {
  supplier_id: string | null; status: string | null; total_price: number | null;
  quantity_ordered?: number | null; quantity_received?: number | null;
  expected_date?: string | null; delivered_at?: string | null; received_at?: string | null;
};
export type SupplierScore = {
  totalOrders: number; openOrders: number; openValue: number; awaitingCheck: number;
  receivedValue: number; deliveredLast7: number; onTime: number; rated: number;
};
export const OPEN_ORDER_STATUSES = ['Pending Delivery', 'Suggested', 'Confirmed', 'Delivered'];

/** Value of goods actually received, the same rule as project spent cost (part-received orders pro rata). */
export function receivedValue(o: SupplierOrderRow): number {
  const total = Number(o.total_price) || 0;
  if (o.status === 'Received') return total;
  if (o.status !== 'Delivered') return 0;
  const ordered = Number(o.quantity_ordered) || 0;
  return ordered > 0 ? total * Math.min(1, (Number(o.quantity_received) || 0) / ordered) : 0;
}

export function supplierScore(orders: SupplierOrderRow[], today: string): SupplierScore {
  const weekAgo = new Date(toDay(today) - 7 * dayMs).toISOString().slice(0, 10);
  const s: SupplierScore = { totalOrders: 0, openOrders: 0, openValue: 0, awaitingCheck: 0, receivedValue: 0, deliveredLast7: 0, onTime: 0, rated: 0 };
  for (const o of orders) {
    if (['Rejected', 'Cancelled'].includes(String(o.status))) continue;
    s.totalOrders += 1;
    s.receivedValue += receivedValue(o);
    if (OPEN_ORDER_STATUSES.includes(String(o.status))) { s.openOrders += 1; s.openValue += (Number(o.total_price) || 0) - receivedValue(o); }
    if (o.status === 'Delivered') s.awaitingCheck += 1;
    const arrived = String(o.delivered_at || o.received_at || '').slice(0, 10);
    if (arrived && arrived > weekAgo && arrived <= today) s.deliveredLast7 += 1;
    // On time: goods arrived on or before the expected date.
    if (arrived && o.expected_date) { s.rated += 1; if (arrived <= String(o.expected_date).slice(0, 10)) s.onTime += 1; }
  }
  return s;
}

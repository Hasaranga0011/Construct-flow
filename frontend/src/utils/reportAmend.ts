// Rules for correcting a submitted daily site report (amend_site_report in the database is the source of truth).

export type AmendableReport = { date: string; site_manager_id?: string | null; work_completed?: string | null; workers_present_count?: number | null; blockers?: string | null };
export type AmendForm = { work_completed: string; workers: string; blockers: string; reason: string };
export type Amendment = {
  id: string; reason: string; amended_by_role: string; amended_at: string;
  before_data?: Record<string, unknown> | null; after_data?: Record<string, unknown> | null;
  amender?: { full_name?: string | null } | { full_name?: string | null }[] | null;
};

/** The site manager corrects their own report on the report day; the project PM and admins at any time. */
export function canAmendReport(role: string | null | undefined, userId: string | null | undefined, report: AmendableReport, today: string): boolean {
  if (role === 'admin' || role === 'super_admin' || role === 'pm') return true;
  if (role === 'site_manager') return !!userId && report.site_manager_id === userId && String(report.date).slice(0, 10) === today;
  return false;
}

export function amendFormFrom(report: AmendableReport): AmendForm {
  return {
    work_completed: report.work_completed || '',
    workers: report.workers_present_count == null ? '' : String(report.workers_present_count),
    blockers: report.blockers || '',
    reason: '',
  };
}

/** Problems with the form, or an empty list when it can be sent. */
export function amendFormErrors(report: AmendableReport, form: AmendForm): string[] {
  const errors: string[] = [];
  if (form.work_completed.trim().length < 3) errors.push('Describe the work completed (at least 3 characters).');
  if (form.workers.trim() && !/^\d{1,4}$/.test(form.workers.trim())) errors.push('Workers present must be a whole number.');
  else if (form.workers.trim() && Number(form.workers) > 1000) errors.push('Workers present must be 1000 or fewer.');
  if (form.reason.trim().length < 5) errors.push('Give a reason for the correction (at least 5 characters).');
  const sameWork = form.work_completed.trim() === (report.work_completed || '').trim();
  const sameWorkers = (form.workers.trim() === '' ? null : Number(form.workers)) === (report.workers_present_count ?? null);
  const sameBlockers = form.blockers.trim() === (report.blockers || '').trim();
  if (sameWork && sameWorkers && sameBlockers) errors.push('Nothing was changed.');
  return errors;
}

const LABELS: Record<string, string> = { work_completed: 'Work completed', workers_present_count: 'Workers present', blockers: 'Blockers' };
const shown = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : String(value));

/** The fields an amendment changed, as "label: old → new". */
export function amendmentChanges(a: Pick<Amendment, 'before_data' | 'after_data'>): { label: string; from: string; to: string }[] {
  const before = a.before_data || {}; const after = a.after_data || {};
  return Object.keys(LABELS)
    .filter(key => shown(before[key]) !== shown(after[key]))
    .map(key => ({ label: LABELS[key], from: shown(before[key]), to: shown(after[key]) }));
}

export function amenderName(a: Amendment): string {
  const who = Array.isArray(a.amender) ? a.amender[0] : a.amender;
  const role = a.amended_by_role === 'super_admin' ? 'Admin' : a.amended_by_role === 'pm' ? 'Project manager' : a.amended_by_role === 'site_manager' ? 'Site manager' : a.amended_by_role;
  return who?.full_name ? `${who.full_name} (${role})` : role;
}

/**
 * Things worth a second look before a report is submitted (a submitted report can only be corrected
 * later with a reason). Empty list = submit straight away.
 */
export function reportSubmitWarnings(input: { progressChanges: number; materials: number; workers: string; attendance: number | null }): string[] {
  const warnings: string[] = [];
  if (input.progressChanges === 0 && input.materials === 0) warnings.push('No milestone progress and no materials used are entered.');
  else if (input.progressChanges === 0) warnings.push('No milestone progress is entered.');
  const workers = input.workers.trim() === '' ? null : Number(input.workers);
  if (workers !== null && input.attendance !== null && workers > input.attendance) {
    const extra = workers - input.attendance;
    warnings.push(`Workers present (${workers}) is ${extra} more than today's recorded attendance (${input.attendance}). That is fine for casual or subcontractor labour.`);
  }
  return warnings;
}

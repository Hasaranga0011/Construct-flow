"""Explainable operational risk index; not a calibrated probability of delay."""
from datetime import date, datetime, timedelta
from math import isfinite
from zoneinfo import ZoneInfo

WEIGHTS = {'schedule_slip': 10.5, 'overdue_milestones': 10.5, 'procurement': 25.0, 'cost': 21.0, 'labour': 33.0}
LABELS = {'schedule_slip': 'Schedule slip', 'overdue_milestones': 'Overdue milestones', 'procurement': 'Procurement', 'cost': 'Forecast cost', 'labour': 'Recorded attendance'}
CLOSED = {'completed', 'done', 'cancelled', 'canceled', 'archived'}
MIN_FORECAST_COMPLETION = 10.0


def sri_lanka_today():
    return datetime.now(ZoneInfo('Asia/Colombo')).date()


def number(value):
    try:
        if value is None or isinstance(value, bool):
            return None
        result = float(value)
        return result if isfinite(result) else None
    except (TypeError, ValueError):
        return None


def day(value):
    try:
        return date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


def status(row):
    return str(row.get('status') or '').strip().lower().replace('_', ' ')


def compute_rule_based_delay_risk(project_id, project_name, milestones=None, purchase_orders=None,
                                attendance_count=None, total_budget=None, spent_cost=None, *,
                                start_date=None, end_date=None, completion_percentage=None,
                                attendance=None, assigned_worker_ids=None, as_of=None):
    """Missing inputs have no weight. Current roster is an attendance coverage proxy.

    `attendance_count` is accepted for old callers but is never used: a global
    attendance count cannot describe the workforce of an individual project.
    """
    today = as_of or sri_lanka_today()
    components = {}
    reasons = []
    def component(key, score, reason):
        components[key] = {'key': key, 'label': LABELS[key], 'score': None if score is None else round(max(0, min(100, score)), 4),
                           'base_weight': WEIGHTS[key], 'reason': reason}
        if score is not None:
            reasons.append(reason)

    start, end = day(start_date), day(end_date)
    completion, budget, spent = number(completion_percentage), number(total_budget), number(spent_cost)
    if completion is not None and not 0 <= completion <= 100:
        completion = None
    milestone_rows = [r for r in (milestones or []) if status(r) not in {'cancelled', 'canceled', 'archived'}]
    dated = sorted(((day(r.get('due_date')), r) for r in milestone_rows if day(r.get('due_date'))), key=lambda x: x[0])
    unknown_due = len(milestone_rows) - len(dated)

    # Planned progress (planned value). With a milestone plan, each milestone is planned to run from the
    # previous milestone's due date (or the project start) to its own due date, weighted by its BOQ stage
    # budget, the same weighting the database uses for recorded completion. Without one, a straight line
    # from start to end is used.
    planned, plan_basis = None, None
    if dated and not unknown_due:
        weights = [max(0.0, number(r.get('allocated_budget')) or 0.0) for _, r in dated]
        if sum(weights) <= 0:
            weights = [1.0] * len(dated)
        total_w, earned_plan, previous = sum(weights), 0.0, start
        for (due, _), weight in zip(dated, weights):
            window_start = previous if previous and previous < due else None
            if today >= due:
                fraction = 1.0
            elif window_start is None or today <= window_start:
                fraction = 0.0
            else:
                fraction = (today - window_start).days / (due - window_start).days
            earned_plan += weight * fraction
            previous = due
        planned, plan_basis = earned_plan / total_w * 100, 'milestone plan'
    elif start and end and end > start:
        planned, plan_basis = max(0, min(100, (today - start).days / (end - start).days * 100)), 'straight line from start to end'

    days_past_end = (today - end).days if end and completion is not None and completion < 100 and today > end else 0
    if days_past_end > 0:
        component('schedule_slip', 100, f'Planned finish date passed {days_past_end} day(s) ago with {100 - completion:g}% of the work remaining')
    elif planned is not None and completion is not None:
        gap = max(0, planned - completion)
        component('schedule_slip', gap * 2.5, f'Behind plan by {gap:.1f} percentage points (planned {planned:.1f}% by {plan_basis}, recorded {completion:g}%)')
    else:
        component('schedule_slip', None, 'A milestone plan or valid start/end dates, and recorded completion, are required')

    # Overdue milestones: of the milestones that should be finished by today, how late are the unfinished
    # ones, scaled by the share of their work still remaining.
    overdue, slip_sum, due_count = 0, 0.0, 0
    for due, row in dated:
        if due >= today:
            continue
        due_count += 1
        done = status(row) in CLOSED or (number(row.get('completion_percentage')) or 0) >= 100
        if done:
            continue
        overdue += 1
        remaining = 1 - max(0, min(100, number(row.get('completion_percentage')) or 0)) / 100
        slip_sum += min((today - due).days / 30, 1) * remaining
    if milestones is not None and milestone_rows and not unknown_due:
        if due_count:
            component('overdue_milestones', slip_sum / due_count * 100,
                      f'{overdue} of {due_count} milestone(s) due by today are unfinished; lateness weighted over 30 days and by work remaining')
        else:
            component('overdue_milestones', 0, f'No milestone is due yet ({len(milestone_rows)} planned)')
    else:
        component('overdue_milestones', None, 'Every milestone needs a due date, or no milestones are recorded')

    orders = purchase_orders or []
    open_orders = [r for r in orders if status(r) not in CLOSED | {'delivered', 'received', 'rejected'}]
    late, counteroffers, po_sum, unknown_expected = 0, 0, 0.0, 0
    for row in open_orders:
        expected_date = day(row.get('expected_date'))
        suggested = status(row) == 'suggested'
        counteroffers += int(suggested)
        if not expected_date and not suggested:
            unknown_expected += 1
        lateness = max(0, (today - expected_date).days) if expected_date else 0
        late += int(lateness > 0)
        # Use the stronger signal per order, not two penalties for one order.
        po_sum += max(min(lateness / 14, 1), .25 if suggested else 0)
    if purchase_orders is not None and orders and not unknown_expected:
        component('procurement', po_sum / len(open_orders) * 100 if open_orders else 0,
                  f'{late} late order(s) of {len(open_orders)} open; {counteroffers} pending counter-offer(s)')
    else:
        component('procurement', None, 'No order evidence or expected delivery dates are missing')

    # Spend divided by completion is unreliable early on, when materials are bought ahead of the work,
    # so the forecast starts at 10% completion. Before that only an actual overspend is scored.
    forecast, overrun = None, None
    if budget is not None and budget > 0 and spent is not None and spent >= 0 and completion is not None and completion >= MIN_FORECAST_COMPLETION:
        forecast = spent / (completion / 100)
        overrun = max(0, (forecast - budget) / budget * 100)
        component('cost', overrun * 3, f'Trending {overrun:.1f}% over budget (spend divided by recorded completion)')
    elif budget is not None and budget > 0 and spent is not None and spent > budget:
        overrun = (spent - budget) / budget * 100
        component('cost', overrun * 3, f'Already {overrun:.1f}% over budget')
    elif budget is not None and budget > 0 and spent is not None and spent >= 0 and completion is not None:
        component('cost', None, f'Too early to forecast cost: completion is below {MIN_FORECAST_COMPLETION:g}%')
    else:
        component('cost', None, 'Positive budget/completion and recorded spend are required for a forecast')

    # Seven completed local calendar days; avoid penalizing an unfinished today.
    window_start, window_end = today - timedelta(days=7), today - timedelta(days=1)
    eligible_days = {window_start + timedelta(days=i) for i in range(7)
                     if (window_start + timedelta(days=i)).weekday() != 6
                     and (not start or window_start + timedelta(days=i) >= start)
                     and (not end or window_start + timedelta(days=i) <= end)}
    roster = set(assigned_worker_ids or [])
    recorded, present = set(), set()
    for row in attendance or []:
        work_date, worker = day(row.get('date')), row.get('worker_id')
        if work_date not in eligible_days or worker not in roster:
            continue
        key = (worker, work_date)
        recorded.add(key)
        row_status = status(row)
        if row_status not in {'absent', 'on leave', 'leave'} and (row_status in {'present', 'checked in', 'checked out'} or row.get('check_in_time') or (number(row.get('hours_worked')) or 0) > 0):
            present.add(key)
    capacity = len(roster) * len(eligible_days)
    attendance_pct = None
    if attendance is not None and assigned_worker_ids is not None and capacity and recorded:
        attendance_pct = min(100, len(present) / capacity * 100)
        component('labour', 100 - attendance_pct, f'Recorded attendance {attendance_pct:.1f}% ({len(present)}/{capacity} worker-days; current roster proxy)')
    else:
        component('labour', None, 'Assigned workers and attendance evidence in the last seven completed days are required')

    available_weight = sum(r['base_weight'] for r in components.values() if r['score'] is not None)
    for row in components.values():
        effective = row['base_weight'] / available_weight if available_weight and row['score'] is not None else 0
        row['effective_weight'] = round(effective * 100, 4)
        row['contribution'] = round(row['score'] * effective, 4) if row['score'] is not None else None
    raw_score = sum(r['contribution'] or 0 for r in components.values()) if available_weight else None
    # Thesis Section 4.4.3: the index is kept between 5 and 98 (never a certain 0 or 100).
    score = round(min(98.0, max(5.0, raw_score)), 1) if raw_score is not None else None
    if days_past_end > 0:
        # The planned finish has passed with work outstanding: the project is already late, so the
        # index is set to its maximum instead of being diluted by the other components.
        score = 98.0
        reasons.insert(0, f'Project is already delayed: planned finish passed {days_past_end} day(s) ago')
    not_started = bool(start and today < start)
    if not_started:
        # Work has not begun: nothing can be late yet, so no score is shown (a "5 / 100 Low" would
        # look like a measured result). The index starts on the project start date.
        score = None
        reasons = [f'Work starts on {start.isoformat()}; delay risk is measured once work begins']
    level = 'Not started' if not_started else 'Insufficient data' if score is None else 'High' if score >= 60 else 'Moderate' if score >= 30 else 'Low'
    missing = [] if not_started else [r['label'] for r in components.values() if r['score'] is None]
    return {'project_id': project_id, 'project_name': project_name, 'delay_risk': score, 'risk_level': level,
            'assessment_status': 'not_started' if not_started else 'insufficient_data' if score is None else 'partial_data' if missing else 'assessed',
            'recommendation': '; '.join(reasons) if reasons else 'Insufficient data to assess delay risk',
            'components': list(components.values()), 'data_coverage': available_weight, 'missing_components': missing,
            'milestone_overdue_count': overdue, 'milestone_count': len(milestone_rows), 'milestones_due_count': due_count,
            'planned_completion': None if planned is None else round(planned, 1), 'planned_basis': plan_basis,
            'is_already_delayed': days_past_end > 0, 'days_past_planned_finish': days_past_end, 'late_po_count': late,
            'counteroffer_count': counteroffers, 'attendance_gap': None if attendance_pct is None else round(100-attendance_pct, 1),
            'is_over_budget': overrun is not None and overrun > 0, 'forecasted_cost': forecast, 'total_budget': budget,
            'as_of': today.isoformat(), 'attendance_window': {'start': window_start.isoformat(), 'end': window_end.isoformat(), 'workdays': len(eligible_days)},
            'method': 'survey_weighted_rules_v2', 'limitations': ['Risk index, not a calibrated delay probability',
            'Weights supplied from practitioner survey Q16; rounded votes 8/6/5/5, not statistically calibrated',
            'Attendance uses current assignments and Monday–Saturday; holidays and historical roster changes are not modeled',
            'Unrecorded worker-days may reflect incomplete logging; attendance shortfall is a coverage proxy',
            'Weather is not measured; missing component weights are redistributed',
            'Planned progress assumes even progress within each milestone window',
            'Cost forecast starts at 10% completion; before that only an actual overspend is scored']}

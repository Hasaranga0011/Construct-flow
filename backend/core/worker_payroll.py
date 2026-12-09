"""One calculation for worker estimates and generated salary slips."""
import os
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP

HALF_DAY = Decimal("0.5")


def full_day_hours() -> Decimal:
    """Hours a worker must complete for a full day's pay (default 7; set PAYROLL_FULL_DAY_HOURS to change)."""
    try:
        value = Decimal(str(os.getenv("PAYROLL_FULL_DAY_HOURS", "7")))
    except Exception:
        value = Decimal(7)
    return value if 0 < value <= 8 else Decimal(7)


def half_day_hours() -> Decimal:
    """Hours needed for half a day's pay (default 4; PAYROLL_HALF_DAY_HOURS). Less than this earns no day pay."""
    try:
        value = Decimal(str(os.getenv("PAYROLL_HALF_DAY_HOURS", "4")))
    except Exception:
        value = Decimal(4)
    return value if 0 < value < full_day_hours() else min(Decimal(4), full_day_hours() / 2)


def summarize_salary_slips(slips, start, end):
    """Recorded pay periods overlapping a month; never invent cross-month proration."""
    unique = {row['id']:row for row in slips}
    rows = list(unique.values())
    def total(field, fallback=None):
        return float(sum((Decimal(str(row.get(field) if row.get(field) is not None else row.get(fallback) or 0)) for row in rows),Decimal(0)).quantize(Decimal('0.01'),rounding=ROUND_HALF_UP))
    rates = {row.get('daily_rate') for row in rows if row.get('daily_rate') is not None}
    return {
        'summary_kind':'recorded_slips','final':True,'slip_count':len(rows),'slips':rows,
        'period_start':start,'period_end':end,
        'slip_number':rows[0].get('slip_number') if len(rows)==1 else None,
        'total_days':total('total_days'),'total_hours':total('total_hours'),
        'overtime_hours':total('overtime_hours'),'basic_pay':total('basic_pay'),
        'overtime_pay':total('overtime_pay'),'deductions':total('deductions'),
        'total_pay':total('total_amount','total_pay'),
        'daily_rate':next(iter(rates)) if len(rates)==1 else None,
        'includes_cross_month_periods':any(row['period_start']<start or row['period_end']>end for row in rows),
    }


def _is_present(record: dict) -> bool:
    status = record.get("status")
    if status is not None:
        return status == "Present"
    return bool(
        record.get("check_in_time")
        or record.get("check_out_time")
        or (record.get("hours_worked") is not None and float(record.get("hours_worked") or 0) > 0)
        or record.get("date")
    )


def _hours_known(record: dict) -> bool:
    """True when the day's length is recorded (check-in and check-out, or hours entered)."""
    if record.get("check_in_time") and record.get("check_out_time"):
        return True
    return record.get("hours_worked") is not None and Decimal(str(record.get("hours_worked") or 0)) > 0


def _record_hours_and_overtime(record: dict) -> tuple[Decimal, Decimal]:
    ci = record.get("check_in_time")
    co = record.get("check_out_time")
    if ci and co:
        try:
            start = datetime.fromisoformat(str(ci).replace("Z", "+00:00"))
            end = datetime.fromisoformat(str(co).replace("Z", "+00:00"))
            if end >= start:
                worked_mins = max(0, round((end - start).total_seconds() / 60.0))
                ot_mins = max(0, worked_mins - 480)
                return Decimal(worked_mins) / Decimal(60), Decimal(ot_mins) / Decimal(60)
        except Exception:
            pass

    hw = Decimal(str(record.get("hours_worked") or 0))
    if record.get("overtime_hours") is not None:
        ot = Decimal(str(record.get("overtime_hours") or 0))
    else:
        ot = max(hw - Decimal(8), Decimal(0))
    return hw, ot


def calculate_payroll(records, daily_rate, overtime_rate=None):
    """Pay for present days.

    Day rule for a dated day whose worked hours are recorded:
    at least full_day_hours() -> full day, at least half_day_hours() -> half day,
    less (e.g. checked out two minutes after check-in) -> no day pay. A day without a recorded length
    (marked Present, or not checked out yet) keeps a full day, as before.
    Overtime is still the time beyond 8 hours.
    """
    present = [r for r in (records or []) if _is_present(r)]
    present_dates = {r["date"] for r in present if r.get("date")}
    grouped = {}
    for record in present:
        key = record.get("date") or record.get("id")
        hours, overtime = _record_hours_and_overtime(record)
        if hours < 0 or overtime < 0:
            raise ValueError("Attendance hours cannot be negative")
        previous = grouped.get(key, (Decimal(0), Decimal(0), False))
        grouped[key] = (max(hours, previous[0]), max(overtime, previous[1]), previous[2] or _hours_known(record))
    threshold = full_day_hours()
    half_threshold = half_day_hours()
    measured = [grouped[key][0] for key in present_dates if grouped[key][2]]
    half_days = sum(1 for h in measured if half_threshold <= h < threshold)
    unpaid_days = sum(1 for h in measured if h < half_threshold)
    days = Decimal(len(present_dates)) - HALF_DAY * half_days - unpaid_days
    pairs = list(grouped.values())
    hours = sum((p[0] for p in pairs), Decimal(0))
    overtime = sum((p[1] for p in pairs), Decimal(0))
    if daily_rate is None and present_dates:
        raise ValueError("Your daily rate has not been set. Please contact your Project Manager.")
    rate = Decimal(str(daily_rate or 0))
    base = rate * days
    extra = overtime * (Decimal(str(overtime_rate)) if overtime_rate is not None else rate / Decimal(8) * Decimal("1.5"))
    amount = lambda n: float(n.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    hours_num = lambda n: float(n.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))
    return {
        "total_days": int(days) if days == days.to_integral_value() else float(days),
        "present_days": len(present_dates),
        "half_days": half_days,
        "unpaid_short_days": unpaid_days,
        "total_hours": hours_num(hours),
        "overtime_hours": hours_num(overtime),
        "daily_rate": float(rate) if daily_rate is not None else None,
        "basic_pay": amount(base),
        "overtime_pay": amount(extra),
        "deductions": 0,
        "total_pay": amount(base + extra),
    }


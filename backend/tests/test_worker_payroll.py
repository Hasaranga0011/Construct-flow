import pytest
from core.worker_payroll import calculate_payroll

def test_zero_days_and_missing_rate_are_explained():
    assert calculate_payroll([], None)["total_pay"] == 0
    with pytest.raises(ValueError, match="daily rate"):
        calculate_payroll([{"date":"2026-10-01", "status":"Present"}], None)

def test_payroll_counts_days_once_and_excludes_leave():
    rows = [{"date":"2026-10-01","status":"Present","hours_worked":10,"overtime_hours":2},
            {"date":"2026-10-02","status":"On Leave","hours_worked":0},
            {"date":"2026-10-01","status":"Present","hours_worked":1,"overtime_hours":0}]
    pay = calculate_payroll(rows, 3500)
    assert pay == {"total_days":1,"present_days":1,"half_days":0,"unpaid_short_days":0,"total_hours":10,"overtime_hours":2,"daily_rate":3500,"basic_pay":3500,"overtime_pay":1312.5,"deductions":0,"total_pay":4812.5}

def test_zero_rate_is_not_replaced_with_fabricated_wage():
    assert calculate_payroll([{"date":"2026-10-01","status":"Present","hours_worked":8}],0)["total_pay"] == 0


CI = lambda day, start, end: {"date": day, "status": "Present", "check_in_time": f"{day}T{start}:00+05:30", "check_out_time": f"{day}T{end}:00+05:30"}

def test_six_hour_day_is_paid_as_half_day():
    pay = calculate_payroll([CI("2026-12-01", "08:00", "14:00")], 3500)
    assert (pay["total_days"], pay["half_days"], pay["basic_pay"], pay["overtime_pay"]) == (0.5, 1, 1750, 0)

def test_full_and_overtime_days_stay_full():
    pay = calculate_payroll([CI("2026-12-01", "08:00", "16:00"), CI("2026-12-02", "08:00", "18:00")], 3500)
    assert (pay["total_days"], pay["half_days"], pay["basic_pay"], pay["overtime_hours"], pay["overtime_pay"]) == (2, 0, 7000, 2, 1312.5)

def test_mixed_period_gives_half_steps():
    rows = [CI("2026-12-01", "08:00", "16:30"), CI("2026-12-02", "08:00", "12:00"), CI("2026-12-03", "08:00", "17:00")]
    pay = calculate_payroll(rows, 4000)
    assert (pay["total_days"], pay["present_days"], pay["half_days"], pay["basic_pay"]) == (2.5, 3, 1, 10000)

def test_threshold_boundary_and_two_records_same_day():
    assert calculate_payroll([CI("2026-12-01", "08:00", "15:00")], 3500)["total_days"] == 1
    assert calculate_payroll([CI("2026-12-01", "08:00", "14:59")], 3500)["total_days"] == 0.5
    rows = [{"date": "2026-12-01", "status": "Present", "hours_worked": 3}, {"date": "2026-12-01", "status": "Present", "hours_worked": 8}]
    assert calculate_payroll(rows, 3500)["total_days"] == 1

def test_day_without_recorded_length_keeps_full_day():
    pay = calculate_payroll([{"date": "2026-12-01", "status": "Present", "check_in_time": "2026-12-01T08:00:00+05:30"}], 3500)
    assert (pay["total_days"], pay["half_days"], pay["basic_pay"]) == (1, 0, 3500)

def test_full_day_hours_can_be_configured(monkeypatch):
    monkeypatch.setenv("PAYROLL_FULL_DAY_HOURS", "6")
    assert calculate_payroll([CI("2026-12-01", "08:00", "14:00")], 3500)["total_days"] == 1
    monkeypatch.setenv("PAYROLL_FULL_DAY_HOURS", "nonsense")
    assert calculate_payroll([CI("2026-12-01", "08:00", "14:00")], 3500)["total_days"] == 0.5

def test_check_out_minutes_after_check_in_earns_no_day_pay():
    pay = calculate_payroll([CI("2026-12-01", "08:00", "08:02")], 3500)
    assert (pay["total_days"], pay["present_days"], pay["unpaid_short_days"], pay["basic_pay"], pay["total_pay"]) == (0, 1, 1, 0, 0)
    assert calculate_payroll([CI("2026-12-01", "08:00", "11:59")], 3500)["total_days"] == 0
    assert calculate_payroll([CI("2026-12-01", "08:00", "12:00")], 3500)["total_days"] == 0.5

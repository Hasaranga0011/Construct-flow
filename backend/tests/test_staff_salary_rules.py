from datetime import datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from api.routes import labour

ADMIN = {"id": "a", "role": "super_admin", "token": "t"}


class Err(Exception):
    def __init__(self, message, code="P0001"):
        super().__init__(message); self.message, self.code = message, code


class Projects:
    def __init__(self, rows): self.rows = rows
    def select(self, *_): return self
    def eq(self, *_): return self
    def execute(self): return SimpleNamespace(data=self.rows)


def client_raising(exc, project=None):
    return SimpleNamespace(rpc=lambda *a: SimpleNamespace(execute=lambda: (_ for _ in ()).throw(exc)),
                           table=lambda name: Projects([project] if project else []))


def request(month):
    return labour.StaffSalaryRequest(user_id="u", project_id="p", month=month)


def test_future_month_is_rejected():
    nxt = (datetime.now(ZoneInfo("Asia/Colombo")).date().replace(day=1) + timedelta(days=32)).strftime("%Y-%m")
    with pytest.raises(HTTPException) as exc:
        labour.generate_staff_salary(request(nxt), ADMIN)
    assert exc.value.status_code == 422 and "future" in exc.value.detail


@pytest.mark.parametrize("db_message,expected", [
    ("Salary already exists for this month", "already exists"),
    ("Staff member is not assigned to this project", "not assigned"),
    ("Set monthly salary and valid deductions first", "monthly salary"),
])
def test_database_reason_is_shown(monkeypatch, db_message, expected):
    monkeypatch.setattr(labour, "client_for_token", lambda _: client_raising(Err(db_message)))
    month = datetime.now(ZoneInfo("Asia/Colombo")).strftime("%Y-%m")
    with pytest.raises(HTTPException) as exc:
        labour.generate_staff_salary(request(month), ADMIN)
    assert exc.value.status_code == 409 and expected in exc.value.detail


def test_month_before_project_start_is_rejected(monkeypatch):
    monkeypatch.setattr(labour, "client_for_token", lambda _: client_raising(AssertionError("must not reach the database"), {"start_date": "2026-11-15", "end_date": "2027-06-30"}))
    with pytest.raises(HTTPException) as exc:
        labour.generate_staff_salary(request("2026-10"), ADMIN)
    assert exc.value.status_code == 422 and "before the project started" in exc.value.detail


def test_project_start_month_is_allowed(monkeypatch):
    calls = []
    client = SimpleNamespace(rpc=lambda name, args: calls.append(args) or SimpleNamespace(execute=lambda: SimpleNamespace(data={"id": "slip"})),
                             table=lambda name: Projects([{"start_date": "2026-11-15", "end_date": "2027-06-30"}]))
    monkeypatch.setattr(labour, "client_for_token", lambda _: client)
    assert labour.generate_staff_salary(request("2026-11"), ADMIN) == {"id": "slip"}


def test_short_deduction_reason_is_rejected():
    payload = labour.StaffSalaryRequest(user_id="u", project_id="p", month="2026-11", deduction=500, reason="x")
    with pytest.raises(HTTPException) as exc:
        labour.generate_staff_salary(payload, ADMIN)
    assert exc.value.status_code == 422

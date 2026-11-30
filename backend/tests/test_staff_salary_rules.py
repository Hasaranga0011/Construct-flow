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


def client_raising(exc):
    return SimpleNamespace(rpc=lambda *a: SimpleNamespace(execute=lambda: (_ for _ in ()).throw(exc)))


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

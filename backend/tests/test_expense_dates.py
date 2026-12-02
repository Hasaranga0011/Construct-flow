from datetime import datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from api.models import ExpenseCreate
from api.routes import projects

TODAY = datetime.now(ZoneInfo('Asia/Colombo')).date()


def expense(day):
    return ExpenseCreate(project_id='p1', title='Mixer hire', amount=1500, category='Equipment', expense_date=day.isoformat())


def test_future_expense_date_is_rejected():
    with pytest.raises(ValidationError) as error:
        expense(TODAY + timedelta(days=1))
    assert 'cannot be in the future' in str(error.value)


def test_today_and_past_dates_are_allowed():
    assert expense(TODAY).expense_date == TODAY
    assert expense(TODAY - timedelta(days=3)).expense_date == TODAY - timedelta(days=3)


class Client:
    def __init__(self, start): self.start, self.rpc_called = start, False
    def table(self, name):
        start = self.start
        class Query:
            def select(self, *_): return self
            def eq(self, *_): return self
            def execute(self): return SimpleNamespace(data=[{'start_date': start}])
        return Query()
    def rpc(self, name, data):
        self.rpc_called = True
        return SimpleNamespace(execute=lambda: SimpleNamespace(data={'id': 'e1', **data['p_data'], 'created_at': datetime.now().isoformat()}))


def test_expense_before_project_start_is_rejected(monkeypatch):
    client = Client(start=(TODAY - timedelta(days=1)).isoformat())
    monkeypatch.setattr(projects, 'authorized_project_client', lambda *a, **k: client)
    with pytest.raises(HTTPException) as error:
        projects.add_project_expense('p1', expense(TODAY - timedelta(days=5)), {'id': 'pm', 'role': 'pm'})
    assert error.value.status_code == 422 and 'project start date' in error.value.detail
    assert client.rpc_called is False


def test_expense_on_or_after_start_is_recorded(monkeypatch):
    client = Client(start=(TODAY - timedelta(days=10)).isoformat())
    monkeypatch.setattr(projects, 'authorized_project_client', lambda *a, **k: client)
    projects.add_project_expense('p1', expense(TODAY), {'id': 'pm', 'role': 'pm'})
    assert client.rpc_called is True

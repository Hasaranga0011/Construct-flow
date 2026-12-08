"""Client payment stages cannot add up to more than the contract value (100%)."""
from datetime import datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from api.routes import workflow

TODAY = datetime.now(ZoneInfo("Asia/Colombo")).date()
USER = {"id": "pm1", "role": "pm", "token": "t"}


class Db:
    def __init__(self, contract, payments): self.rows = {"projects": [{"total_budget": contract}], "client_payment_schedule": payments}
    def table(self, name):
        rows = self.rows[name]
        class Query:
            def select(self, *_): return self
            def eq(self, *_): return self
            def limit(self, *_): return self
            def execute(self): return SimpleNamespace(data=rows)
        return Query()


def create(monkeypatch, db, amount):
    called = []
    monkeypatch.setattr(workflow, "client_for_token", lambda _: db)
    monkeypatch.setattr(workflow, "transition", lambda *a: called.append(a) or {"id": "new"})
    payload = workflow.CommercialCreate(kind="payment", description="Foundation stage payment", amount=amount, due_date=TODAY + timedelta(days=10))
    workflow.create_commercial_record("p1", payload, USER)
    return called


def test_payment_within_the_unscheduled_contract_is_saved(monkeypatch):
    db = Db(10_000_000, [{"amount": 1_000_000, "status": "Paid"}, {"amount": 3_000_000, "status": "Pending"}])
    assert workflow.unscheduled_contract(db, "p1") == 6_000_000
    assert len(create(monkeypatch, db, 6_000_000)) == 1  # exactly 100% is allowed


def test_payment_over_100_percent_is_refused(monkeypatch):
    db = Db(10_000_000, [{"amount": 4_000_000, "status": "Pending"}])
    with pytest.raises(HTTPException) as error:
        create(monkeypatch, db, 6_500_000)
    assert error.value.status_code == 422
    assert "100%" in error.value.detail and "6,000,000.00" in error.value.detail


def test_waived_stages_do_not_use_up_the_contract(monkeypatch):
    db = Db(10_000_000, [{"amount": 4_000_000, "status": "Waived"}])
    assert workflow.unscheduled_contract(db, "p1") == 10_000_000
    assert len(create(monkeypatch, db, 9_000_000)) == 1


def test_project_without_contract_value_is_not_limited(monkeypatch):
    db = Db(None, [])
    assert workflow.unscheduled_contract(db, "p1") is None
    assert len(create(monkeypatch, db, 5_000_000)) == 1

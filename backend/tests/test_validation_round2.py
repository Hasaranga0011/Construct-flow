from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from api.models import ExpenseCreate, ProjectUpdate
from api.routes.admin import CreateUserRequest


@pytest.mark.parametrize("title,amount", [("   ", 100), ("Transport", 0), ("Transport", -5), ("x" * 201, 100)])
def test_expense_needs_title_and_positive_amount(title, amount):
    with pytest.raises(ValidationError):
        ExpenseCreate(project_id="p1", title=title, amount=amount, category="Equipment")


def test_valid_expense_is_trimmed():
    assert ExpenseCreate(project_id="p1", title="  Lorry hire ", amount=8000, category="Equipment").title == "Lorry hire"


@pytest.mark.parametrize("category", ["Material", "Labour", "Fuel"])
def test_only_equipment_and_other_categories(category):
    with pytest.raises(ValidationError):
        ExpenseCreate(project_id="p1", title="Cement", amount=500, category=category, description="cash buy")


def test_other_needs_a_reason():
    with pytest.raises(ValidationError):
        ExpenseCreate(project_id="p1", title="Tea for workers", amount=1200, category="Other")
    assert ExpenseCreate(project_id="p1", title="Tea for workers", amount=1200, category="Other", description="Site meeting").category == "Other"


@pytest.mark.parametrize("field", ["name", "location"])
def test_project_name_and_location_cannot_be_blanked(field):
    with pytest.raises(ValidationError):
        ProjectUpdate(**{field: "   "})


def test_project_spent_cost_cannot_be_negative():
    with pytest.raises(ValidationError):
        ProjectUpdate(spent_cost=-1)


@pytest.mark.parametrize("payload", [
    {"full_name": " ", "role": "pm"},
    {"full_name": "Kamal Perera", "role": "pm", "password": "short"},
])
def test_admin_created_user_rules(payload):
    with pytest.raises(ValidationError):
        CreateUserRequest(email="kamal@example.com", **payload)


def test_manual_attendance_before_project_start_is_rejected(monkeypatch):
    from api.routes import labour
    from api.models import LabourCreate

    class Q:
        def __init__(self, name): self.name = name
        def select(self, *_): return self
        def eq(self, *_): return self
        def execute(self):
            rows = {
                "profiles": [{"id": "u1", "full_name": "Worker1", "role": "worker", "is_approved": True}],
                "workers": [{"id": "w1", "user_id": "u1", "site_id": "s1"}],
                "site_workers": [{"worker_id": "w1"}],
                "projects": [{"start_date": (date.today() + timedelta(days=0)).isoformat()}],
            }
            return SimpleNamespace(data=rows.get(self.name, []))
    client = SimpleNamespace(table=lambda name: Q(name))
    monkeypatch.setattr(labour, "client_for_token", lambda _: client)
    monkeypatch.setattr(labour, "managed_project_ids", lambda *a: None)
    monkeypatch.setattr(labour, "attendance_site_scope", lambda *a: {"s1"})
    payload = LabourCreate(project_id="p1", worker_name="Worker1", role="worker", status="Absent", worker_id="u1",
                           date=(date.today() - timedelta(days=3)).isoformat())
    with pytest.raises(HTTPException) as exc:
        labour.create_labour(payload, {"id": "pm", "role": "pm", "token": "t"})
    assert exc.value.status_code == 422 and "before the project start date" in exc.value.detail


class _Rows:
    def __init__(self, tables): self.tables = tables
    def table(self, name):
        rows = self.tables.get(name, [])
        class Q:
            def select(self, *_): return self
            def eq(self, *_): return self
            def execute(self): return SimpleNamespace(data=rows)
        return Q()


def test_expense_matching_a_received_order_is_flagged():
    from api.routes.projects import _already_in_project_cost
    db = _Rows({"purchase_orders": [{"po_number": "PO-7", "total_price": 500000, "status": "Received"}]})
    message = _already_in_project_cost(db, "p1", ExpenseCreate(project_id="p1", title="Cement", amount=500000, category="Other", description="cement bill"))
    assert message and "PO-7" in message


def test_other_amounts_are_allowed():
    from api.routes.projects import _already_in_project_cost
    db = _Rows({"purchase_orders": [{"po_number": "PO-7", "total_price": 500000, "status": "Received"}]})
    assert _already_in_project_cost(db, "p1", ExpenseCreate(project_id="p1", title="Nails (cash)", amount=3500, category="Other", description="local shop")) is None


def test_expense_matching_a_paid_payslip_is_flagged():
    from api.routes.projects import _already_in_project_cost
    db = _Rows({"salary_slips": [{"total_amount": 5500, "status": "Paid"}]})
    assert _already_in_project_cost(db, "p1", ExpenseCreate(project_id="p1", title="Mason wage", amount=5500, category="Other", description="wage"))

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from api.routes import purchase_orders as po
from api.routes import projects
from api.models import ExpenseCreate

PM = {"id": "pm-1", "role": "pm", "token": "t"}


class Orders:
    def __init__(self, order, rpc_result=None):
        self.order, self.rpc_calls, self.rpc_result = order, [], rpc_result
    def table(self, name):
        db = self
        class Q:
            def select(self, *_): return self
            def eq(self, *_): return self
            def execute(self):
                if name == "projects": return SimpleNamespace(data=[{"pm_id": "pm-1"}])
                return SimpleNamespace(data=[db.order])
        return Q()
    def rpc(self, name, args):
        self.rpc_calls.append((name, args))
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=self.rpc_result))


def order(**kw):
    base = {"id": "o1", "project_id": "p1", "supplier_id": "s1", "status": "Delivered", "quantity_ordered": 200, "quantity_received": 190}
    base.update(kw)
    return base


def test_delivered_partial_order_can_be_closed_short(monkeypatch):
    db = Orders(order(), {"id": "o1", "status": "Received", "quantity_ordered": 190})
    monkeypatch.setattr(po, "client_for_token", lambda _: db)
    saved = po.close_po_short("o1", po.OrderCloseShort(reason="10 bags damaged"), PM)
    assert saved["status"] == "Received"
    assert db.rpc_calls == [("close_purchase_order_short", {"p_order_id": "o1", "p_reason": "10 bags damaged"})]


@pytest.mark.parametrize("state", [
    {"status": "Confirmed"}, {"quantity_received": 0}, {"quantity_received": 200}, {"status": "Received"},
])
def test_short_close_needs_a_partly_received_delivered_order(monkeypatch, state):
    db = Orders(order(**state))
    monkeypatch.setattr(po, "client_for_token", lambda _: db)
    with pytest.raises(HTTPException) as exc:
        po.close_po_short("o1", po.OrderCloseShort(reason="damaged"), PM)
    assert exc.value.status_code == 409 and not db.rpc_calls


def test_short_close_requires_a_reason():
    with pytest.raises(Exception):
        po.OrderCloseShort(reason="x")


def test_expense_cannot_deduct_stock(monkeypatch):
    monkeypatch.setattr(projects, "authorized_project_client", lambda *a, **k: SimpleNamespace())
    expense = ExpenseCreate(project_id="p1", title="Cement used", amount=100, category="Material", material_id="m1", quantity_used=5)
    with pytest.raises(HTTPException) as exc:
        projects.add_project_expense("p1", expense, PM)
    assert exc.value.status_code == 422 and "site report" in exc.value.detail

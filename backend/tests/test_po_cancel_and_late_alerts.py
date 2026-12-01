from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from api.routes import purchase_orders as po


class Table:
    def __init__(self, db, name): self.db, self.name, self.filters, self.payload = db, name, {}, None
    def select(self, *_): return self
    def eq(self, k, v): self.filters[k] = v; return self
    def in_(self, k, v): self.filters[k] = list(v); return self
    def lt(self, *_): return self
    def update(self, payload): self.payload = payload; return self
    def execute(self):
        if self.name == "purchase_orders":
            if self.payload is not None:
                if self.db.order["status"] != self.filters.get("status"):
                    return SimpleNamespace(data=[])
                self.db.order.update(self.payload)
            return SimpleNamespace(data=[self.db.order])
        if self.name == "projects":
            return SimpleNamespace(data=[{"pm_id": "pm-1"}])
        if self.name == "notifications":
            return SimpleNamespace(data=[{"event_key": k} for k in self.filters.get("event_key", []) if k in self.db.sent])
        return SimpleNamespace(data=[])


class DB:
    def __init__(self, status):
        self.order = {"id": "o1", "po_number": "PO-1", "project_id": "p1", "supplier_id": "s1", "status": status,
                      "expected_date": "2026-01-01", "supplier_notes": None}
        self.sent = set()
    def table(self, name): return Table(self, name)


PM = {"id": "pm-1", "role": "pm", "token": "t"}


@pytest.mark.parametrize("status", ["Pending Delivery", "Confirmed", "Suggested"])
def test_pm_can_cancel_undelivered_order(monkeypatch, status):
    db = DB(status)
    monkeypatch.setattr(po, "client_for_token", lambda _: db)
    monkeypatch.setattr(po, "create_notifications", lambda *a, **k: None)
    assert po.cancel_po("o1", None, PM)["status"] == "Cancelled"


@pytest.mark.parametrize("status", ["Delivered", "Received", "Cancelled"])
def test_delivered_or_final_order_cannot_be_cancelled(monkeypatch, status):
    db = DB(status)
    monkeypatch.setattr(po, "client_for_token", lambda _: db)
    with pytest.raises(HTTPException) as exc:
        po.cancel_po("o1", None, PM)
    assert exc.value.status_code == 409


def test_supplier_cannot_reject_confirmed_order(monkeypatch):
    db = DB("Confirmed")
    monkeypatch.setattr(po, "client_for_token", lambda _: db)
    with pytest.raises(HTTPException) as exc:
        po.reject_po("o1", {"id": "s1", "role": "supplier", "token": "t"})
    assert exc.value.status_code == 409


def test_late_order_alert_is_sent_once_per_day(monkeypatch):
    db = DB("Confirmed")
    sent = []
    monkeypatch.setattr(po, "create_notifications", lambda rows, **k: sent.extend(rows))
    assert po.check_late_orders(db)["alerts_sent"] == 3
    db.sent.update(n["event_key"] for n in sent)
    assert po.check_late_orders(db)["alerts_sent"] == 0


def test_database_rule_message_is_a_409(monkeypatch):
    class Err(Exception):
        code, message = "P0001", "Order exceeds BOQ planned quantity. Revise the BOQ before ordering additional material"
    exc = po.order_error(Err())
    assert exc.status_code == 409 and "BOQ planned quantity" in exc.detail


def test_request_approval_rejects_past_delivery_date():
    from datetime import date, timedelta
    from pydantic import ValidationError
    from api.routes.workflow import RequestReview
    with pytest.raises(ValidationError):
        RequestReview(approve=True, supplier_id="s1", unit_price=10, expected_date=date.today() - timedelta(days=2))

"""Client payment schedule behaves like a contract statement (migration 20261213)."""
from datetime import date
from uuid import uuid4
from api.routes import workflow

TODAY = date(2026, 12, 6)
STAGES = [{"id": "m1", "title": "Substructure", "status": "In Progress", "completion_percentage": 40, "due_date": "2027-01-10"}]


def view(payments, variations=(), contract=18_131_000):
    return workflow.commercial_view(list(payments), list(variations), contract, STAGES, today=TODAY)


def test_totals_received_outstanding_and_unscheduled():
    result = view([
        {"id": "p1", "amount": 3_626_200, "status": "Paid", "due_date": "2026-12-05"},
        {"id": "p2", "amount": 5_439_300, "status": "Pending", "due_date": "2027-01-15", "milestone_id": "m1"},
        {"id": "p3", "amount": 1_000, "status": "Waived", "due_date": "2027-01-15"},
    ], [{"amount": 450_000, "status": "Approved"}, {"amount": 99, "status": "Pending"}])
    s = result["summary"]
    assert s["scheduled"] == 9_065_500 and s["received"] == 3_626_200 and s["outstanding"] == 5_439_300
    assert s["not_yet_scheduled"] == 18_131_000 - 9_065_500
    assert s["approved_variations"] == 450_000


def test_pending_payment_past_due_date_is_shown_overdue():
    result = view([{"id": "p1", "amount": 100, "status": "Pending", "due_date": "2026-12-05"},
                   {"id": "p2", "amount": 100, "status": "Pending", "due_date": "2026-12-06"},
                   {"id": "p3", "amount": 100, "status": "Paid", "due_date": "2026-11-01"}])
    assert [p["status"] for p in result["payments"]] == ["Overdue", "Pending", "Paid"]
    assert result["summary"]["overdue"] == 100


def test_payment_shows_its_linked_stage_and_progress():
    row = view([{"id": "p1", "amount": 1, "status": "Pending", "due_date": "2027-01-15", "milestone_id": "m1"}])["payments"][0]
    assert row["stage_title"] == "Substructure" and row["stage_progress"] == 40


def test_payment_can_link_a_stage_without_a_boq_item():
    payload = workflow.CommercialCreate(kind="payment", description="Advance 20%", amount=3_626_200,
                                        due_date=date(2026, 12, 10), milestone_id=uuid4())
    data = payload.model_dump(mode="json", exclude_none=True)
    assert "boq_item_id" not in data and data["milestone_id"]


def test_missing_contract_value_gives_no_unscheduled_figure():
    assert view([], contract=None)["summary"]["not_yet_scheduled"] is None

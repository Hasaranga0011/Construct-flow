"""Daily site reports move milestone progress (migration 20261209)."""
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from api.routes import site_reports
from tests.test_site_report_stock_usage import Client, Error, TODAY, USER


def report(**extra):
    return site_reports.SiteReportCreate(project_id="p1", date=TODAY, work_completed="Footing concrete", **extra)


def test_progress_without_stock_still_goes_through_the_single_transaction(monkeypatch):
    client = Client()
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    site_reports.create_site_report(report(milestone_progress=[{"milestone_id": "m1", "completion_percentage": 40}]), USER)
    name, args = client.rpc_calls[0]
    assert name == "submit_site_report_with_usage"
    assert args["p_report"]["milestone_progress"] == [{"milestone_id": "m1", "completion_percentage": 40}]
    assert not [t for t, _ in client.inserts if t == "site_reports"]


def test_report_without_progress_or_stock_is_a_plain_insert(monkeypatch):
    client = Client()
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    site_reports.create_site_report(report(), USER)
    assert not client.rpc_calls


@pytest.mark.parametrize("bad", [
    [{"milestone_id": "m1", "completion_percentage": 101}],
    [{"milestone_id": "m1", "completion_percentage": -1}],
    [{"milestone_id": "m1", "completion_percentage": 10}, {"milestone_id": "m1", "completion_percentage": 20}],
    [{"milestone_id": "", "completion_percentage": 10}],
])
def test_invalid_progress_is_rejected_before_the_database(bad):
    with pytest.raises(ValidationError):
        report(milestone_progress=bad)


def test_progress_going_down_is_a_clear_422(monkeypatch):
    client = Client(Error('Progress for "Substructure" cannot go down in a site report (it is already 40 percent). Correct it on the Milestones page.', "P0001"))
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    with pytest.raises(HTTPException) as exc:
        site_reports.create_site_report(report(milestone_progress=[{"milestone_id": "m1", "completion_percentage": 30}]), USER)
    assert exc.value.status_code == 422 and "cannot go down" in exc.value.detail


def test_pm_and_client_are_told_which_milestones_moved(monkeypatch):
    client = Client()
    moved = [{"milestone_id": "m1", "title": "Substructure", "from": 40, "to": 100, "completed": True}]
    client.rpc = lambda name, args: SimpleNamespace(execute=lambda: SimpleNamespace(data={"id": "r9", "milestone_progress": moved}))
    original = client.table
    def table(name):
        q = original(name)
        if name == "projects":
            q.execute = lambda: SimpleNamespace(data=[{"start_date": "2026-01-01", "pm_id": "pm", "client_id": "cl", "name": "Galle"}])
        return q
    client.table = table
    sent = []
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    monkeypatch.setattr(site_reports, "create_notifications", lambda rows, **kw: sent.extend(rows))
    site_reports.create_site_report(report(milestone_progress=[{"milestone_id": "m1", "completion_percentage": 100}]), USER)
    assert len(sent) == 2
    assert all("Substructure 40% → 100% (completed)" in n["message"] for n in sent)

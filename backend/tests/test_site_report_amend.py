"""Correcting a submitted site report goes through amend_site_report with a reason."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from api.routes import site_reports

SM = {"id": "sm1", "role": "site_manager", "token": "t"}


class DbError(Exception):
    def __init__(self, code, message): super().__init__(message); self.code, self.message = code, message


class Client:
    def __init__(self, error=None): self.error, self.calls = error, []
    def rpc(self, name, args):
        outer = self
        class Call:
            def execute(self):
                outer.calls.append((name, args))
                if outer.error: raise outer.error
                return SimpleNamespace(data={"id": args["p_report_id"], "work_completed": args["p_work_completed"], "amendment_count": 1})
        return Call()


def amend(monkeypatch, client, user=SM, **fields):
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    body = {"work_completed": "Column footings excavated", "workers_present_count": 2, "reason": "Spelling and worker count", **fields}
    return site_reports.amend_site_report("r1", site_reports.SiteReportAmend(**body), user)


def test_amendment_is_sent_with_reason(monkeypatch):
    client = Client()
    result = amend(monkeypatch, client)
    assert result["amendment_count"] == 1
    name, args = client.calls[0]
    assert name == "amend_site_report"
    assert args["p_reason"] == "Spelling and worker count" and args["p_workers_present_count"] == 2


def test_reason_is_required():
    with pytest.raises(ValidationError):
        site_reports.SiteReportAmend(work_completed="Column footings", reason="   ")
    with pytest.raises(ValidationError):
        site_reports.SiteReportAmend(work_completed="Column footings", reason="fix")


def test_workers_and_text_are_checked():
    with pytest.raises(ValidationError):
        site_reports.SiteReportAmend(work_completed="Column footings", workers_present_count=-1, reason="Wrong count")
    with pytest.raises(ValidationError):
        site_reports.SiteReportAmend(work_completed=" ", reason="Wrong text entered")


def test_workers_and_clients_cannot_amend(monkeypatch):
    for role in ("worker", "client", "supplier"):
        with pytest.raises(HTTPException) as error:
            amend(monkeypatch, Client(), user={"id": "u", "role": role, "token": "t"})
        assert error.value.status_code == 403


@pytest.mark.parametrize("code,status", [("P0001", 422), ("42501", 403), ("P0002", 404)])
def test_database_rules_reach_the_user(monkeypatch, code, status):
    message = "Site managers can correct only today's report. Ask the project manager to correct an earlier report."
    with pytest.raises(HTTPException) as error:
        amend(monkeypatch, Client(DbError(code, message)))
    assert error.value.status_code == status
    if code == "P0001":
        assert "today's report" in error.value.detail


def test_missing_migration_is_explained(monkeypatch):
    with pytest.raises(HTTPException) as error:
        amend(monkeypatch, Client(DbError("PGRST202", "Could not find the function public.amend_site_report")))
    assert error.value.status_code == 503 and "20261217" in error.value.detail

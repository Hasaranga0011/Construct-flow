"""Date, quantity and size rules added before the viva (validation audit items 1-10)."""
import asyncio
import io
from datetime import datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException, UploadFile
from pydantic import ValidationError

from api.routes import admin, labour, materials, projects, site_reports, workflow

TODAY = datetime.now(ZoneInfo("Asia/Colombo")).date()
USER = {"id": "u1", "role": "super_admin", "token": "t"}


class Projects:
    """A client whose projects table returns one project with fixed dates."""
    def __init__(self, start, end=None): self.row, self.inserted = {"start_date": start, "end_date": end}, False
    def table(self, name):
        outer = self
        class Query:
            def select(self, *_): return self
            def eq(self, *_): return self
            def insert(self, *_): outer.inserted = True; return self
            def execute(self): return SimpleNamespace(data=[outer.row])
        return Query()


# 1. Daily site report dates
def report(day, **extra):
    return site_reports.SiteReportCreate(project_id="p1", date=day.isoformat(), work_completed="Setting out", **extra)


def test_site_report_cannot_be_dated_in_the_future():
    with pytest.raises(ValidationError, match="cannot be in the future"):
        report(TODAY + timedelta(days=1))
    assert report(TODAY).date == TODAY.isoformat()


def test_site_report_cannot_be_before_project_start(monkeypatch):
    client = Projects(start=TODAY.isoformat())
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    with pytest.raises(HTTPException) as error:
        site_reports.create_site_report(report(TODAY - timedelta(days=1)), USER)
    assert error.value.status_code == 422 and "project start date" in error.value.detail
    assert client.inserted is False


# 5. Materials used in a report
@pytest.mark.parametrize("qty", [0, -10, float("nan")])
def test_report_material_quantity_must_be_positive(qty):
    with pytest.raises(ValidationError):
        report(TODAY, materials_used=[{"name": "Cement", "qty": qty}])


# 2. Milestone due date inside the project dates
@pytest.mark.parametrize("offset", [-1, 31])
def test_milestone_outside_project_dates_is_rejected(monkeypatch, offset):
    client = Projects(start=TODAY.isoformat(), end=(TODAY + timedelta(days=30)).isoformat())
    monkeypatch.setattr(projects, "authorized_project_client", lambda *a, **k: client)
    payload = projects.MilestoneCreate(title="Foundation", due_date=TODAY + timedelta(days=offset))
    with pytest.raises(HTTPException) as error:
        projects.create_milestone("p1", payload, USER)
    assert error.value.status_code == 422 and "between the project start" in error.value.detail
    assert client.inserted is False


def test_milestone_inside_project_dates_is_saved(monkeypatch):
    client = Projects(start=TODAY.isoformat(), end=(TODAY + timedelta(days=30)).isoformat())
    monkeypatch.setattr(projects, "authorized_project_client", lambda *a, **k: client)
    projects.create_milestone("p1", projects.MilestoneCreate(title="Foundation", due_date=TODAY + timedelta(days=10)), USER)
    assert client.inserted is True


# 3. Payroll period
def test_pay_period_cannot_end_in_the_future(monkeypatch):
    monkeypatch.setattr(labour, "client_for_token", lambda _: Projects(start=None))
    payload = labour.SalaryGenerateRequest(start_date=TODAY.isoformat(), end_date=(TODAY + timedelta(days=1)).isoformat(), site_id="p1")
    with pytest.raises(HTTPException) as error:
        labour.generate_salary(payload, USER)
    assert error.value.status_code == 422 and "cannot end in the future" in error.value.detail


# 6. Worker daily rate
@pytest.mark.parametrize("rate", [0, -500])
def test_new_worker_daily_rate_must_be_positive(rate):
    with pytest.raises(ValidationError):
        admin.CreateUserRequest(email="w@example.com", full_name="Worker", role="worker", daily_rate=rate)
    assert admin.CreateUserRequest(email="w@example.com", full_name="Worker", role="worker", daily_rate=3500).daily_rate == 3500


# 7. Client payment schedule
def test_payment_due_date_cannot_be_in_the_past(monkeypatch):
    called = []
    monkeypatch.setattr(workflow, "client_for_token", lambda _: None)
    monkeypatch.setattr(workflow, "transition", lambda *a: called.append(a) or {"id": "x"})
    monkeypatch.setattr(workflow, "unscheduled_contract", lambda *_: None)
    past = workflow.CommercialCreate(kind="payment", description="First stage payment", amount=100000, due_date=TODAY - timedelta(days=1))
    with pytest.raises(HTTPException) as error:
        workflow.create_commercial_record("p1", past, USER)
    assert error.value.status_code == 422 and called == []
    today = workflow.CommercialCreate(kind="payment", description="First stage payment", amount=100000, due_date=TODAY)
    workflow.create_commercial_record("p1", today, USER)
    assert len(called) == 1


# 9. Material catalog
@pytest.mark.parametrize("fields", [{"name": "   "}, {"name": "Cement", "unit": ""}, {"name": "Cement", "reference_price": -1}])
def test_catalog_item_needs_name_unit_and_non_negative_price(fields):
    with pytest.raises(ValidationError):
        materials.MaterialCatalogItem(**fields)
    assert materials.MaterialCatalogItem(name=" Cement ").name == "Cement"


# 10. BOQ upload size and type
def upload(name, size):
    return UploadFile(file=io.BytesIO(b"a" * size), filename=name)


def test_boq_upload_rejects_large_or_wrong_files():
    with pytest.raises(HTTPException) as large:
        asyncio.run(projects.parse_boq_endpoint(file=upload("boq.xlsx", projects.MAX_BOQ_UPLOAD_BYTES + 1), csv_data=None))
    assert large.value.status_code == 413
    with pytest.raises(HTTPException) as wrong:
        asyncio.run(projects.parse_boq_endpoint(file=upload("boq.pdf", 10), csv_data=None))
    assert wrong.value.status_code == 415

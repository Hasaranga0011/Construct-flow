from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from api.routes import site_reports

TODAY = datetime.now(ZoneInfo("Asia/Colombo")).date().isoformat()
USER = {"id": "manager", "role": "site_manager", "token": "tok"}


class Error(Exception):
    def __init__(self, message, code):
        super().__init__(message)
        self.message, self.code = message, code


class Client:
    def __init__(self, rpc_error=None):
        self.rpc_calls, self.inserts, self.rpc_error = [], [], rpc_error
    def table(self, name):
        outer = self
        class Q:
            def select(self, *_): return self
            def eq(self, *_): return self
            def order(self, *_): return self
            def insert(self, row): outer.inserts.append((name, row)); self.row = row; return self
            def execute(self):
                if name == "site_manager_sites": return SimpleNamespace(data=[{"id": "a"}])
                if name == "projects": return SimpleNamespace(data=[{"start_date": "2026-01-01", "pm_id": None, "client_id": None, "name": "P"}])
                if name == "site_reports": return SimpleNamespace(data=[{"id": "r1", **self.row}])
                return SimpleNamespace(data=[])
        return Q()
    def rpc(self, name, args):
        self.rpc_calls.append((name, args))
        def run():
            if self.rpc_error: raise self.rpc_error
            if name == "recalculate_reorder_points": return SimpleNamespace(data=1)
            return SimpleNamespace(data={"id": "r2", **args["p_report"]})
        return SimpleNamespace(execute=run)


def payload(items):
    return site_reports.SiteReportCreate(project_id="p1", date=TODAY, work_completed="Slab work", materials_used=items)


def test_stock_material_goes_through_stock_function(monkeypatch):
    client = Client()
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    report = site_reports.create_site_report(payload([{"name": "Cement", "qty": 20, "unit": "bags", "material_id": "m1"}]), USER)
    assert report["id"] == "r2"
    assert client.rpc_calls[0][0] == "submit_site_report_with_usage"
    assert client.rpc_calls[1] == ("recalculate_reorder_points", {"p_project_id": "p1"})
    assert not [t for t, _ in client.inserts if t == "site_reports"]


def test_material_not_picked_from_stock_is_refused(monkeypatch):
    # A typed name such as "Cement (50kg Bag)" is not the stock item, so it would skip the stock check.
    client = Client()
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    for item in ({"name": "Cement (50kg Bag)", "qty": 50000, "unit": "bags"}, {"name": "Nails", "qty": 2, "material_id": "  "}):
        with pytest.raises(HTTPException) as exc:
            site_reports.create_site_report(payload([item]), USER)
        assert exc.value.status_code == 422 and "from this project's stock" in exc.value.detail
    assert not client.rpc_calls and not [t for t, _ in client.inserts if t == "site_reports"]


def test_report_without_materials_is_still_saved(monkeypatch):
    client = Client()
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    report = site_reports.create_site_report(site_reports.SiteReportCreate(project_id="p1", date=TODAY, work_completed="Inspection day"), USER)
    assert report["id"] == "r1"


def test_not_enough_stock_is_a_clear_422(monkeypatch):
    client = Client(Error("Not enough Cement in stock: 40 bags available, 41 bags reported as used", "P0001"))
    monkeypatch.setattr(site_reports, "client_for_token", lambda _: client)
    with pytest.raises(HTTPException) as exc:
        site_reports.create_site_report(payload([{"name": "Cement", "qty": 41, "material_id": "m1"}]), USER)
    assert exc.value.status_code == 422 and "Not enough Cement" in exc.value.detail

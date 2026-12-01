import io
from types import SimpleNamespace

import openpyxl
import pytest
from fastapi.testclient import TestClient

from main import app
from core.security import get_current_user
from api.routes import reports


class Query:
    def __init__(self, rows):
        self.rows = rows
    def select(self, *args):
        return self
    def eq(self, column, value):
        return Query([r for r in self.rows if str(r.get(column)) == str(value)])
    def in_(self, column, values):
        return Query([r for r in self.rows if r.get(column) in values])
    def order(self, *args):
        return self
    def range(self, start, end):
        return Query(self.rows[start:end + 1])
    def execute(self):
        return SimpleNamespace(data=self.rows)


TABLES = {
    "projects": [
        {"id": "p-1", "name": "Matara House", "status": "active", "total_budget": 41286800, "spent_cost": 0, "pm_id": "pm-1"},
        {"id": "p-2", "name": "Galle House", "status": "planning", "total_budget": 1000, "spent_cost": 0, "pm_id": "pm-1"},
    ],
    "materials": [
        {"id": "m-1", "name": "Cement", "project_id": "p-1", "unit": "bags", "current_stock": 200, "minimum_threshold": 10, "quantity": "450"},
        {"id": "m-2", "name": "Sand", "project_id": "p-1", "unit": "cubes", "current_stock": 2, "minimum_threshold": 10},
    ],
    "purchase_orders": [{"id": "o-1", "po_number": "PO-1", "project_id": "p-1", "supplier_name": "Lanka Hardware", "status": "received", "total_price": 500000}],
    "salary_slips": [{"id": "s-1", "worker_id": "w-1", "project_id": "p-1", "period_start": "2026-11-01", "period_end": "2026-11-30", "total_amount": 66000, "status": "pending"}],
    "profiles": [{"id": "w-1", "full_name": "Worker One"}, {"id": "pm-1", "full_name": "PM One"}],
}


class Client:
    def table(self, name):
        return Query(TABLES.get(name, []))


@pytest.fixture(autouse=True)
def admin(monkeypatch):
    monkeypatch.setattr(reports, "get_auth_client", lambda request: Client())
    app.dependency_overrides[get_current_user] = lambda: {"id": "admin-1", "role": "super_admin", "token": "tok"}
    yield
    app.dependency_overrides.clear()


def sheet_values(content):
    wb = openpyxl.load_workbook(io.BytesIO(content))
    return [[c for c in row] for ws in wb.worksheets for row in ws.iter_rows(values_only=True)]


def flat(values):
    return [v for row in values for v in row if v is not None]


def test_materials_export_shows_current_stock_and_health():
    with TestClient(app) as tc:
        res = tc.get("/api/reports/export?format=xlsx&report_type=materials&breakdown=combined")
    assert res.status_code == 200
    rows = sheet_values(res.content)
    cement = next(r for r in rows if "Cement" in r)
    assert 200 in cement and "Within threshold" in cement and "Matara House" in cement
    sand = next(r for r in rows if "Sand" in r)
    assert "Low stock" in sand


def test_order_status_filter_does_not_remove_projects():
    with TestClient(app) as tc:
        res = tc.get("/api/reports/export?format=xlsx&report_type=materials&breakdown=per_project&status=received")
    assert res.status_code == 200
    values = flat(sheet_values(res.content))
    assert "Cement" in values and "PO-1" in values


def test_payroll_export_uses_worker_names_and_total_amount():
    with TestClient(app) as tc:
        res = tc.get("/api/reports/export?format=xlsx&report_type=payroll&status=pending")
    assert res.status_code == 200
    values = flat(sheet_values(res.content))
    assert "Worker One" in values and "w-1" not in values
    assert 66000 in values


def test_search_limits_export_rows():
    with TestClient(app) as tc:
        res = tc.get("/api/reports/export?format=xlsx&report_type=materials&breakdown=combined&search=sand")
    values = flat(sheet_values(res.content))
    assert "Sand" in values and "Cement" not in values


def test_management_status_scope_keeps_projects_for_payroll():
    with TestClient(app) as tc:
        res = tc.get("/api/reports/management?status=pending&status_scope=payroll")
    body = res.json()
    assert res.status_code == 200
    assert len(body["projects"]) == 2 and len(body["payroll"]) == 1

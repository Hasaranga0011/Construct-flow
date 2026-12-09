import pytest
from types import SimpleNamespace
from fastapi import HTTPException
from api.models import ProjectUpdate
from api.routes import projects
from core import notification_helper


def test_notification_helper_invalid_type_falls_back_safely(monkeypatch):
    captured_inserts = []
    
    class FakeClient:
        def table(self, name):
            class Query:
                def insert(self, items):
                    captured_inserts.extend(items)
                    return SimpleNamespace(execute=lambda: SimpleNamespace(data=items))
            return Query()

    monkeypatch.setattr("core.attendance_setup.setup_client", lambda: FakeClient())

    # Invalid notification type should not raise ValueError and should fallback to 'general'
    notification_helper.create_notification(
        type="invalid_custom_type_123",
        user_id="user-1",
        title="Test Title",
        message="Test Message"
    )

    assert len(captured_inserts) == 1
    assert captured_inserts[0]["type"] == "general"
    assert captured_inserts[0]["title"] == "Test Title"


def test_project_update_whitelist(monkeypatch):
    saved_payloads = []

    class MockClient:
        def table(self, name):
            class Query:
                def select(self, *args, **kwargs): return self
                def eq(self, *args, **kwargs): return self
                def execute(self):
                    return SimpleNamespace(data=[{"id": "proj-1", "name": "Initial Name", "pm_id": None, "client_id": None}])
            return Query()

    def mock_save_project(client, data, project_id=None):
        saved_payloads.append((project_id, data))
        return {"id": project_id, "name": data.get("name"), "created_at": "2026-01-01T00:00:00Z"}

    monkeypatch.setattr(projects, "get_auth_client", lambda req: MockClient())
    monkeypatch.setattr(projects, "setup_client", lambda: MockClient())
    monkeypatch.setattr(projects, "save_project", mock_save_project)
    monkeypatch.setattr(projects, "ensure_project_attendance", lambda c, p: None)

    # Payload with extra computed fields
    update_data = ProjectUpdate(
        name="Updated Name",
        budget=500000.0,
        spent_cost=12000.0, # Computed - should not be in filtered whitelist
        completion_percentage=75 # Computed - not in project column whitelist
    )

    req = SimpleNamespace(headers={"Authorization": "Bearer token"}, state=SimpleNamespace(user={"id": "admin-1", "role": "super_admin"}))
    projects.update_project("proj-1", update_data, req, {"id": "admin-1", "role": "super_admin"})

    assert len(saved_payloads) == 1
    pid, payload = saved_payloads[0]
    assert pid == "proj-1"
    assert payload["name"] == "Updated Name"
    assert payload["total_budget"] == 500000.0
    assert "spent_cost" not in payload
    assert "completion_percentage" not in payload


def test_project_delete_requires_explicit_confirmation():
    with pytest.raises(HTTPException) as error:
        projects.delete_project('proj-1', archive_only=False, current_user={'id':'admin-1','role':'super_admin'})
    assert error.value.status_code == 422
    assert 'confirm' in error.value.detail


def test_project_delete_archive_only(monkeypatch):
    updates = []
    audit_logs = []

    class MockServiceClient:
        def table(self, name):
            class Query:
                def select(self, *args, **kwargs): return self
                def eq(self, *args): return self
                def update(self, data):
                    updates.append((name, data))
                    return self
                def insert(self, data):
                    audit_logs.append((name, data))
                    return self
                def execute(self):
                    if name == "projects":
                        return SimpleNamespace(data=[{"id": "proj-1", "name": "Active Project", "status": "active"}])
                    return SimpleNamespace(data=[], count=0)
            return Query()

    monkeypatch.setattr(projects, "setup_client", lambda: MockServiceClient())

    res = projects.delete_project("proj-1", archive_only=True, current_user={"id": "admin-1", "email": "admin@test.com", "role": "super_admin"})

    assert res["status"] == "Archived"
    assert ("projects", {"status": "Archived", "status_before_archive": "In Progress"}) in updates


def test_project_permanent_delete_uses_atomic_caller_rpc(monkeypatch):
    calls=[]
    class Client:
        def rpc(self,name,args):
            calls.append((name,args))
            return SimpleNamespace(execute=lambda:SimpleNamespace(data={'status':'deleted'}))
    monkeypatch.setattr(projects,'client_for_token',lambda token: Client())
    result=projects.delete_project('proj-1',confirmation_name='Project name',current_user={'id':'admin-1','role':'super_admin','token':'fixture'})
    assert result['status']=='deleted'
    assert calls==[('permanently_delete_project',{'p_project_id':'proj-1','p_confirmation':'Project name'})]


class FakeDb:
    """Tables as lists of rows; supports the filters archive/restore use."""
    def __init__(self, tables):
        self.tables, self.updates, self.logs = tables, [], []

    def table(self, name):
        db = self
        class Query:
            def __init__(self): self.filters, self.payload = [], None
            def select(self, *a, **k): return self
            def order(self, *a, **k): return self
            def limit(self, *a, **k): return self
            def eq(self, col, val): self.filters.append(lambda r: r.get(col) == val); return self
            def neq(self, col, val): self.filters.append(lambda r: r.get(col) != val); return self
            def in_(self, col, vals): self.filters.append(lambda r: r.get(col) in vals); return self
            def ilike(self, col, pattern): self.filters.append(lambda r: pattern.strip('%') in str(r.get(col))); return self
            def update(self, data): self.payload = data; return self
            def insert(self, data): db.logs.append((name, data)); return self
            def execute(self):
                rows = [r for r in db.tables.get(name, []) if all(f(r) for f in self.filters)]
                if self.payload is not None:
                    db.updates.append((name, self.payload))
                    for r in rows: r.update(self.payload)
                return SimpleNamespace(data=rows, count=len(rows))
        return Query()


ADMIN = {"id": "admin-1", "email": "admin@test.com", "role": "super_admin"}


@pytest.mark.parametrize("before", ["Completed", "On Hold", "Planning", "In Progress"])
def test_archive_then_restore_returns_the_same_status(monkeypatch, before):
    db = FakeDb({"projects": [{"id": "p1", "name": "Villa", "status": before, "status_before_archive": None}], "milestones": [{"project_id": "p1", "status": "Completed"}]})
    monkeypatch.setattr(projects, "setup_client", lambda: db)
    assert projects.delete_project("p1", archive_only=True, current_user=ADMIN)["status"] == "Archived"
    assert db.tables["projects"][0]["status_before_archive"] == before
    res = projects.restore_project("p1", current_user=ADMIN)
    assert res["status"] == before and db.tables["projects"][0]["status"] == before
    assert db.tables["projects"][0]["status_before_archive"] is None
    assert any("project_restore" in str(log) for log in db.logs)


def test_restore_completed_project_with_unfinished_milestones_goes_back_in_progress(monkeypatch):
    db = FakeDb({"projects": [{"id": "p1", "name": "Karapitiya", "status": "Archived", "status_before_archive": "Completed"}],
                 "milestones": [{"project_id": "p1", "status": "Completed"}, {"project_id": "p1", "status": "In Progress"}]})
    monkeypatch.setattr(projects, "setup_client", lambda: db)
    res = projects.restore_project("p1", current_user=ADMIN)
    assert res["status"] == "In Progress" and "1 milestone" in res["message"]


def test_restore_of_project_archived_before_the_update_reads_the_audit_log(monkeypatch):
    db = FakeDb({"projects": [{"id": "p1", "name": "Old", "status": "archived"}],
                 "inventory_logs": [{"action": "project_archive", "notes": "Admin a performed archive on project p1: {'name': 'Old', 'previous_status': 'completed'}", "logged_at": "2026-12-01"}]})
    monkeypatch.setattr(projects, "setup_client", lambda: db)
    assert projects.restore_project("p1", current_user=ADMIN)["status"] == "Completed"
    assert ("projects", {"status": "Completed"}) in db.updates


def test_restore_without_any_record_defaults_to_in_progress_and_refuses_live_projects(monkeypatch):
    db = FakeDb({"projects": [{"id": "p1", "name": "Old", "status": "archived"}, {"id": "p2", "name": "Live", "status": "In Progress"}]})
    monkeypatch.setattr(projects, "setup_client", lambda: db)
    assert projects.restore_project("p1", current_user=ADMIN)["status"] == "In Progress"
    with pytest.raises(HTTPException) as exc:
        projects.restore_project("p2", current_user=ADMIN)
    assert exc.value.status_code == 409


def test_restore_refuses_when_site_manager_is_on_another_live_project(monkeypatch):
    db = FakeDb({"projects": [{"id": "p1", "name": "Galle", "status": "Archived", "status_before_archive": "On Hold"}, {"id": "p2", "name": "Matara", "status": "In Progress"}],
                 "site_manager_sites": [{"project_id": "p1", "site_manager_id": "sm1"}, {"project_id": "p2", "site_manager_id": "sm1"}],
                 "profiles": [{"id": "sm1", "full_name": "Sitemanager1"}]})
    monkeypatch.setattr(projects, "setup_client", lambda: db)
    with pytest.raises(HTTPException) as exc:
        projects.restore_project("p1", current_user=ADMIN)
    assert exc.value.status_code == 409 and "Sitemanager1" in exc.value.detail and "Matara" in exc.value.detail
    assert db.tables["projects"][0]["status"] == "Archived"


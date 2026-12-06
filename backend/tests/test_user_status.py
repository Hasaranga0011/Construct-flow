"""Admin activate / deactivate of user accounts (PATCH /admin/users/{id}/status)."""
import pytest
from types import SimpleNamespace
from fastapi import HTTPException

from api.routes import admin


class Query:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.payload, self.single = db, table, [], None, False
    def select(self, *_a, **_k): return self
    def update(self, payload): self.payload = payload; return self
    def eq(self, col, val): self.filters.append((col, lambda v, val=val: str(v) == str(val))); return self
    def in_(self, col, vals): self.filters.append((col, lambda v, vals=vals: v in vals)); return self
    def maybe_single(self): self.single = True; return self
    def execute(self):
        rows = [r for r in self.db.tables.get(self.table, []) if all(f(r.get(c)) for c, f in self.filters)]
        if self.payload is not None:
            for r in rows: r.update(self.payload)
        data = (rows[0] if rows else None) if self.single else rows
        return SimpleNamespace(data=data)


class FakeDb:
    def __init__(self, tables):
        self.tables = tables
        self.bans = []
        self.auth = SimpleNamespace(admin=SimpleNamespace(update_user_by_id=lambda uid, attrs: self.bans.append((uid, attrs["ban_duration"]))))
    def table(self, name): return Query(self, name)


def setup(monkeypatch, tables):
    db = FakeDb(tables)
    monkeypatch.setattr(admin, "_admin_supabase", lambda: db)
    monkeypatch.setattr(admin, "create_notification", lambda **k: None)
    return db


ADMIN = {"id": "a1", "role": "super_admin", "token": "t"}


def people():
    return {
        "profiles": [
            {"id": "a1", "full_name": "Admin", "role": "super_admin", "is_active": True, "is_approved": True},
            {"id": "pm1", "full_name": "Project Manager 1", "role": "pm", "is_active": True, "is_approved": True},
        ],
        "projects": [
            {"id": "p1", "name": "Galle Demo House", "status": "active", "pm_id": "pm1", "is_test": False},
            {"id": "p2", "name": "Old job", "status": "archived", "pm_id": "pm1", "is_test": False},
        ],
        "site_manager_sites": [],
    }


def test_deactivate_keeps_records_blocks_sign_in_and_lists_live_projects(monkeypatch):
    db = setup(monkeypatch, people())
    out = admin.set_user_status("pm1", admin.UserStatusUpdate(active=False, reason="Left the company"), ADMIN)
    pm = db.tables["profiles"][1]
    assert out["is_active"] is False and pm["is_active"] is False
    assert pm["deactivated_by"] == "a1" and pm["deactivation_reason"] == "Left the company" and pm["deactivated_at"]
    assert db.bans == [("pm1", admin._BAN_FOREVER)] and out["sign_in_blocked"] is True
    assert out["still_assigned"] == ["Galle Demo House"]  # archived project is not a live assignment
    assert len(db.tables["projects"]) == 2  # nothing deleted


def test_reactivate_clears_status_and_lifts_ban(monkeypatch):
    tables = people()
    tables["profiles"][1].update(is_active=False, deactivated_by="a1", deactivation_reason="x", deactivated_at="2026-12-06")
    db = setup(monkeypatch, tables)
    out = admin.set_user_status("pm1", admin.UserStatusUpdate(active=True), ADMIN)
    pm = db.tables["profiles"][1]
    assert out["is_active"] is True and pm["is_active"] is True
    assert pm["deactivated_by"] is None and pm["deactivation_reason"] is None and pm["deactivated_at"] is None
    assert db.bans == [("pm1", "none")] and out["still_assigned"] == []


def test_admin_cannot_deactivate_self_or_last_admin(monkeypatch):
    setup(monkeypatch, people())
    with pytest.raises(HTTPException) as own:
        admin.set_user_status("a1", admin.UserStatusUpdate(active=False), ADMIN)
    assert own.value.status_code == 400
    tables = people()
    tables["profiles"].append({"id": "a2", "full_name": "Admin 2", "role": "super_admin", "is_active": True, "is_approved": True})
    setup(monkeypatch, tables)
    # a2 deactivating a1 is allowed while a2 stays active ...
    admin.set_user_status("a1", admin.UserStatusUpdate(active=False), {"id": "a2", "role": "super_admin"})
    # ... but then a2 is the last active admin and cannot be deactivated by anyone.
    with pytest.raises(HTTPException) as last:
        admin.set_user_status("a2", admin.UserStatusUpdate(active=False), {"id": "a1", "role": "super_admin"})
    assert "active administrator" in last.value.detail


def test_only_admin_can_change_status(monkeypatch):
    setup(monkeypatch, people())
    with pytest.raises(HTTPException) as denied:
        admin.set_user_status("pm1", admin.UserStatusUpdate(active=False), {"id": "pm1", "role": "pm"})
    assert denied.value.status_code == 403


def test_unknown_user(monkeypatch):
    setup(monkeypatch, people())
    with pytest.raises(HTTPException) as missing:
        admin.set_user_status("nobody", admin.UserStatusUpdate(active=False), ADMIN)
    assert missing.value.status_code == 404


@pytest.mark.parametrize('role', ['super_admin', 'pm', 'site_manager', 'worker', 'client', 'supplier'])
def test_deactivated_account_cannot_use_the_api(monkeypatch, role):
    from fastapi.security import HTTPAuthorizationCredentials
    from core import security
    monkeypatch.setattr(security, '_fetch_auth_user', lambda token: SimpleNamespace(user=SimpleNamespace(id='u1', email='u1@example.invalid')))
    class Profile:
        def table(self, *_a): return self
        def select(self, *_a): return self
        def eq(self, *_a): return self
        def single(self): return self
        def execute(self): return SimpleNamespace(data={'role': role, 'is_approved': True, 'is_active': False})
    monkeypatch.setattr(security, 'client_for_token', lambda token: Profile())
    with pytest.raises(HTTPException) as caught:
        security.get_current_user(HTTPAuthorizationCredentials(scheme='Bearer', credentials='token'))
    assert caught.value.status_code == 403 and 'deactivated' in caught.value.detail


def test_banned_username_login_says_deactivated(monkeypatch):
    from api.routes import auth
    rows = SimpleNamespace(data=[{'user_id': 'u1'}])
    service = SimpleNamespace(
        table=lambda *_a: SimpleNamespace(select=lambda *_a: SimpleNamespace(eq=lambda *_a: SimpleNamespace(execute=lambda: rows))),
        auth=SimpleNamespace(admin=SimpleNamespace(get_user_by_id=lambda uid: SimpleNamespace(user=SimpleNamespace(email='u1@example.invalid')))))
    monkeypatch.setattr('core.database.get_service_client', lambda: service)
    def banned(*_a):
        raise Exception('User is banned')
    monkeypatch.setattr(auth, 'create_client', lambda *_a: SimpleNamespace(auth=SimpleNamespace(sign_in_with_password=banned)))
    with pytest.raises(HTTPException) as caught:
        auth.username_login(auth.UsernameLogin(username='worker4', password='secret123'))
    assert caught.value.status_code == 403 and 'deactivated' in caught.value.detail

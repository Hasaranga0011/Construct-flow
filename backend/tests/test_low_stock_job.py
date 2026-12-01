from types import SimpleNamespace
from api.routes import materials as routes


class Query:
    def __init__(self, db, name): self.db, self.name, self.filters = db, name, {}
    def select(self, *_): return self
    def eq(self, key, value): self.filters[key] = [value]; return self
    def in_(self, key, values): self.filters[key] = list(values); return self
    def execute(self):
        if self.name == "notifications":
            return SimpleNamespace(data=[{"id": "n", "event_key": k} for k in self.filters.get("event_key", []) if k in self.db.sent])
        if self.name == "projects":
            return SimpleNamespace(data=[p for p in self.db.projects if p["id"] in self.filters.get("id", [])])
        return SimpleNamespace(data=self.db.materials)


class DB:
    def __init__(self, materials, projects=()): self.materials, self.sent, self.projects = materials, set(), list(projects)
    def table(self, name): return Query(self, name)


def test_alerts_only_low_materials_using_real_columns(monkeypatch):
    sent = []
    monkeypatch.setattr(routes, "create_notifications", lambda rows: sent.extend(rows))
    db = DB([{"name": "Cement", "current_stock": 200, "minimum_threshold": 152},
             {"name": "Sand", "current_stock": 5, "minimum_threshold": 10}])
    assert routes.check_stock(db) == {"checked": 2, "alerts_sent": 1}
    assert "1 materials" in sent[0]["message"] and "Sand" in sent[0]["message"] and "Cement" not in sent[0]["message"]


def test_at_most_one_alert_per_day(monkeypatch):
    sent = []
    monkeypatch.setattr(routes, "create_notifications", lambda rows: sent.extend(rows))
    db = DB([{"name": "Sand", "current_stock": 0, "minimum_threshold": 10}])
    routes.check_stock(db)
    db.sent.add(sent[0]["event_key"])
    assert routes.check_stock(db)["alerts_sent"] == 0
    assert len(sent) == 1


def test_no_alert_when_all_stock_is_fine(monkeypatch):
    monkeypatch.setattr(routes, "create_notifications", lambda rows: (_ for _ in ()).throw(AssertionError("no alert expected")))
    assert routes.check_stock(DB([{"name": "Cement", "current_stock": 200, "minimum_threshold": 152}]))["alerts_sent"] == 0


def test_project_manager_gets_one_alert_for_own_project(monkeypatch):
    sent = []
    monkeypatch.setattr(routes, "create_notifications", lambda rows: sent.extend(rows))
    db = DB([{"name": "Sand", "current_stock": 2, "minimum_threshold": 10, "project_id": "p1"}],
            [{"id": "p1", "name": "Matara House", "pm_id": "pm-1"}])
    assert routes.check_stock(db)["alerts_sent"] == 2
    pm = next(n for n in sent if n["target_role"] == "pm")
    assert pm["target_user_id"] == "pm-1" and "Matara House" in pm["title"]
    db.sent.update(n["event_key"] for n in sent)
    assert routes.check_stock(db)["alerts_sent"] == 0

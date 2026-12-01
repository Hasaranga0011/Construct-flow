from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from api.routes import labour

SITES = {
    'new-site': {'id': 'new-site', 'project_id': 'new-project'},
    'old-site': {'id': 'old-site', 'project_id': 'old-project'},
    'other-new-site': {'id': 'other-new-site', 'project_id': 'new-project'},
}


class Query:
    def __init__(self, client, name):
        self.client, self.name, self.filters, self.payload = client, name, {}, None
    def select(self, columns): return self
    def eq(self, key, value): self.filters[key] = value; return self
    def order(self, key): return self
    def insert(self, payload): self.payload = payload; return self
    def execute(self):
        if self.payload is not None:
            self.client.writes.append(self.payload)
            return SimpleNamespace(data=[{'id': 'attendance', **self.payload}])
        if self.name == 'profiles':
            return SimpleNamespace(data=[{'id': 'profile', 'full_name': 'Worker1', 'role': 'worker'}])
        if self.name == 'workers':
            return SimpleNamespace(data=[{'id': 'worker-record', 'user_id': 'profile', 'site_id': self.client.worker_site}])
        if self.name == 'sites':
            if 'id' in self.filters:
                site = SITES.get(self.filters['id'])
                return SimpleNamespace(data=[site] if site else [])
            return SimpleNamespace(data=[{'id': 'new-site'}])
        if self.name == 'site_manager_sites':
            return SimpleNamespace(data=[{'project_id': 'new-project'}])
        if self.name == 'site_workers':
            return SimpleNamespace(data=[{'worker_id': 'profile'}] if self.client.assigned else [])
        if self.name == 'attendance':
            return SimpleNamespace(data=[])
        return SimpleNamespace(data=[])


class Client:
    def __init__(self, worker_site, assigned=True):
        self.worker_site, self.assigned, self.writes = worker_site, assigned, []
    def table(self, name): return Query(self, name)


USER = {'id': 'manager', 'role': 'site_manager', 'token': 'fixture'}


def scan(monkeypatch, client):
    monkeypatch.setattr(labour, 'client_for_token', lambda token: client)
    monkeypatch.setattr(labour, 'managed_project_ids', lambda supabase, user: {'new-project'})
    return labour.scan_qr_code(labour.ScanRequest(qr_code='qr', site_id='new-project'), USER)


def test_worker_moved_from_another_project_can_scan(monkeypatch):
    client = Client(worker_site='old-site')
    assert scan(monkeypatch, client)['action'] == 'check_in'
    assert client.writes[0]['site_id'] == 'new-site'


def test_other_site_of_same_project_is_still_blocked(monkeypatch):
    client = Client(worker_site='other-new-site')
    with pytest.raises(HTTPException) as error:
        scan(monkeypatch, client)
    assert error.value.status_code == 403
    assert client.writes == []


def test_stale_site_does_not_bypass_project_assignment(monkeypatch):
    client = Client(worker_site='old-site', assigned=False)
    with pytest.raises(HTTPException) as error:
        scan(monkeypatch, client)
    assert error.value.status_code == 403
    assert 'not assigned' in error.value.detail
    assert client.writes == []

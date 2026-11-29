from types import SimpleNamespace
from api.routes import purchase_orders as orders


class Query:
    def __init__(self, rows): self.rows, self.ids = rows, None
    def select(self, columns): return self
    def in_(self, key, values): self.ids = set(values); return self
    def execute(self): return SimpleNamespace(data=[r for r in self.rows if r['id'] in self.ids])


class Service:
    def table(self, name):
        assert name == 'materials'
        return Query([{'id': 'm1', 'name': 'Cement (OPC) 50 kg'}])


def test_orders_get_material_names(monkeypatch):
    monkeypatch.setattr(orders, 'get_service_client', lambda: Service())
    rows = orders.with_material_names([{'id': 'po', 'material_id': 'm1', 'items': '200.0 bag (Material ID: m1)'},
                                       {'id': 'po2', 'material_id': 'missing'}])
    assert rows[0]['material_name'] == 'Cement (OPC) 50 kg'
    assert 'material_name' not in rows[1]
    assert rows[0]['items'] == '200.0 bag (Material ID: m1)'  # stored text unchanged for duplicate-order checks


def test_material_lookup_failure_keeps_orders(monkeypatch):
    def broken(): raise RuntimeError('not configured')
    monkeypatch.setattr(orders, 'get_service_client', broken)
    rows = [{'id': 'po', 'material_id': 'm1'}]
    assert orders.with_material_names(rows) == rows

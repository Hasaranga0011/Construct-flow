"""Bottom-up estimate uses recorded PO prices and imported CIDA indices only when the evidence is sound."""
import datetime

import pytest

import services.historical_data_service as hds
from data_pipeline import model_engine

TODAY = datetime.date(2026, 12, 5)


def _rows(table_rows):
    def reader(table, columns):
        return list(table_rows.get(table, []))
    return reader


def test_classify_material_names():
    assert hds.classify_material("Cement (OPC 50kg bag)") == "cement"
    assert hds.classify_material("Steel Bars (12mm)") == "steel"
    assert hds.classify_material("River Sand") == "sand"
    assert hds.classify_material("Metal (20mm granite)") == "aggregate"
    assert hds.classify_material("Quarry Dust") is None
    assert hds.classify_material("Material") is None


def test_recent_price_needs_three_recent_records(monkeypatch):
    rows = [{"material": "Cement", "unit": "bags", "unit_price": p, "order_date": "2026-11-20"} for p in (2400, 2500)]
    monkeypatch.setattr(hds, "_read_rows", _rows({"material_prices": rows}))
    assert hds.get_recent_material_price("cement", 2350, today=TODAY) is None
    rows.append({"material": "Cement 50kg", "unit": "Bag", "unit_price": 2600, "order_date": "2026-10-01"})
    rows.append({"material": "Cement", "unit": "bags", "unit_price": 9000, "order_date": "2025-01-01"})  # too old
    got = hds.get_recent_material_price("cement", 2350, today=TODAY)
    assert got == {"price": 2500.0, "records": 3}


def test_recent_price_converts_units_and_rejects_implausible(monkeypatch):
    rows = [{"material": "River Sand", "unit": "Cu.m", "unit_price": 9000, "order_date": "2026-11-01"}] * 3
    monkeypatch.setattr(hds, "_read_rows", _rows({"material_prices": rows}))
    assert hds.get_recent_material_price("sand", 24000, today=TODAY)["price"] == pytest.approx(9000 * 2.832)
    bad = [{"material": "Cement", "unit": "bags", "unit_price": 20, "order_date": "2026-11-01"}] * 3
    monkeypatch.setattr(hds, "_read_rows", _rows({"material_prices": bad}))
    assert hds.get_recent_material_price("cement", 2350, today=TODAY) is None


def test_escalation_uses_imported_index_only_with_both_years(monkeypatch):
    monkeypatch.setattr(hds, "_read_rows", _rows({"price_indices": [
        {"material_group": "Overall", "month": "2026-01", "index_value": 520},
        {"material_group": "Overall", "month": "2026-02", "index_value": 540},
    ]}))
    factor, source = hds.get_escalation_factor(2026)
    assert source == "built-in price index" and factor == pytest.approx(255.0 / 246.0)
    monkeypatch.setattr(hds, "_read_rows", _rows({"price_indices": [
        {"material_group": "Overall", "month": "2025-06", "index_value": 500},
        {"material_group": "Overall", "month": "2026-01", "index_value": 520},
        {"material_group": "Overall", "month": "2026-02", "index_value": 540},
    ]}))
    factor, source = hds.get_escalation_factor(2026)
    assert factor == pytest.approx(530 / 500) and "imported CIDA index" in source


def test_bottom_up_switches_to_recorded_prices(monkeypatch):
    monkeypatch.setattr(model_engine, "get_escalation_factor", lambda year: (1.0, "built-in price index"))
    monkeypatch.setattr(model_engine, "get_recent_material_price", lambda key, default: None)
    base = model_engine.compute_hybrid_bottom_up(1000, 1, "Residential House", "Standard", "Matara")
    assert base["price_sources"]["cement"] == "default assumption"
    assert base["unit_prices_lkr"]["cement"] == pytest.approx(2350 * 1.05)

    monkeypatch.setattr(model_engine, "get_recent_material_price",
                        lambda key, default: {"price": 3000.0, "records": 4} if key == "cement" else None)
    live = model_engine.compute_hybrid_bottom_up(1000, 1, "Residential House", "Standard", "Matara")
    assert live["unit_prices_lkr"]["cement"] == 3000.0
    assert "median of 4" in live["price_sources"]["cement"]
    assert live["bottom_up_total_lkr"] > base["bottom_up_total_lkr"]

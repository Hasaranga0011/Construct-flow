from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import pytest
from pydantic import ValidationError
from api.routes import purchase_orders as orders

TODAY = datetime.now(ZoneInfo('Asia/Colombo')).date()


def order(day):
    return orders.PurchaseOrderCreate(supplier_id='supplier', supplier_name='Supplier', material_id='material',
                                      project_id='project', quantity_ordered=1, unit_price=1, expected_date=day.isoformat(), unit='bag')


def test_past_expected_delivery_date_is_rejected():
    with pytest.raises(ValidationError) as error:
        order(TODAY - timedelta(days=1))
    assert 'cannot be in the past' in str(error.value)


@pytest.mark.parametrize('days', [0, 7])
def test_today_or_future_expected_delivery_date_is_allowed(days):
    assert order(TODAY + timedelta(days=days)).expected_date == TODAY + timedelta(days=days)


def test_supplier_cannot_suggest_past_delivery_date():
    with pytest.raises(ValidationError):
        orders.PurchaseOrderSuggest(suggested_quantity=1, suggested_date=(TODAY - timedelta(days=1)).isoformat())
    assert orders.PurchaseOrderSuggest(suggested_quantity=1, suggested_date=TODAY.isoformat()).suggested_date == TODAY

"""BOQ vs AI estimate: floor area and floors come from the project, never from a hidden default."""
import pytest
from pydantic import ValidationError

from api.routes.ai import CompareBOQRequest, compare_boq_with_ai


def test_floor_area_and_floors_are_required():
    with pytest.raises(ValidationError):
        CompareBOQRequest(boq_total=18_000_000)
    with pytest.raises(ValidationError):
        CompareBOQRequest(boq_total=18_000_000, square_footage=1400)
    with pytest.raises(ValidationError):
        CompareBOQRequest(boq_total=18_000_000, num_floors=1)


def test_unrealistic_inputs_are_rejected():
    with pytest.raises(ValidationError):
        CompareBOQRequest(boq_total=18_000_000, square_footage=10, num_floors=1)
    with pytest.raises(ValidationError):
        CompareBOQRequest(boq_total=18_000_000, square_footage=1400, num_floors=0)


def test_result_states_the_inputs_it_used():
    result = compare_boq_with_ai(CompareBOQRequest(boq_total=18_131_000, square_footage=1400, num_floors=1, district="Karapitiya, Galle"))
    assert result["square_footage_used"] == 1400
    assert result["num_floors_used"] == 1
    assert result["district_used"] == "Galle"
    assert result["status"] in {"Aligned", "Under-Budget Risk", "Over-Budget"}

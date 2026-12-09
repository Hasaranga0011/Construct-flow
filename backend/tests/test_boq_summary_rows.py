import pandas as pd
import pytest
from core.boq_parser import parse_boq_dataframe

COLUMNS = ["Activity ID", "Activity Name", "Phase / Milestone", "Unit", "Required Qty", "Unit Rate (LKR)", "Total Cost (LKR)"]


def frame(*rows):
    return pd.DataFrame([list(r) for r in rows], columns=COLUMNS)


def test_total_rows_labelled_in_the_rate_column_are_read_as_summaries():
    # As in the filled template: GRAND TOTAL, contingency and budget sit in the Unit Rate column.
    df = frame(
        ("BOQ-001", "Site clearance", "Preliminaries", "m2", 250, 450, 112500),
        ("BOQ-002", "Excavation", "Substructure", "m3", 35, 4500, 157500),
        (None, None, None, None, None, "GRAND TOTAL", 270000),
        (None, None, None, None, None, "Contingency (10%)", 27000),
        (None, None, None, None, None, "Indicative Project Budget", 297000),
    )
    result = parse_boq_dataframe(df)
    assert result["items_count"] == 2 and result["total_budget"] == 270000
    assert result["checks"]["declared_total"] == 270000 and result["checks"]["passed"] is True


def test_wrong_grand_total_in_the_rate_column_is_still_caught():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 250, 450, 112500),
               (None, None, None, None, None, "GRAND TOTAL", 150000))
    checks = parse_boq_dataframe(df)["checks"]
    assert checks["total_matches"] is False and checks["declared_total"] == 150000


def test_note_rows_without_an_activity_are_skipped():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 250, 450, 112500),
               (None, None, None, None, "see drawing A-101", "rates exclude VAT notes", None))
    assert parse_boq_dataframe(df)["items_count"] == 1


def test_text_in_a_number_cell_of_a_real_activity_is_still_rejected():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", "two hundred", 450, None))
    with pytest.raises(ValueError, match="invalid numeric value"):
        parse_boq_dataframe(df)

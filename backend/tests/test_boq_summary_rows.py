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


def test_contingency_is_a_reserve_on_top_of_the_measured_works():
    df = frame(
        ("BOQ-001", "Site clearance", "Preliminaries", "m2", 250, 450, 112500),
        ("BOQ-002", "Excavation", "Substructure", "m3", 35, 4500, 157500),
        (None, None, None, None, None, "GRAND TOTAL", 270000),
        (None, None, None, None, None, "Contingency (10%)", 27000),
        (None, None, None, None, None, "Indicative Project Budget", 297000),
    )
    result = parse_boq_dataframe(df)
    assert result["total_budget"] == 270000            # BOQ baseline = sum of lines
    assert result["contingency"] == {"percent": 10.0, "amount": 27000.0, "source": "file"}
    assert result["project_budget"] == 297000
    assert sum(m["allocated_budget"] for m in result["milestones"]) == 270000  # never spread over stages
    assert result["checks"]["budget_matches"] is True and result["checks"]["passed"] is True


def test_contingency_given_only_as_a_percentage_in_its_label():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 100, 1000, 100000),
               (None, None, None, None, None, "Contingency 5%", None))
    result = parse_boq_dataframe(df)
    assert result["contingency"]["amount"] == 5000 and result["project_budget"] == 105000


def test_wrong_project_budget_line_is_flagged():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 100, 1000, 100000),
               (None, None, None, None, None, "Contingency (10%)", 10000),
               (None, None, None, None, None, "Project Budget", 125000))
    checks = parse_boq_dataframe(df)["checks"]
    assert checks["budget_matches"] is False and checks["passed"] is False and checks["declared_budget"] == 125000


def test_no_contingency_row_means_budget_equals_works():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 100, 1000, 100000))
    result = parse_boq_dataframe(df)
    assert result["contingency"]["source"] == "none" and result["project_budget"] == 100000


def test_unreasonable_contingency_is_refused():
    df = frame(("BOQ-001", "Site clearance", "Preliminaries", "m2", 100, 1000, 100000),
               (None, None, None, None, None, "Contingency", 80000))
    with pytest.raises(ValueError, match="more than 50%"):
        parse_boq_dataframe(df)


def test_blank_template_has_the_summary_rows_and_reads_back():
    import io
    import openpyxl
    from core.boq_parser import generate_blank_boq_xlsx, parse_boq_file
    wb = openpyxl.load_workbook(io.BytesIO(generate_blank_boq_xlsx()))
    ws = wb["BOQ_Template"]
    assert [ws.cell(row=r, column=9).value for r in (29, 30, 31)] == ["GRAND TOTAL (measured works)", "Contingency", "Project Budget (works + contingency)"]
    ws.cell(4, 1, "A1"); ws.cell(4, 2, "Site clearance"); ws.cell(4, 3, "Preliminaries"); ws.cell(4, 7, "m2")
    ws.cell(4, 8, 250); ws.cell(4, 9, 450); ws.cell(4, 10, 112500)
    for r in range(5, 29):
        ws.cell(r, 10, None)
    ws.cell(29, 10, 112500); ws.cell(30, 10, 11250); ws.cell(31, 10, 123750)  # values Excel would calculate
    out = io.BytesIO(); wb.save(out)
    result = parse_boq_file(out.getvalue(), "filled.xlsx")
    assert result["items_count"] == 1 and result["project_budget"] == 123750 and result["checks"]["passed"] is True


def galle_layout(grand_total=None):
    # Sub Total / Contingency 5% / Grand Total in the rate column, with notes in column A on the same rows.
    works, contingency = 520000 + 988000, 75400
    return frame(
        ("C-01", "RCC columns", "Phase 3 - Superstructure", "m3", 5, 104000, 520000),
        ("C-02", "Block walls", "Phase 3 - Superstructure", "m2", 260, 3800, 988000),
        (None, None, None, None, None, None, None),
        ("Sample: single-storey house, Galle district.", None, None, None, None, "Sub Total (LKR)", works),
        ("Rates are approximate composite rates, Dec 2026.", None, None, None, None, "Contingency 5% (LKR)", contingency),
        ("Contingency 5% is an assumption - change the 0.05 in J31 if needed.", None, None, None, None, "Grand Total (LKR)",
         works + contingency if grand_total is None else grand_total),
    )


def test_sub_total_then_contingency_then_grand_total_with_notes_in_column_a():
    result = parse_boq_dataframe(galle_layout())
    assert result["items_count"] == 2 and result["total_budget"] == 1508000
    assert result["contingency"] == {"percent": 5.0, "amount": 75400.0, "source": "file"}
    assert result["project_budget"] == 1583400
    checks = result["checks"]
    assert checks["declared_total"] == 1508000 and checks["declared_budget"] == 1583400 and checks["passed"] is True


def test_wrong_grand_total_below_the_contingency_is_flagged_as_a_budget_mismatch():
    checks = parse_boq_dataframe(galle_layout(grand_total=1700000))["checks"]
    assert checks["total_matches"] is True and checks["budget_matches"] is False and checks["passed"] is False

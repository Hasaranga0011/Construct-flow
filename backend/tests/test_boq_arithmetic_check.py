"""BOQ upload check: quantity x rate, missing amounts and the file's own grand total."""
import pandas as pd

from core.boq_parser import parse_boq_dataframe, parse_boq_file
from core.project_boq import normalize_boq


def frame(rows):
    return pd.DataFrame(rows, columns=["Item No", "Description", "Unit", "Qty", "Rate", "Amount"])


def test_correct_boq_passes():
    result = parse_boq_dataframe(frame([
        ["1", "Site clearing", "sqm", 100, 150, 15000],
        ["2", "Excavation for foundation", "cum", 20, 2500, 50000],
        ["", "GRAND TOTAL", "", "", "", 65000],
    ]))
    checks = result["checks"]
    assert checks["passed"] is True
    assert checks["arithmetic_issue_count"] == 0
    assert checks["declared_total"] == 65000
    assert checks["computed_total"] == 65000
    assert checks["total_matches"] is True


def test_wrong_line_amount_is_reported():
    result = parse_boq_dataframe(frame([
        ["1", "Site clearing", "sqm", 100, 150, 15000],
        ["2", "Excavation for foundation", "cum", 20, 2500, 60000],  # should be 50,000
    ]))
    checks = result["checks"]
    assert checks["passed"] is False
    assert checks["arithmetic_issue_count"] == 1
    issue = checks["arithmetic_issues"][0]
    assert issue["item"] == "Excavation for foundation"
    assert issue["expected_amount"] == 50000
    assert issue["difference"] == 10000


def test_rounding_within_one_percent_is_accepted():
    result = parse_boq_dataframe(frame([["1", "Brick work", "sqm", 33.33, 3000, 100000]]))
    assert result["checks"]["arithmetic_issue_count"] == 0


def test_grand_total_mismatch_is_reported_and_subtotals_ignored():
    result = parse_boq_dataframe(frame([
        ["1", "Site clearing", "sqm", 100, 150, 15000],
        ["", "Sub total - site work", "", "", "", 15000],
        ["2", "Roof sheets", "sqm", 10, 2000, 20000],
        ["", "Total project cost", "", "", "", 40000],
    ]))
    checks = result["checks"]
    assert checks["declared_total"] == 40000
    assert checks["computed_total"] == 35000
    assert checks["total_difference"] == -5000
    assert checks["total_matches"] is False
    assert checks["passed"] is False


def test_line_without_amount_is_reported():
    result = parse_boq_dataframe(frame([
        ["1", "Site clearing", "sqm", 100, 150, 15000],
        ["2", "Waterproofing", "sqm", 40, "", ""],
    ]))
    checks = result["checks"]
    assert checks["zero_amount_items"] == ["Waterproofing"]
    assert checks["passed"] is False


def test_file_without_grand_total_still_checks_lines():
    result = parse_boq_dataframe(frame([["1", "Site clearing", "sqm", 100, 150, 15000]]))
    assert result["checks"]["declared_total"] is None
    assert result["checks"]["passed"] is True


def test_csv_upload_carries_checks_and_survives_normalize():
    csv = b"Item No,Description,Unit,Qty,Rate,Amount\n1,Site clearing,sqm,100,150,15000\n,Grand Total,,,,15000\n"
    result = parse_boq_file(csv, "boq.csv")
    assert result["checks"]["passed"] is True
    saved = normalize_boq(result)
    assert saved["checks"]["declared_total"] == 15000
    assert saved["total_budget"] == 15000

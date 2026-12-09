from core.project_status import canonical_project_status, is_live_status


def test_every_spelling_maps_to_one_status():
    cases = {"active": "In Progress", "In Progress": "In Progress", "in_progress": "In Progress", "planning": "Planning",
             "on_hold": "On Hold", "On Hold": "On Hold", "completed": "Completed", "done": "Completed",
             "canceled": "Cancelled", "archived": "Archived", "  Archived ": "Archived"}
    for raw, expected in cases.items():
        assert canonical_project_status(raw) == expected


def test_live_statuses():
    assert all(is_live_status(s) for s in ["Planning", "active", "On Hold"])
    assert not any(is_live_status(s) for s in ["completed", "Cancelled", "archived"])

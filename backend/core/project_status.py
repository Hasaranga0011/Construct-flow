"""One meaning for project statuses (mirrors public.cf_project_status in the database)."""
import re

PROJECT_STATUSES = ("Planning", "In Progress", "On Hold", "Completed", "Cancelled", "Archived")
CLOSED_STATUSES = {"Completed", "Cancelled", "Archived"}
_ALIASES = {
    "active": "In Progress", "in progress": "In Progress", "planning": "Planning",
    "completed": "Completed", "done": "Completed", "on hold": "On Hold",
    "cancelled": "Cancelled", "canceled": "Cancelled", "archived": "Archived",
}


def canonical_project_status(value):
    """'active', 'in_progress', 'On Hold', 'on_hold' -> the one stored spelling; unknown text is returned trimmed."""
    text = str(value or "").strip()
    key = re.sub(r"\s+", " ", text.replace("_", " ")).lower()
    return _ALIASES.get(key, text)


def is_live_status(value) -> bool:
    return canonical_project_status(value) not in CLOSED_STATUSES

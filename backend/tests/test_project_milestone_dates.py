import pytest
from pydantic import ValidationError
from api.models import ProjectCreate

BASE = dict(name="Galle Demo House", location="Galle", start_date="2026-12-09", end_date="2027-05-27")


def test_milestones_inside_the_project_dates_are_accepted():
    project = ProjectCreate(**BASE, milestones=[{"title": "Foundation", "due_date": "2027-01-10"}, {"title": "Handover", "due_date": "2027-05-27"}])
    assert len(project.milestones) == 2


def test_end_date_before_the_last_milestone_is_refused():
    with pytest.raises(ValidationError, match="Handover is due 2027-05-27, outside the project dates"):
        ProjectCreate(**{**BASE, "end_date": "2027-04-30"}, milestones=[{"title": "Handover", "due_date": "2027-05-27"}])


def test_milestone_before_the_start_is_refused():
    with pytest.raises(ValidationError, match="outside the project dates"):
        ProjectCreate(**BASE, milestones=[{"title": "Site preparation", "due_date": "2026-12-01"}])

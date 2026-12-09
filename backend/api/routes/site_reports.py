import logging as _logging
from fastapi import APIRouter, HTTPException, Depends
from typing import List, Optional
from pydantic import BaseModel, Field, field_validator
from core.notification_helper import create_notifications, create_notification
from core.database import client_for_token
from core.security import get_current_user
from datetime import date as Date, datetime, timezone
from zoneinfo import ZoneInfo

router = APIRouter(
    prefix="/site-reports",
    tags=["Site Reports"]
)


class MaterialUsed(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    qty: float = Field(gt=0, allow_inf_nan=False)
    unit: Optional[str] = None
    # Set when the material was picked from project stock; that quantity is deducted from stock.
    material_id: Optional[str] = Field(default=None, max_length=64)


class MilestoneProgress(BaseModel):
    milestone_id: str = Field(min_length=1, max_length=64)
    # Whole percent reached by the end of the report day; the database checks it only moves forward.
    completion_percentage: int = Field(ge=0, le=100)


class SiteReportCreate(BaseModel):
    project_id: str
    site_id: Optional[str] = None
    date: str                              # YYYY-MM-DD
    work_completed: str
    workers_present_count: Optional[int] = Field(default=None, ge=0)
    materials_used: Optional[List[MaterialUsed]] = None
    photos: Optional[List[str]] = None    # Cloudinary URLs
    blockers: Optional[str] = None
    milestone_progress: Optional[List[MilestoneProgress]] = Field(default=None, max_length=50)

    @field_validator("milestone_progress")
    @classmethod
    def unique_milestones(cls, value):
        ids = [m.milestone_id for m in value or []]
        if len(ids) != len(set(ids)):
            raise ValueError("Each milestone can be updated only once in a report")
        return value

    @field_validator("date")
    @classmethod
    def valid_date(cls, value):
        if Date.fromisoformat(value).isoformat() != value:
            raise ValueError("Date must use YYYY-MM-DD")
        # A daily report describes work already done, so it cannot be dated after today (Sri Lanka time).
        if Date.fromisoformat(value) > datetime.now(ZoneInfo("Asia/Colombo")).date():
            raise ValueError("Report date cannot be in the future")
        return value

    @field_validator("work_completed")
    @classmethod
    def nonempty_work(cls, value):
        if not value.strip():
            raise ValueError("Work completed is required")
        return value.strip()



def project_start_date(supabase, project_id):
    """Project start date as YYYY-MM-DD, or None if it cannot be read."""
    try:
        rows = supabase.table("projects").select("start_date").eq("id", project_id).execute().data or []
    except Exception:
        return None
    return str(rows[0]["start_date"])[:10] if rows and rows[0].get("start_date") else None


@router.post("/")
def create_site_report(payload: SiteReportCreate, current_user: dict = Depends(get_current_user)):
    """Submit a daily site report. Only site managers assigned to the project may do this."""
    if current_user["role"] not in {"site_manager", "super_admin"}:
        raise HTTPException(status_code=403, detail="Only site managers can submit site reports")

    supabase = client_for_token(current_user["token"])

    project_start = project_start_date(supabase, payload.project_id)
    if project_start and payload.date < project_start:
        raise HTTPException(status_code=422, detail=f"Report date cannot be before the project start date ({project_start}).")

    # Verify the site manager is actually assigned to this project.
    if current_user["role"] == "site_manager":
        assignment = supabase.table("site_manager_sites") \
            .select("id") \
            .eq("site_manager_id", current_user["id"]) \
            .eq("project_id", payload.project_id) \
            .execute()
        if not assignment.data:
            raise HTTPException(status_code=403, detail="You are not assigned to this project")

    actual_site_id = None
    if payload.site_id:
        sms = supabase.table("site_manager_sites").select("id, project_id, site_manager_id").eq("id", payload.site_id).execute()
        if sms.data:
            assignment_data = sms.data[0]
            if assignment_data.get("project_id") != payload.project_id or (
                current_user["role"] == "site_manager" and assignment_data.get("site_manager_id") != current_user["id"]
            ):
                raise HTTPException(status_code=403, detail="Site assignment does not match this report")
        else:
            phys = supabase.table("sites").select("id, project_id").eq("id", payload.site_id).execute()
            if phys.data:
                if phys.data[0].get("project_id") != payload.project_id:
                    raise HTTPException(status_code=403, detail="Site does not match this project")
                actual_site_id = phys.data[0]["id"]
            else:
                raise HTTPException(status_code=403, detail="Site assignment does not match this report")

    if not actual_site_id:
        try:
            project_sites = supabase.table("sites").select("id").eq("project_id", payload.project_id).order("id").execute()
            if project_sites.data:
                actual_site_id = project_sites.data[0]["id"]
        except Exception:
            pass

    try:
        report_data = {
            "project_id": payload.project_id,
            "site_id": actual_site_id,
            "site_manager_id": current_user["id"],
            "date": payload.date,
            "work_completed": payload.work_completed,
            "workers_present_count": payload.workers_present_count,
            "materials_used": [m.model_dump() for m in payload.materials_used] if payload.materials_used else None,
            "photos": payload.photos or [],
            "blockers": payload.blockers,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }

        # Materials in a report are stock used on site, so each one must be picked from the project's stock
        # (it is checked and deducted). Small items bought with cash belong in project expenses instead.
        if any(not (m.material_id or "").strip() for m in (payload.materials_used or [])):
            raise HTTPException(
                status_code=422,
                detail="Select each material used from this project's stock. Materials not in stock must be ordered and received first; small cash purchases go in project expenses.",
            )
        uses_stock = any(m.material_id for m in (payload.materials_used or []))
        progress = [m.model_dump() for m in payload.milestone_progress or []]
        if progress:
            report_data["milestone_progress"] = progress
        if uses_stock or progress:
            # Saves the report, deducts the used stock and moves milestone progress together, or none of them.
            saved = supabase.rpc("submit_site_report_with_usage", {"p_report": report_data}).execute().data
            report = saved[0] if isinstance(saved, list) and saved else saved
            if not report:
                raise HTTPException(status_code=400, detail="Failed to create site report")
            if progress and "milestone_progress" not in report:
                _logging.getLogger(__name__).error("Site report saved but milestone progress ignored: run migration 20261209_site_report_milestone_progress.sql")
            try:
                # New usage changes the average daily usage, so refresh this project's reorder points.
                supabase.rpc("recalculate_reorder_points", {"p_project_id": payload.project_id}).execute()
            except Exception:
                _logging.getLogger(__name__).warning("Reorder point refresh skipped after site report", exc_info=True)
        else:
            res = supabase.table("site_reports").insert(report_data).execute()
            if not res.data:
                raise HTTPException(status_code=400, detail="Failed to create site report")
            report = res.data[0]

        # Notify PM and client about the new report.
        try:
            proj = supabase.table("projects").select("pm_id, client_id, name").eq("id", payload.project_id).execute()
            if proj.data:
                project = proj.data[0]
                project_name = project.get("name", "your project")
                moved = (report.get("milestone_progress") or []) if isinstance(report, dict) else []
                progress_note = ""
                if moved:
                    progress_note = " Progress: " + "; ".join(
                        f"{m.get('title') or 'Milestone'} {float(m.get('from') or 0):g}% → {float(m.get('to') or 0):g}%" + (" (completed)" if m.get("completed") else "")
                        for m in moved) + "."
                notifications_to_add = []
                if project.get("pm_id"):
                    notifications_to_add.append({
                        "user_id": current_user["id"],
                        "project_id": payload.project_id,
                        "target_user_id": project["pm_id"],
                        "target_role": "pm",
                        "title": "New Site Report",
                        "message": f"A new daily site report has been submitted for '{project_name}' on {payload.date}.{progress_note}",
                        "type": "general",
                        "is_read": False,
                    })
                if project.get("client_id"):
                    notifications_to_add.append({
                        "user_id": current_user["id"],
                        "project_id": payload.project_id,
                        "target_user_id": project["client_id"],
                        "target_role": "client",
                        "title": "Site Update Available",
                        "message": f"Your site manager has submitted a progress report for '{project_name}' on {payload.date}.{progress_note}",
                        "type": "general",
                        "is_read": False,
                    })
                if notifications_to_add:
                    create_notifications(notifications_to_add, workflow=True)
        except Exception:
            import logging
            logging.exception("Site report notification failed")

        return report
    except HTTPException:
        raise
    except Exception as e:
        err_msg = str(getattr(e, "message", None) or e)
        code = str(getattr(e, "code", "") or "")
        if "site_reports_unique_day" in err_msg or "23505" in err_msg or code == "23505":
            raise HTTPException(status_code=409, detail="A report has already been submitted for this project today.")
        if code == "P0001":
            raise HTTPException(status_code=422, detail=err_msg)
        if code == "42501":
            raise HTTPException(status_code=403, detail=err_msg)
        if code == "PGRST202" or "submit_site_report_with_usage" in err_msg:
            raise HTTPException(status_code=503, detail="Site reports need the latest database update (20261209_site_report_milestone_progress.sql).")
        raise HTTPException(status_code=500, detail=err_msg)


@router.get("/{project_id}")
def get_site_reports(project_id: str, current_user: dict = Depends(get_current_user)):
    """Get all site reports for a project. PM, admin, client, and assigned site managers can view."""
    supabase = client_for_token(current_user["token"])

    role = current_user["role"]
    uid = current_user["id"]

    # Verify access based on role.
    if role == "client":
        proj = supabase.table("projects").select("client_id").eq("id", project_id).execute()
        if not proj.data or proj.data[0].get("client_id") != uid:
            raise HTTPException(status_code=403, detail="Access denied")
    elif role == "pm":
        proj = supabase.table("projects").select("pm_id").eq("id", project_id).execute()
        if not proj.data or proj.data[0].get("pm_id") != uid:
            raise HTTPException(status_code=403, detail="Access denied")
    elif role == "site_manager":
        assignment = supabase.table("site_manager_sites") \
            .select("id") \
            .eq("site_manager_id", uid) \
            .eq("project_id", project_id) \
            .execute()
        if not assignment.data:
            raise HTTPException(status_code=403, detail="Not assigned to this project")
    elif role != "super_admin":
        raise HTTPException(status_code=403, detail="Access denied")

    base = "*, site_manager:profiles!site_manager_id(full_name, avatar_url)"
    with_history = base + ", amendments:site_report_amendments(id, reason, amended_by_role, amended_at, before_data, after_data, amender:profiles!amended_by(full_name))"
    try:
        try:
            res = supabase.table("site_reports").select(with_history).eq("project_id", project_id).order("date", desc=True).execute()
        except Exception:
            # Before the amendments migration is applied, reports load without their correction history.
            res = supabase.table("site_reports").select(base).eq("project_id", project_id).order("date", desc=True).execute()
        return res.data or []
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class SiteReportAmend(BaseModel):
    """Correction of a submitted report's text. Materials and milestone progress are corrected at their source."""
    work_completed: str = Field(min_length=3, max_length=5000)
    workers_present_count: Optional[int] = Field(default=None, ge=0, le=1000)
    blockers: Optional[str] = Field(default=None, max_length=2000)
    reason: str = Field(min_length=5, max_length=500)

    @field_validator("work_completed", "reason")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 3:
            raise ValueError("must not be blank")
        return value


@router.patch("/{report_id}")
def amend_site_report(report_id: str, payload: SiteReportAmend, current_user: dict = Depends(get_current_user)):
    """Correct a submitted report. The old and new text, the reason and who changed it are kept."""
    if current_user["role"] not in {"super_admin", "pm", "site_manager"}:
        raise HTTPException(status_code=403, detail="Only the site manager, the project manager or an admin can correct a report")
    supabase = client_for_token(current_user["token"])
    try:
        return supabase.rpc("amend_site_report", {
            "p_report_id": report_id,
            "p_work_completed": payload.work_completed,
            "p_workers_present_count": payload.workers_present_count,
            "p_blockers": payload.blockers,
            "p_reason": payload.reason,
        }).execute().data
    except Exception as exc:
        code = str(getattr(exc, "code", ""))
        message = str(getattr(exc, "message", None) or exc)
        if code == "P0002":
            raise HTTPException(status_code=404, detail="Report not found") from exc
        if code == "42501":
            raise HTTPException(status_code=403, detail=message) from exc
        if code == "P0001":
            raise HTTPException(status_code=422, detail=message) from exc
        if code == "PGRST202" or "amend_site_report" in message:
            raise HTTPException(status_code=503, detail="Report corrections need the latest database update (20261217_site_report_amendments.sql).") from exc
        raise HTTPException(status_code=503, detail="Unable to correct the report. Please retry.") from exc

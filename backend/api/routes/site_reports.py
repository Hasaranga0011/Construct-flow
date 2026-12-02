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


class SiteReportCreate(BaseModel):
    project_id: str
    site_id: Optional[str] = None
    date: str                              # YYYY-MM-DD
    work_completed: str
    workers_present_count: Optional[int] = Field(default=None, ge=0)
    materials_used: Optional[List[MaterialUsed]] = None
    photos: Optional[List[str]] = None    # Cloudinary URLs
    blockers: Optional[str] = None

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

        uses_stock = any(m.material_id for m in (payload.materials_used or []))
        if uses_stock:
            # Saves the report and deducts the used stock together, or neither.
            saved = supabase.rpc("submit_site_report_with_usage", {"p_report": report_data}).execute().data
            report = saved[0] if isinstance(saved, list) and saved else saved
            if not report:
                raise HTTPException(status_code=400, detail="Failed to create site report")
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
                notifications_to_add = []
                if project.get("pm_id"):
                    notifications_to_add.append({
                        "user_id": current_user["id"],
                        "project_id": payload.project_id,
                        "target_user_id": project["pm_id"],
                        "target_role": "pm",
                        "title": "New Site Report",
                        "message": f"A new daily site report has been submitted for '{project_name}' on {payload.date}.",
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
                        "message": f"Your site manager has submitted a progress report for '{project_name}' on {payload.date}.",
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
            raise HTTPException(status_code=503, detail="Stock usage needs the latest database update (20261201_site_report_stock_usage.sql).")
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

    try:
        res = supabase.table("site_reports") \
            .select("""
                id, project_id, site_id, site_manager_id, date,
                work_completed, workers_present_count, materials_used,
                photos, blockers, created_at,
                site_manager:profiles!site_manager_id(full_name, avatar_url)
            """) \
            .eq("project_id", project_id) \
            .order("date", desc=True) \
            .execute()
        return res.data or []
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

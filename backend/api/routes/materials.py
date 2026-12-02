from fastapi import APIRouter, HTTPException, Query, Request, Depends
from typing import List, Optional
from pydantic import BaseModel, Field, field_validator
from ..models import MaterialCreate, MaterialResponse
from core.notification_helper import create_notifications, create_notification
from core.database import get_auth_client, client_for_token
from core.security import get_current_user, require_manager_or_admin
from core.access import require_project_member

router = APIRouter(
    prefix="/materials",
    tags=["Materials"]
)

@router.get("/", response_model=List[MaterialResponse])
def get_materials(
    request: Request,
    project_id: Optional[str] = Query(None, description="Filter by project ID"),
    current_user: dict = Depends(get_current_user),
):
    if current_user.get("role") not in {"super_admin", "admin", "pm", "site_manager", "supplier"}:
        raise HTTPException(status_code=403, detail="Not enough privileges to view materials")
    try:
        query = get_auth_client(request).table("materials").select("*")
        if project_id:
            query = query.eq("project_id", project_id)
            
        response = query.execute()
        return response.data or []
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail="Failed to fetch materials")

@router.post("/", response_model=MaterialResponse)
def create_material(material: MaterialCreate, request: Request, current_user: dict = Depends(require_manager_or_admin)):
    try:
        db = get_auth_client(request)
        if material.project_id:
            require_project_member(db, material.project_id, current_user)
        payload = material.model_dump(exclude_none=True)
        response = db.table("materials").insert(payload).execute()
        
        if not response.data:
            raise HTTPException(status_code=400, detail="Failed to add material")
            
        return response.data[0]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail="Failed to add material")

class MaterialCatalogItem(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    unit: str = Field(default="Units", min_length=1, max_length=50)
    category: str = Field(default="General", min_length=1, max_length=80)
    reference_price: float = Field(default=0.0, ge=0, allow_inf_nan=False)

    @field_validator("name", "unit", "category")
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError("Name, unit and category cannot be blank")
        return value.strip()

@router.get("/catalog")
def get_material_catalog(request: Request):
    """
    Returns the global material catalog.
    If material_catalog table exists, returns from it; otherwise builds dynamically
    from distinct rows in materials table to ensure non-breaking backwards compatibility.
    """
    supabase = get_auth_client(request)
    try:
        res = supabase.table("material_catalog").select("*").order("name").execute()
        if res.data:
            return res.data
    except Exception:
        pass

    # Fallback: distinct materials from project stock table
    try:
        res = supabase.table("materials").select("id, name, unit, category, unit_price").order("name").execute()
        items = {}
        for row in res.data:
            key = (row.get("name", "").strip(), (row.get("unit") or "Units").strip())
            if not key[0]:
                continue
            if key not in items:
                items[key] = {
                    "id": row.get("id"),
                    "name": key[0],
                    "unit": key[1],
                    "category": row.get("category") or "General",
                    "reference_price": row.get("unit_price") or 0.0,
                }
        return list(items.values())
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/catalog")
def create_catalog_material(item: MaterialCatalogItem, request: Request, current_user: dict = Depends(require_manager_or_admin)):
    """
    Creates a new material in the catalog (Admin & PM only).
    """
    supabase = get_auth_client(request)
    try:
        # Check if table exists
        insert_data = {
            "name": item.name.strip(),
            "unit": item.unit.strip(),
            "category": item.category.strip(),
            "reference_price": item.reference_price,
        }
        res = supabase.table("material_catalog").insert(insert_data).execute()
        if res.data:
            return res.data[0]
    except Exception:
        # Fallback to inserting in materials table with empty project_id or dummy
        pass

    try:
        # Fallback: create in materials table
        res = supabase.table("materials").insert({
            "name": item.name.strip(),
            "unit": item.unit.strip(),
            "category": item.category.strip(),
            "current_stock": 0,
            "minimum_threshold": 10,
            "unit_price": item.reference_price,
        }).execute()
        if res.data:
            return res.data[0]
        raise HTTPException(status_code=400, detail="Failed to create material")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to create catalog material")

@router.post("/check-stock")
def check_low_stock(current_user: dict = Depends(require_manager_or_admin)):
    return check_stock(client_for_token(current_user["token"]))


def check_stock(supabase):
    """Daily job: one admin alert listing materials below their minimum level.

    Uses the real columns (current_stock, minimum_threshold). Sends at most one alert
    per day, so the notification count does not grow with every run.
    """
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        try:
            # Reorder points follow recent usage and supplier lead time (see migration 20261203).
            supabase.rpc("recalculate_reorder_points", {"p_project_id": None}).execute()
        except Exception:
            pass
        res = supabase.table("materials").select("*").execute()
        materials = res.data or []

        def amount(value, default):
            try:
                return float(value)
            except (TypeError, ValueError):
                return default

        low = [m for m in materials
               if amount(m.get("current_stock"), 0.0) < amount(m.get("minimum_threshold"), 10.0)]
        if not low:
            return {"checked": len(materials), "alerts_sent": 0}

        today = datetime.now(ZoneInfo("Asia/Colombo")).date().isoformat()
        event_key = f"low-stock:{today}"

        def summary(rows):
            names = ", ".join(str(m.get("name") or "Material") for m in rows[:5])
            more = f" and {len(rows) - 5} more" if len(rows) > 5 else ""
            return f"{len(rows)} materials are below their minimum level: {names}{more}."

        notifications = [{
            "target_role": "super_admin",
            "title": "LOW STOCK ALERT",
            "message": summary(low),
            "type": "general",
            "event_key": event_key,
        }]
        # Each project manager also gets one daily alert for their own project.
        by_project = {}
        for m in low:
            if m.get("project_id"):
                by_project.setdefault(m["project_id"], []).append(m)
        if by_project:
            try:
                projects = supabase.table("projects").select("id,name,pm_id").in_("id", list(by_project)).execute().data or []
            except Exception:
                projects = []
            for project in projects:
                if not project.get("pm_id"):
                    continue
                notifications.append({
                    "project_id": project["id"],
                    "target_role": "pm",
                    "target_user_id": project["pm_id"],
                    "title": f"LOW STOCK: {project.get('name') or 'Project'}",
                    "message": summary(by_project[project["id"]]),
                    "type": "general",
                    "event_key": f"low-stock:{project['id']}:{today}",
                })
        keys = [n["event_key"] for n in notifications]
        sent = supabase.table("notifications").select("event_key").in_("event_key", keys).execute().data or []
        already = {row.get("event_key") for row in sent}
        notifications = [n for n in notifications if n["event_key"] not in already]
        if notifications:
            create_notifications(notifications)
        return {"checked": len(materials), "alerts_sent": len(notifications)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

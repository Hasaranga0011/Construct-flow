"""
Admin-only user management endpoints.

All endpoints require super_admin role.
These are registered in main.py under /api/admin with the global secure_dependency.
"""
from __future__ import annotations

import logging
import os
import secrets
import string
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field, field_validator
from supabase import create_client

from core.config import settings
from core.notification_helper import create_notifications, create_notification
from core.database import client_for_token, get_service_client
from core.security import get_current_user
from services.email_service import send_credentials_welcome_email

logger = logging.getLogger("constructflow.admin")

router = APIRouter(prefix="/admin", tags=["Admin"])


class UsernamePasswordRecovery(BaseModel):
    password: str = Field(min_length=12, max_length=128)
    identity_confirmed: bool


@router.get('/users/{user_id}/username')
def username_identity(user_id: str, current_user: dict = Depends(get_current_user)):
    _require_admin(current_user)
    rows=_admin_supabase().table('username_accounts').select('username').eq('user_id',user_id).execute().data or []
    return rows[0] if rows else {'username':None}


@router.post('/users/{user_id}/username-password')
def recover_username_password(user_id: str, payload: UsernamePasswordRecovery, current_user: dict = Depends(get_current_user)):
    _require_admin(current_user)
    if not payload.identity_confirmed:
        raise HTTPException(422, 'Verify the account owner before resetting their password')
    client=_admin_supabase()
    rows=client.table('username_accounts').select('username').eq('user_id',user_id).execute().data or []
    if not rows:
        raise HTTPException(404, 'Username account not found')
    try:
        client.auth.admin.update_user_by_id(user_id,{'password':payload.password})
    except Exception:
        raise HTTPException(503, 'Password could not be updated') from None
    from datetime import datetime, timezone
    client.table('username_accounts').update({'recovered_by':current_user['id'],'recovered_at':datetime.now(timezone.utc).isoformat()}).eq('user_id',user_id).execute()
    return {'message':'Password updated. Share it privately with the verified owner and ask them to change it in Settings.'}


def _require_admin(current_user: dict) -> dict:
    if current_user.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return current_user


def _admin_supabase():
    """Service-role client — has full table access regardless of RLS (pooled)."""
    if not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise HTTPException(
            status_code=503,
            detail="Service role key not configured; admin operations unavailable",
        )
    return get_service_client()


# -----------------------------------------------------------------------
# GET /admin/users
# -----------------------------------------------------------------------

@router.get("/users")
def list_users(current_user: dict = Depends(get_current_user)) -> List[Dict]:
    _require_admin(current_user)
    db = _admin_supabase()

    # 1. Fetch profiles
    res = db.table("profiles").select(
        "id, email, full_name, role, is_approved, created_at, company_name, contact_number, bio, avatar_url, worker_type"
    ).order("created_at", desc=True).execute()
    profiles = res.data or []

    return profiles


# -----------------------------------------------------------------------
# POST /admin/users  — create a user and email credentials
# -----------------------------------------------------------------------

from core.phone import normalize_sri_lankan_phone
from core.roles import (
    normalize_role,
    is_role_match,
    ALL_CANONICAL_ROLES,
    ROLE_SUPER_ADMIN,
    ROLE_PM,
    ROLE_SITE_MANAGER,
    ROLE_CLIENT,
    ROLE_WORKER,
    ROLE_SUPPLIER,
)

_ALLOWED_ROLES = {
    ROLE_SUPER_ADMIN,
    ROLE_PM,
    ROLE_SITE_MANAGER,
    ROLE_CLIENT,
    ROLE_WORKER,
    ROLE_SUPPLIER,
}


class CreateUserRequest(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=120)
    role: str
    contact_number: Optional[str] = None
    send_email: bool = True
    # If None, a secure random password is generated; a chosen one follows the registration rule.
    password: Optional[str] = Field(default=None, min_length=12, max_length=128)

    @field_validator("full_name")
    @classmethod
    def name_not_blank(cls, value):
        if len(value.strip()) < 2:
            raise ValueError("Full name must contain at least 2 characters")
        return value.strip()
    worker_type: Optional[str] = None
    daily_rate: Optional[float] = Field(default=None, gt=0, allow_inf_nan=False)


@router.post("/users")
def create_user(
    payload: CreateUserRequest,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    _require_admin(current_user)
    canonical_role = normalize_role(payload.role)
    if not canonical_role or canonical_role not in ALL_CANONICAL_ROLES or canonical_role == "pending":
        raise HTTPException(status_code=400, detail=f"Invalid role: {payload.role}")

    # Validate phone if provided
    normalized_phone = None
    if payload.contact_number:
        try:
            normalized_phone = normalize_sri_lankan_phone(payload.contact_number)
        except ValueError as ve:
            raise HTTPException(status_code=422, detail=str(ve))

    password = payload.password or _generate_password()
    admin_db = _admin_supabase()
    email_delivery = None
    new_uid = None
    invite_link = None

    # Creation must never reset a pre-existing identity or silently change its role.
    # A profile-only check misses orphaned Auth identities.
    for page in range(1, 101):
        directory = admin_db.auth.admin.list_users(page=page, per_page=1000)
        identities = directory.users if hasattr(directory, 'users') else directory
        if any(str(getattr(identity, 'email', '') or '').casefold() == str(payload.email).casefold() for identity in identities):
            raise HTTPException(status_code=409, detail='This account already exists. Use its recovery or user-management actions instead.')
        if len(identities) < 1000:
            break
    else:
        raise HTTPException(status_code=503, detail='Could not verify account uniqueness')

    user_meta = {"full_name": payload.full_name, "role": canonical_role}
    if normalized_phone:
        user_meta["contact_number"] = normalized_phone

    # 1. User Creation & Email Dispatch via Supabase
    if payload.send_email:
        try:
            # Native Supabase invitation sends real email directly through Supabase Auth mailer
            invite_res = admin_db.auth.admin.invite_user_by_email(
                payload.email,
                options={
                    "data": user_meta,
                    "redirect_to": f"{getattr(settings, 'FRONTEND_URL', 'http://localhost:8082')}/reset-password"
                }
            )
            new_uid = invite_res.user.id
            if password:
                admin_db.auth.admin.update_user_by_id(new_uid, {
                    "password": password,
                    "app_metadata": {"role": canonical_role}
                })
            email_delivery = {
                "success": True,
                "sent_to_inbox": True,
                "provider": "supabase",
                "message": f"Invitation email delivered to {payload.email} via Supabase Auth"
            }
        except Exception as invite_err:
            err_msg = str(invite_err)
            # If user already registered, send password reset / access email via Supabase
            if "already" in err_msg.lower() or "registered" in err_msg.lower():
                raise HTTPException(status_code=409, detail='This account already exists. Use its recovery or user-management actions instead.') from invite_err

            # If Supabase email mailer fails or rate limits, generate direct Supabase action link
            if not new_uid:
                try:
                    gen_res = admin_db.auth.admin.generate_link({
                        "type": "invite",
                        "email": payload.email,
                        "options": {
                            "data": user_meta,
                            "redirect_to": f"{getattr(settings, 'FRONTEND_URL', 'http://localhost:8082')}/reset-password"
                        }
                    })
                    new_uid = gen_res.user.id
                    if hasattr(gen_res, "properties") and hasattr(gen_res.properties, "action_link"):
                        invite_link = gen_res.properties.action_link
                    elif hasattr(gen_res, "action_link"):
                        invite_link = gen_res.action_link
                    elif isinstance(gen_res, dict):
                        invite_link = gen_res.get("action_link") or (gen_res.get("properties") or {}).get("action_link")

                    if password and new_uid:
                        admin_db.auth.admin.update_user_by_id(new_uid, {
                            "password": password,
                            "app_metadata": {"role": canonical_role}
                        })
                except Exception as gen_err:
                    logger.warning(f"generate_link failed: {gen_err}")

            # Fallback to create_user if new_uid is still not created
            if not new_uid:
                try:
                    auth_res = admin_db.auth.admin.create_user({
                        "email": payload.email,
                        "password": password,
                        "email_confirm": True,
                        "app_metadata": {"role": canonical_role},
                        "user_metadata": user_meta,
                    })
                    new_uid = auth_res.user.id
                except Exception as create_err:
                    raise HTTPException(status_code=400, detail=f"Could not create auth user: {create_err}")

            # Attempt fallback email dispatch if SMTP or Resend configured
            fallback_res = _send_credentials_email(payload.email, payload.full_name, password, canonical_role)
            if fallback_res.get("sent_to_inbox"):
                email_delivery = fallback_res
            else:
                is_rate_limited = "rate limit" in err_msg.lower()
                email_delivery = {
                    "success": True if invite_link else False,
                    "sent_to_inbox": False,
                    "provider": "supabase_link" if invite_link else "local_audit",
                    "error": err_msg,
                    "invite_link": invite_link,
                    "rate_limited": is_rate_limited,
                    "message": (
                        "Supabase built-in mailer rate limit exceeded (3 emails/hour on Free tier). Direct invite link generated."
                        if is_rate_limited
                        else f"User created, but email delivery over network failed: {err_msg}"
                    )
                }
    else:
        try:
            auth_res = admin_db.auth.admin.create_user({
                "email": payload.email,
                "password": password,
                "email_confirm": True,
                "app_metadata": {"role": canonical_role},
                "user_metadata": user_meta,
            })
            new_uid = auth_res.user.id
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Could not create auth user: {e}")

    # 2. Upsert profile with validated canonical role and phone
    profile_data = {
        "id": new_uid,
        "email": payload.email,
        "full_name": payload.full_name,
        "role": canonical_role,
        "contact_number": normalized_phone,
        "is_approved": canonical_role != "supplier",
    }
    if canonical_role == "worker":
        profile_data["worker_type"] = payload.worker_type
        profile_data["daily_rate"] = payload.daily_rate

    try:
        admin_db.table("profiles").upsert(profile_data).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save profile: {e}")

    # 3. Read back the profile row to confirm saved role equals requested role
    read_back = admin_db.table("profiles").select("role, contact_number").eq("id", new_uid).single().execute()
    saved_role = read_back.data.get("role") if read_back.data else None
    if not is_role_match(saved_role, canonical_role):
        raise HTTPException(
            status_code=500,
            detail=f"Role mismatch after creation: requested '{canonical_role}', but saved profile has '{saved_role}'"
        )

    # 4. Insert welcome notification into Supabase notifications table
    try:
        from core.notification_helper import create_notification
        create_notification(
            type="general",
            user_id=new_uid,
            title="Welcome to ConstructFlow",
            message=f"Welcome {payload.full_name}! Your account has been setup with the {canonical_role} role.",
            target_user_id=new_uid,
            sent_via="in_app",
            workflow=True,
        )
    except Exception:
        pass

    sent_to_inbox = bool(email_delivery and email_delivery.get("sent_to_inbox"))
    return {
        "id": new_uid,
        "email": payload.email,
        "role": canonical_role,
        "contact_number": normalized_phone,
        "password_sent": payload.send_email,
        "email_delivery": email_delivery,
        "invite_link": invite_link,
        "temporary_password": password if not sent_to_inbox else None,
    }


@router.get("/users/role-audit")
def audit_user_roles(current_user: dict = Depends(get_current_user)) -> Dict:
    """Audit user roles between Auth metadata and Profiles table to detect mismatches."""
    _require_admin(current_user)
    admin_db = _admin_supabase()

    try:
        auth_users = admin_db.auth.admin.list_users()
        profiles_res = admin_db.table("profiles").select("id, email, full_name, role").execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not fetch users for audit: {e}")

    profiles_by_id = {p["id"]: p for p in (profiles_res.data or [])}
    mismatches = []

    for u in auth_users:
        uid = str(u.id)
        profile = profiles_by_id.get(uid)

        # Meta role prioritized from app_metadata then user_metadata
        app_meta = getattr(u, "app_metadata", {}) or {}
        user_meta = getattr(u, "user_metadata", {}) or {}
        auth_role = app_meta.get("role") or user_meta.get("role")
        profile_role = profile.get("role") if profile else None

        if profile and auth_role and not is_role_match(auth_role, profile_role):
            mismatches.append({
                "id": uid,
                "email": u.email,
                "full_name": profile.get("full_name"),
                "auth_metadata_role": auth_role,
                "profile_role": profile_role,
            })

    return {
        "total_audited": len(auth_users),
        "mismatches_count": len(mismatches),
        "mismatches": mismatches,
    }


# -----------------------------------------------------------------------
# PATCH /admin/users/{user_id}/role
# -----------------------------------------------------------------------

class SetRoleRequest(BaseModel):
    role: str


@router.patch("/users/{user_id}/role")
def set_user_role(
    user_id: str,
    payload: SetRoleRequest,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    _require_admin(current_user)
    canonical = normalize_role(payload.role)
    if not canonical or canonical not in _ALLOWED_ROLES:
        raise HTTPException(status_code=400, detail=f"Invalid role: {payload.role}")

    db = client_for_token(current_user["token"])
    # Use the SECURITY DEFINER RPC so the role update bypasses RLS safely
    res = db.rpc("admin_set_user_role", {
        "p_user_id": user_id,
        "p_role": canonical,
    }).execute()
    return res.data or {"ok": True}


# -----------------------------------------------------------------------
# PATCH /admin/users/{user_id}/approve  — approve any pending user
# -----------------------------------------------------------------------

@router.patch("/users/{user_id}/approve")
def approve_user(
    user_id: str,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    _require_admin(current_user)
    admin_db = _admin_supabase()

    # Check user exists
    existing = admin_db.table("profiles").select("id, full_name, email, role, is_approved").eq("id", user_id).maybe_single().execute()
    if not existing.data:
        # Fallback to RPC if needed
        db = client_for_token(current_user["token"])
        res = db.rpc("admin_approve_supplier", {"p_user_id": user_id}).execute()
        if not res.data:
            raise HTTPException(status_code=404, detail="User not found")
        return res.data

    user_row = existing.data
    if user_row.get("is_approved") is True:
        return {"ok": True, "id": user_id, "is_approved": True, "message": "User is already approved"}

    upd = admin_db.table("profiles").update({"is_approved": True}).eq("id", user_id).execute()
    if not upd.data:
        raise HTTPException(status_code=500, detail="Failed to approve user")

    # Best-effort in-app notification to the approved user
    try:
        create_notification(
            type="general",
            user_id=user_id,
            title="Account Approved",
            message=f"Hi {user_row.get('full_name') or 'User'}, your ConstructFlow account has been approved by an administrator.",
            target_user_id=user_id,
            sent_via="in_app",
        workflow=True)
    except Exception as notif_err:
        logger.warning(f"Approval notification failed for {user_id}: {notif_err}")

    return {"ok": True, "id": user_id, "is_approved": True, "user": upd.data[0]}


# -----------------------------------------------------------------------
# PATCH /admin/users/{user_id}/reject  — revoke approval / mark pending
# -----------------------------------------------------------------------

@router.patch("/users/{user_id}/reject")
def reject_user(
    user_id: str,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    _require_admin(current_user)
    if user_id == current_user.get("id"):
        raise HTTPException(status_code=400, detail="You cannot unapprove your own admin account")

    admin_db = _admin_supabase()
    upd = admin_db.table("profiles").update({"is_approved": False}).eq("id", user_id).execute()
    if not upd.data:
        raise HTTPException(status_code=404, detail="User not found")

    return {"ok": True, "id": user_id, "is_approved": False, "user": upd.data[0]}


# -----------------------------------------------------------------------
# PATCH /admin/users/{user_id}/status  — activate / deactivate an account
# -----------------------------------------------------------------------

# Supabase Auth bans for a fixed duration; 100 years means "until an admin reactivates".
_BAN_FOREVER = "876000h"


class UserStatusUpdate(BaseModel):
    active: bool
    reason: Optional[str] = Field(default=None, max_length=300)


def _live_assignments(admin_db, user_id: str) -> List[str]:
    """Names of live projects this user still runs (as PM or site manager), so the admin can reassign them."""
    closed = {"completed", "done", "cancelled", "canceled", "archived"}
    names: Dict[str, str] = {}
    try:
        for p in admin_db.table("projects").select("id, name, status, is_test").eq("pm_id", user_id).execute().data or []:
            if not p.get("is_test") and str(p.get("status") or "").strip().lower() not in closed:
                names[p["id"]] = p.get("name") or "Unnamed project"
        sites = admin_db.table("site_manager_sites").select("project_id").eq("site_manager_id", user_id).execute().data or []
        ids = [s["project_id"] for s in sites if s.get("project_id") and s["project_id"] not in names]
        if ids:
            for p in admin_db.table("projects").select("id, name, status, is_test").in_("id", ids).execute().data or []:
                if not p.get("is_test") and str(p.get("status") or "").strip().lower() not in closed:
                    names[p["id"]] = p.get("name") or "Unnamed project"
    except Exception as err:  # the status change must not fail because this lookup did
        logger.warning(f"Assignment lookup failed for {user_id}: {err}")
    return sorted(names.values())


@router.patch("/users/{user_id}/status")
def set_user_status(
    user_id: str,
    payload: UserStatusUpdate,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    """Deactivate keeps every record but stops sign-in; activate restores access."""
    _require_admin(current_user)
    if str(user_id) == str(current_user.get("id")) and not payload.active:
        raise HTTPException(status_code=400, detail="You cannot deactivate your own admin account")
    admin_db = _admin_supabase()

    row = admin_db.table("profiles").select("*").eq("id", user_id).maybe_single().execute()
    profile = row.data if row else None
    if not profile:
        raise HTTPException(status_code=404, detail="User not found")
    name = profile.get("full_name") or "User"

    if not payload.active and normalize_role(profile.get("role")) == "super_admin":
        admins = admin_db.table("profiles").select("id, role, is_active, is_approved").execute().data or []
        others = [a for a in admins if a["id"] != user_id and normalize_role(a.get("role")) == "super_admin"
                  and a.get("is_active") is not False and a.get("is_approved") is True]
        if not others:
            raise HTTPException(status_code=400, detail="At least one active administrator must remain")

    from datetime import datetime, timezone
    changes = {
        "is_active": payload.active,
        "deactivated_at": None if payload.active else datetime.now(timezone.utc).isoformat(),
        "deactivated_by": None if payload.active else current_user.get("id"),
        "deactivation_reason": None if payload.active else ((payload.reason or "").strip() or None),
    }
    upd = admin_db.table("profiles").update(changes).eq("id", user_id).execute()
    if not upd.data:
        raise HTTPException(status_code=500, detail="Failed to update account status")

    # Stop (or allow again) new sign-ins for this account in Supabase Auth.
    sign_in_blocked = None
    try:
        admin_db.auth.admin.update_user_by_id(user_id, {"ban_duration": "none" if payload.active else _BAN_FOREVER})
        sign_in_blocked = not payload.active
    except Exception as auth_err:
        logger.warning(f"Auth ban update failed for {user_id}: {auth_err}")

    if payload.active:
        try:
            create_notification(
                type="general", user_id=user_id, title="Account reactivated",
                message=f"Hi {name}, your ConstructFlow account has been reactivated by an administrator.",
                target_user_id=user_id, sent_via="in_app", workflow=True)
        except Exception as notif_err:
            logger.warning(f"Reactivation notification failed for {user_id}: {notif_err}")

    return {
        "ok": True,
        "id": user_id,
        "is_active": payload.active,
        "sign_in_blocked": sign_in_blocked,
        "still_assigned": [] if payload.active else _live_assignments(admin_db, user_id),
        "message": f"{name} has been {'reactivated' if payload.active else 'deactivated'}.",
    }


# -----------------------------------------------------------------------
# DELETE /admin/users/{user_id}
# -----------------------------------------------------------------------

@router.delete("/users/{user_id}")
def delete_user(
    user_id: str,
    current_user: dict = Depends(get_current_user),
) -> Dict:
    _require_admin(current_user)
    if str(user_id) == str(current_user.get("id")):
        raise HTTPException(status_code=400, detail="You cannot delete your own admin account")
    admin_db = _admin_supabase()

    try:
        # Delete from Supabase Auth (this cascades to profiles if foreign keys are set up correctly)
        # We use the admin api
        admin_db.auth.admin.delete_user(user_id)
    except Exception:
        raise HTTPException(status_code=400, detail="Failed to delete user")

    return {"ok": True, "message": "User deleted successfully"}


# -----------------------------------------------------------------------
# Helpers
# -----------------------------------------------------------------------

def _generate_password(length: int = 14) -> str:
    alphabet = string.ascii_letters + string.digits + "!@#$%^&*"
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _send_credentials_email(email: str, name: str, password: str, role: str) -> Dict:
    return send_credentials_welcome_email(
        to_email=email,
        name=name,
        password=password,
        role=role,
        website_url=getattr(settings, "FRONTEND_URL", "http://localhost:8082")
    )

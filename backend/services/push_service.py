"""Remote Expo Push Notification dispatcher for ConstructFlow mobile apps."""

from __future__ import annotations

import logging
import os
import threading
from typing import Any, Dict, Iterable, List

import httpx

EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send"
_BATCH_SIZE = 100
_TIMEOUT_SECONDS = 10.0

logger = logging.getLogger(__name__)


def is_valid_expo_push_token(token: Any) -> bool:
    if not isinstance(token, str):
        return False
    cleaned = token.strip()
    return (
        (cleaned.startswith("ExponentPushToken[") or cleaned.startswith("ExpoPushToken["))
        and cleaned.endswith("]")
        and len(cleaned) > 20
    )


def send_expo_push_messages(messages: List[Dict[str, Any]], *, endpoint: str = EXPO_PUSH_ENDPOINT) -> Dict[str, int]:
    """Send pre-built Expo push payloads in batches of 100. Never raises."""
    valid_messages = [m for m in messages if is_valid_expo_push_token(m.get("to"))]
    if not valid_messages:
        return {"sent": 0, "failed": 0}

    sent = 0
    failed = 0
    headers = {
        "Accept": "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json",
    }

    for idx in range(0, len(valid_messages), _BATCH_SIZE):
        batch = valid_messages[idx : idx + _BATCH_SIZE]
        try:
            resp = httpx.post(endpoint, json=batch, headers=headers, timeout=_TIMEOUT_SECONDS)
            if 200 <= resp.status_code < 300:
                sent += len(batch)
            else:
                failed += len(batch)
                logger.warning("Expo push API returned HTTP %s", resp.status_code)
        except Exception as exc:
            failed += len(batch)
            logger.warning("Expo push dispatch failed: %s", type(exc).__name__)

    return {"sent": sent, "failed": failed}


def _collect_target_user_ids(notifications: Iterable[Dict[str, Any]]) -> List[str]:
    ids: List[str] = []
    seen = set()
    for notif in notifications:
        uid = notif.get("target_user_id") or notif.get("user_id")
        if uid and str(uid) not in seen:
            seen.add(str(uid))
            ids.append(str(uid))
    return ids


def _dispatch_sync(notifications: List[Dict[str, Any]]) -> Dict[str, int]:
    target_ids = _collect_target_user_ids(notifications)
    if not target_ids:
        return {"sent": 0, "failed": 0}

    try:
        from core.attendance_setup import setup_client

        rows = (
            setup_client()
            .table("profiles")
            .select("id, expo_push_token, notification_preferences")
            .in_("id", target_ids)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.debug("Skipping remote push token lookup: %s", type(exc).__name__)
        return {"sent": 0, "failed": 0}

    token_by_user: Dict[str, str] = {}
    for row in rows:
        prefs = row.get("notification_preferences") or {}
        if isinstance(prefs, dict) and prefs.get("push", True) is False:
            continue
        token = row.get("expo_push_token")
        if is_valid_expo_push_token(token):
            token_by_user[str(row["id"])] = token.strip()

    messages: List[Dict[str, Any]] = []
    for notif in notifications:
        uid = str(notif.get("target_user_id") or notif.get("user_id") or "")
        token = token_by_user.get(uid)
        if not token:
            continue
        messages.append(
            {
                "to": token,
                "sound": "default",
                "title": str(notif.get("title") or "ConstructFlow"),
                "body": str(notif.get("message") or ""),
                "data": {
                    "type": notif.get("type") or "general",
                    "project_id": notif.get("project_id"),
                    "link": notif.get("link"),
                },
            }
        )

    return send_expo_push_messages(messages)


def dispatch_push_for_notifications(notifications: List[Dict[str, Any]]) -> None:
    """Fire-and-forget remote Expo push dispatch for persisted notifications."""
    if not notifications:
        return
    # Do not make external network requests during automated pytest runs unless explicitly enabled.
    if os.environ.get("PYTEST_CURRENT_TEST") and os.environ.get("ENABLE_EXPO_PUSH_IN_TESTS") != "1":
        return
    if os.environ.get("DISABLE_EXPO_PUSH", "").lower() in ("1", "true", "yes"):
        return

    snapshot = [dict(n) for n in notifications]
    thread = threading.Thread(target=_dispatch_sync, args=(snapshot,), daemon=True)
    thread.start()

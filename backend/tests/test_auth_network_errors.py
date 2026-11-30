import httpx
import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from core import security


def _call(token="token"):
    return security.get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token))


def test_network_failure_reaching_auth_returns_503(monkeypatch):
    def boom(token):
        raise httpx.ConnectError("connection reset")
    monkeypatch.setattr(security, "_fetch_auth_user", boom)
    with pytest.raises(HTTPException) as exc:
        _call()
    assert exc.value.status_code == 503
    assert "sign-in service" in exc.value.detail


def test_invalid_token_still_returns_401(monkeypatch):
    def bad(token):
        raise ValueError("invalid JWT")
    monkeypatch.setattr(security, "_fetch_auth_user", bad)
    with pytest.raises(HTTPException) as exc:
        _call()
    assert exc.value.status_code == 401

from types import SimpleNamespace as NS
from services import push_service


def test_expo_push_token_validation():
    assert push_service.is_valid_expo_push_token("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]")
    assert push_service.is_valid_expo_push_token("ExpoPushToken[yyyyyyyyyyyyyyyyyyyyyy]")
    assert not push_service.is_valid_expo_push_token("")
    assert not push_service.is_valid_expo_push_token("not-a-token")
    assert not push_service.is_valid_expo_push_token(None)


def test_send_expo_push_messages_batches_and_filters(monkeypatch):
    calls = []

    def fake_post(url, json, headers, timeout):
        calls.append((url, json, timeout))
        return NS(status_code=200)

    monkeypatch.setattr(push_service.httpx, "post", fake_post)
    result = push_service.send_expo_push_messages([
        {"to": "ExponentPushToken[validtoken1234567890]", "title": "Hi", "body": "Ready"},
        {"to": "invalid-token", "title": "Skip", "body": "Skip"},
    ])
    assert result == {"sent": 1, "failed": 0}
    assert len(calls) == 1
    assert calls[0][1][0]["title"] == "Hi"


def test_dispatch_sync_respects_push_preferences(monkeypatch):
    sent_payloads = []

    class FakeDB:
        def table(self, name):
            return self
        def select(self, cols):
            return self
        def in_(self, col, vals):
            return self
        def execute(self):
            return NS(data=[
                {"id": "u1", "expo_push_token": "ExponentPushToken[user1token1234567890]", "notification_preferences": {"push": True}},
                {"id": "u2", "expo_push_token": "ExponentPushToken[user2token1234567890]", "notification_preferences": {"push": False}},
            ])

    import core.attendance_setup as attendance_setup
    monkeypatch.setattr(attendance_setup, "setup_client", lambda: FakeDB())
    monkeypatch.setattr(
        push_service,
        "send_expo_push_messages",
        lambda msgs: (sent_payloads.extend(msgs), {"sent": len(msgs), "failed": 0})[1],
    )

    res = push_service._dispatch_sync([
        {"target_user_id": "u1", "title": "PO Approved", "message": "Order ready", "type": "general"},
        {"target_user_id": "u2", "title": "Muted", "message": "Should skip", "type": "general"},
    ])
    assert res == {"sent": 1, "failed": 0}
    assert len(sent_payloads) == 1
    assert sent_payloads[0]["to"] == "ExponentPushToken[user1token1234567890]"

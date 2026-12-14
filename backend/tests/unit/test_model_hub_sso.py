"""model-hub SSO 会话层单测（纯内存，不碰 DB/网络）。

只钉会话编解码与开关语义；授权流本身的协议正确性由 model-hub 的 TS 套件
和客户端 auth 测试覆盖。
"""

from __future__ import annotations

import time

import pytest

from app.core.model_hub_sso import session as sso


def test_session_roundtrip() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso.encode_session(claims, "secret")
    assert sso.decode_session(token, "secret") == claims


def test_session_rejects_tampered_body() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso.encode_session(claims, "secret")
    body, _, signature = token.rpartition(".")
    forged_body = body[:-2] + ("AA" if body[-2:] != "AA" else "BB")
    assert sso.decode_session(f"{forged_body}.{signature}", "secret") is None


def test_session_rejects_wrong_secret() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso.encode_session(claims, "secret")
    assert sso.decode_session(token, "other") is None


def test_session_rejects_expired() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) - 1}
    token = sso.encode_session(claims, "secret")
    assert sso.decode_session(token, "secret") is None


def test_enabled_requires_flag_and_token(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.model_hub_sso import router as sso_router

    monkeypatch.setattr(sso_router.settings, "model_hub_sso_enabled", False)
    monkeypatch.setattr(sso_router.settings, "model_hub_project_token", "tok")
    assert sso_router._enabled() is False

    monkeypatch.setattr(sso_router.settings, "model_hub_sso_enabled", True)
    monkeypatch.setattr(sso_router.settings, "model_hub_project_token", "")
    assert sso_router._enabled() is False

    monkeypatch.setattr(sso_router.settings, "model_hub_project_token", "tok")
    assert sso_router._enabled() is True


def test_hub_session_maps_to_internal_actor(monkeypatch: pytest.MonkeyPatch) -> None:
    """门控开启时，hub SSO 会话必须等价于 staff PAT：拿到内部角色。"""
    from app.core.db import settings
    from app.core.model_hub_sso.session import encode_session
    from app.core.staff_auth.deps import hub_sso_actor

    monkeypatch.setattr(settings, "model_hub_sso_enabled", True)
    monkeypatch.setattr(settings, "model_hub_session_secret", "s3cret")
    monkeypatch.setattr(settings, "model_hub_sso_roles", "operations, product_reviewer")

    raw = encode_session(
        {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60},
        "s3cret",
    )
    actor = hub_sso_actor(raw)
    assert actor is not None
    assert actor.id == "model-hub:usr_1"
    assert actor.roles == ["operations", "product_reviewer"]


def test_hub_session_ignored_when_disabled_or_empty_roles(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.db import settings
    from app.core.model_hub_sso.session import encode_session
    from app.core.staff_auth.deps import hub_sso_actor

    raw = encode_session({"sub": "usr_1", "exp": int(time.time()) + 60}, "s3cret")

    monkeypatch.setattr(settings, "model_hub_sso_enabled", False)
    monkeypatch.setattr(settings, "model_hub_session_secret", "s3cret")
    monkeypatch.setattr(settings, "model_hub_sso_roles", "platform_admin")
    assert hub_sso_actor(raw) is None

    monkeypatch.setattr(settings, "model_hub_sso_enabled", True)
    monkeypatch.setattr(settings, "model_hub_sso_roles", "")
    assert hub_sso_actor(raw) is None

    # 缺 secret 时不认票据（fail-closed）
    monkeypatch.setattr(settings, "model_hub_sso_roles", "platform_admin")
    monkeypatch.setattr(settings, "model_hub_session_secret", "")
    assert hub_sso_actor(raw) is None

    # 篡改票据
    monkeypatch.setattr(settings, "model_hub_session_secret", "s3cret")
    assert hub_sso_actor(raw[:-2] + "AA") is None

@pytest.mark.asyncio
async def test_callback_exchanges_code_and_sets_session_cookie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """有效 state + code 必须 302 回首页并写入签名会话 cookie。"""
    import base64
    import json
    from types import SimpleNamespace

    from starlette.requests import Request

    from app.core.model_hub_sso import router as sso_router
    from app.core.model_hub_sso.session import SESSION_COOKIE, STATE_COOKIE

    state = "state-1"
    payload = (
        base64.urlsafe_b64encode(
            json.dumps(
                {"state": state, "verifier": "verifier-1", "exp": int(time.time()) + 60}
            ).encode()
        )
        .rstrip(b"=")
        .decode()
    )

    class _Client:
        def exchange_code(self, code: str, verifier: str):
            assert code == "code-1"
            assert verifier == "verifier-1"
            return SimpleNamespace(
                user={"id": "usr_1", "email": "a@b.c"},
                org={"id": "org_1"},
            )

    monkeypatch.setattr(sso_router, "_enabled", lambda: True)
    monkeypatch.setattr(sso_router, "_client", lambda **_kwargs: _Client())
    monkeypatch.setattr(sso_router, "_secret", lambda: "s3cret")
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/auth/model-hub/callback",
            "headers": [(b"cookie", f"{STATE_COOKIE}={payload}".encode())],
        }
    )

    response = await sso_router.callback(request, code="code-1", state=state)

    assert response.status_code == 302
    assert response.headers["location"] == "/"
    cookies = response.headers.getlist("set-cookie")
    assert any(cookie.startswith(f"{SESSION_COOKIE}=") for cookie in cookies)

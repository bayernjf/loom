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

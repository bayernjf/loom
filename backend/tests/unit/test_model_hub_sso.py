"""model-hub SSO 会话层单测（纯内存，不碰 DB/网络）。

只钉会话编解码与开关语义；授权流本身的协议正确性由 model-hub 的 TS 套件
和客户端 auth 测试覆盖。
"""

from __future__ import annotations

import time

import pytest

from app.core.model_hub_sso import router as sso


def test_session_roundtrip() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso._encode_session(claims, "secret")
    assert sso._decode_session(token, "secret") == claims


def test_session_rejects_tampered_body() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso._encode_session(claims, "secret")
    body, _, signature = token.rpartition(".")
    forged_body = body[:-2] + ("AA" if body[-2:] != "AA" else "BB")
    assert sso._decode_session(f"{forged_body}.{signature}", "secret") is None


def test_session_rejects_wrong_secret() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) + 60}
    token = sso._encode_session(claims, "secret")
    assert sso._decode_session(token, "other") is None


def test_session_rejects_expired() -> None:
    claims = {"sub": "usr_1", "email": "a@b.c", "org": "org_1", "exp": int(time.time()) - 1}
    token = sso._encode_session(claims, "secret")
    assert sso._decode_session(token, "secret") is None


def test_enabled_requires_flag_and_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sso.settings, "model_hub_sso_enabled", False)
    monkeypatch.setattr(sso.settings, "model_hub_project_token", "tok")
    assert sso._enabled() is False

    monkeypatch.setattr(sso.settings, "model_hub_sso_enabled", True)
    monkeypatch.setattr(sso.settings, "model_hub_project_token", "")
    assert sso._enabled() is False

    monkeypatch.setattr(sso.settings, "model_hub_project_token", "tok")
    assert sso._enabled() is True

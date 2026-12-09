"""model-hub SSO 会话票据（HMAC 签名 cookie），router 与 staff_auth 共用。

放独立模块是为了让 ``app.core.staff_auth.deps`` 能在认证阶段解析会话，而不必
import router（router 依赖 FastAPI 路由层，import 方向会倒过来）。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

SESSION_COOKIE = "loom_hub_session"
STATE_COOKIE = "loom_hub_state"
STATE_TTL_SECONDS = 300
SESSION_TTL_SECONDS = 12 * 3600


def sign(payload: str, secret: str) -> str:
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def encode_session(claims: dict, secret: str) -> str:
    body = (
        base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode())
        .rstrip(b"=")
        .decode()
    )
    return f"{body}.{sign(body, secret)}"


def decode_session(raw: str | None, secret: str | None) -> dict | None:
    if not raw or not secret or "." not in raw:
        return None
    body, _, signature = raw.rpartition(".")
    if not hmac.compare_digest(signature, sign(body, secret)):
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, json.JSONDecodeError):
        return None
    if not isinstance(claims.get("exp"), int) or claims["exp"] <= int(time.time()):
        return None
    return claims

"""model-hub unified identity (initial slice).

Three steps only: redirect to the hub, trade the code, mint a local session.
The hub owns the identity data; loom keeps just an HMAC-signed cookie holding
email, user id and expiry.

Everything is 404 unless ``LOOM_MODEL_HUB_SSO_ENABLED`` is on and a project
token is configured, so existing behaviour is untouched by default — the same
opt-in shape as the other gated modules.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from model_hub_client.auth import SsoClient, UserAuthError, create_pkce_pair

from app.core.db import settings

router = APIRouter(prefix="/api/auth/model-hub", tags=["model-hub-sso"])

STATE_COOKIE = "loom_hub_state"
SESSION_COOKIE = "loom_hub_session"
STATE_TTL_SECONDS = 300
SESSION_TTL_SECONDS = 12 * 3600


def _enabled() -> bool:
    return settings.model_hub_sso_enabled and bool(settings.model_hub_project_token)


def _secret() -> str:
    secret = settings.model_hub_session_secret
    if not secret:
        raise HTTPException(status_code=503, detail="LOOM_MODEL_HUB_SESSION_SECRET is not configured")
    return secret


def _client() -> SsoClient:
    return SsoClient(
        hub_url=settings.model_hub_url,
        project_token=settings.model_hub_project_token,
        self_slug=settings.model_hub_sso_client_id,
        redirect_uri=f"{settings.model_hub_public_url.rstrip('/')}/api/auth/model-hub/callback",
    )


def _sign(payload: str, secret: str) -> str:
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def _encode_session(claims: dict, secret: str) -> str:
    body = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode()).rstrip(b"=").decode()
    return f"{body}.{_sign(body, secret)}"


def _decode_session(raw: str | None, secret: str) -> dict | None:
    if not raw or "." not in raw:
        return None
    body, _, signature = raw.rpartition(".")
    if not hmac.compare_digest(signature, _sign(body, secret)):
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, json.JSONDecodeError):
        return None
    if not isinstance(claims.get("exp"), int) or claims["exp"] <= int(time.time()):
        return None
    return claims


@router.get("/login")
async def login() -> Response:
    if not _enabled():
        raise HTTPException(status_code=404, detail="model-hub SSO is not configured")

    pkce = create_pkce_pair()
    state = secrets.token_urlsafe(16)
    payload = base64.urlsafe_b64encode(
        json.dumps({"state": state, "verifier": pkce.verifier, "exp": int(time.time()) + STATE_TTL_SECONDS}).encode()
    ).rstrip(b"=").decode()
    url = _client().authorize_url(state, code_challenge=pkce.challenge)

    response = RedirectResponse(url, status_code=302)
    # Lax: the browser comes back from the hub through a top-level navigation.
    response.set_cookie(
        STATE_COOKIE,
        payload,
        max_age=STATE_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        path="/api/auth/model-hub",
    )
    return response


@router.get("/callback")
async def callback(request: Request, code: str = "", state: str = "") -> Response:
    if not _enabled():
        raise HTTPException(status_code=404, detail="model-hub SSO is not configured")

    raw = request.cookies.get(STATE_COOKIE)
    stored = None
    if raw:
        try:
            stored = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        except (ValueError, json.JSONDecodeError):
            stored = None

    if (
        not code
        or not state
        or not stored
        or stored.get("state") != state
        or int(stored.get("exp", 0)) <= int(time.time())
    ):
        response = JSONResponse({"detail": "invalid SSO state; start the sign-in again"}, status_code=400)
        response.delete_cookie(STATE_COOKIE, path="/api/auth/model-hub")
        return response

    try:
        tokens = _client().exchange_code(code, stored.get("verifier"))
    except UserAuthError as err:
        return JSONResponse({"detail": "model-hub sign-in failed", "code": err.code}, status_code=502)

    claims = {
        "sub": tokens.user.get("id", ""),
        "email": tokens.user.get("email", ""),
        "org": tokens.org.get("id", ""),
        "exp": int(time.time()) + SESSION_TTL_SECONDS,
    }
    response = RedirectResponse("/", status_code=302)
    response.delete_cookie(STATE_COOKIE, path="/api/auth/model-hub")
    response.set_cookie(
        SESSION_COOKIE,
        _encode_session(claims, _secret()),
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        path="/",
    )
    return response


@router.get("/me")
async def me(request: Request) -> JSONResponse:
    if not _enabled():
        raise HTTPException(status_code=404, detail="model-hub SSO is not configured")
    claims = _decode_session(request.cookies.get(SESSION_COOKIE), _secret())
    if claims is None:
        return JSONResponse({"detail": "not signed in"}, status_code=401)
    return JSONResponse({"user": {"id": claims["sub"], "email": claims["email"]}, "org": {"id": claims["org"]}})


@router.post("/logout")
async def logout() -> Response:
    response = JSONResponse({"ok": True})
    response.delete_cookie(SESSION_COOKIE, path="/")
    return response

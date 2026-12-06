"""Resolving who is calling: Bearer (JWT or PAT) first, then the session cookie (M01 §3)."""

import hmac
from datetime import datetime, timedelta

from fastapi import Request, Response
from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from semestra.core.auth_schemes import SESSION_COOKIE
from semestra.core.config import Settings
from semestra.core.context import AuthInfo, Identity, session_thread
from semestra.core.errors import AppError
from semestra.modules.auth import crypto
from semestra.modules.auth.models import AuthPersonalAccessToken, AuthSession, AuthUser

CSRF_COOKIE = "semestra_csrf"
CSRF_HEADER = "x-semestra-csrf"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

_RENEW_AFTER = timedelta(days=1)
_PAT_TOUCH_AFTER = timedelta(minutes=5)


def set_session_cookies(
    response: Response, settings: Settings, session_token: str, expires_at: datetime, now: datetime
) -> None:
    max_age = max(0, int((expires_at - now).total_seconds()))
    common = {
        "max_age": max_age,
        "domain": settings.cookie_domain,
        "path": "/",
        "secure": settings.use_secure_cookies,
        "samesite": "lax",
    }
    response.set_cookie(SESSION_COOKIE, session_token, httponly=True, **common)  # pyright: ignore[reportArgumentType]
    response.set_cookie(
        CSRF_COOKIE,
        crypto.csrf_token_for(settings, session_token),
        httponly=False,
        **common,  # pyright: ignore[reportArgumentType]
    )


def clear_session_cookies(response: Response, settings: Settings) -> None:
    for name in (SESSION_COOKIE, CSRF_COOKIE):
        response.delete_cookie(
            name, domain=settings.cookie_domain, path="/", secure=settings.use_secure_cookies
        )


def with_live_user[E: (AuthSession, AuthPersonalAccessToken)](
    entity: type[E],
) -> Select[E, AuthUser]:
    """Sessions or tokens joined with their user, leaving out deleted accounts: the one place a
    deleted account's credentials are turned away. Every request authenticates, so this join is
    the one query each request pays before its own work."""
    return (
        select(entity, AuthUser)
        .join(AuthUser, AuthUser.id == entity.user_id)
        .where(AuthUser.deleted_at.is_(None))
    )


def _session_alive(session: AuthSession, now: datetime) -> bool:
    return session.revoked_at is None and session.expires_at > now


def _check_csrf(request: Request, settings: Settings, session_token: str) -> None:
    if request.method in SAFE_METHODS:
        return
    expected = crypto.csrf_token_for(settings, session_token)
    header = request.headers.get(CSRF_HEADER, "")
    cookie = request.cookies.get(CSRF_COOKIE, "")
    if not (hmac.compare_digest(header, expected) and hmac.compare_digest(cookie, expected)):
        raise AppError("auth.csrf_failed", 403)


def connection_identity(
    row: AuthPersonalAccessToken, user: AuthUser, now: datetime
) -> Identity | None:
    """Who calls with a connection's token, pasted or issued over OAuth (M12 §5): its user, while
    the connection is live. `row` and `user` come from `with_live_user`. Notes the token's use at
    most once per `_PAT_TOUCH_AFTER`."""
    if row.revoked_at is not None or (row.expires_at is not None and row.expires_at <= now):
        return None
    if row.last_used_at is None or now - row.last_used_at >= _PAT_TOUCH_AFTER:
        row.last_used_at = now
    scopes = tuple(str(s) for s in row.scopes)
    return Identity(user, AuthInfo(kind="pat", token_id=row.id, scopes=scopes))


def _from_pat(db: Session, token: str, now: datetime) -> Identity | None:
    found = (
        db.execute(
            with_live_user(AuthPersonalAccessToken).where(
                AuthPersonalAccessToken.token_hash == crypto.hash_token(token)
            )
        )
    ).first()
    return None if found is None else connection_identity(found[0], found[1], now)


def _from_jwt(db: Session, settings: Settings, token: str, now: datetime) -> Identity | None:
    decoded = crypto.decode_access_token(settings, token, now)
    if decoded is None:
        return None
    user_id, session_id = decoded
    found = (db.execute(with_live_user(AuthSession).where(AuthSession.id == session_id))).first()
    if found is None:
        return None
    session, user = found
    if session.user_id != user_id or not _session_alive(session, now):
        return None
    return Identity(
        user, AuthInfo(kind="jwt", session_id=session.id, verified_at=session.verified_at)
    )


def _from_cookie(
    request: Request, db: Session, settings: Settings, token: str, now: datetime
) -> Identity | None:
    found = (
        db.execute(
            with_live_user(AuthSession).where(
                AuthSession.refresh_token_hash == crypto.hash_token(token),
                AuthSession.kind == "web",
            )
        )
    ).first()
    if found is None:
        return None
    session, user = found
    if not _session_alive(session, now):
        return None
    _check_csrf(request, settings, token)

    renewed: str | None = None
    if now - session.last_used_at >= _RENEW_AFTER:  # sliding expiry, at most one write per day
        session.last_used_at = now
        session.expires_at = now + timedelta(days=settings.session_ttl_days)
        renewed = token
    return Identity(
        user,
        AuthInfo(kind="cookie", session_id=session.id, verified_at=session.verified_at),
        cookie_token=renewed,
    )


async def authenticate(
    request: Request, response: Response, db: Session, now: datetime
) -> Identity | None:
    return await session_thread(
        request.app.state, db, _authenticate_and_commit, request, response, db, now
    )


def _authenticate_and_commit(
    request: Request, response: Response, db: Session, now: datetime
) -> Identity | None:
    """Authenticates in a transaction of its own: what it notes (a renewed session, a token's
    last use) is kept whatever the request does next, and the request's own work starts with no
    connection held, so a handler that waits on the network first holds none (M00 §3.4)."""
    identity = _authenticate(request, response, db, now)
    db.commit()
    return identity


def _authenticate(
    request: Request, response: Response, db: Session, now: datetime
) -> Identity | None:
    settings: Settings = request.app.state.settings
    authorization = request.headers.get("authorization", "")
    scheme, _, bearer = authorization.partition(" ")
    if scheme.lower() == "bearer" and bearer:
        # An explicit Bearer credential never falls back to the cookie.
        bearer = bearer.strip()
        if bearer.startswith(crypto.PAT_PREFIX):
            return _from_pat(db, bearer, now)
        return _from_jwt(db, settings, bearer, now)

    cookie = request.cookies.get(SESSION_COOKIE)
    if not cookie:
        return None
    identity = _from_cookie(request, db, settings, cookie, now)
    if identity is not None and identity.cookie_token is not None:
        session = db.get(AuthSession, identity.auth.session_id)
        if session is not None:
            set_session_cookies(response, settings, cookie, session.expires_at, now)
    return identity

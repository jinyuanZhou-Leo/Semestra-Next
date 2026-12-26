"""Business logic for sign-in, registration, sessions and account security (M01 §4)."""

import hmac
import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

import structlog
from sqlalchemy import exists, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from semestra.core.app_channel import AppChannel
from semestra.core.context import AnyCtx, Ctx, SyncCtx, own_session
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.i18n import render_email
from semestra.modules.auth import avatar, crypto, ratelimit
from semestra.modules.auth.google import GoogleClaims, GoogleVerifier
from semestra.modules.auth.mailer import Mailer, OutgoingEmail
from semestra.modules.auth.models import (
    AuthEmailChallenge,
    AuthIdentity,
    AuthPasskey,
    AuthPersonalAccessToken,
    AuthSession,
    AuthUser,
)
from semestra.modules.auth.schemas import (
    EmailStartResult,
    IdentityOut,
    SessionOut,
    TokenCreated,
    TokenOut,
    TokenPair,
    TokenScope,
    UserOut,
)

log = structlog.get_logger()

# Code that only reads the request (settings, clock, user) works with either kind of ctx.
CODE_TTL = timedelta(minutes=10)
RESEND_INTERVAL = timedelta(seconds=60)
# How long a checked code's token stays good for the step after it (profile, new password).
VERIFIED_TTL = timedelta(minutes=15)
REAUTH_WINDOW = timedelta(minutes=10)
# A Google ID token lives an hour and is not single-use: re-authenticating with one needs it to
# have just been issued, so a leaked token (e.g. the one from signing in) cannot be replayed.
REAUTH_GOOGLE_MAX_AGE = timedelta(minutes=5)
EMAIL_START_PER_EMAIL = (10, timedelta(hours=1))
EMAIL_START_PER_IP = (30, timedelta(hours=1))
LOGIN_PER_EMAIL = (10, timedelta(minutes=15))
LOGIN_PER_IP = (50, timedelta(minutes=15))
CHANGE_EMAIL_PER_USER = (10, timedelta(hours=1))
REAUTH_PASSWORD_PER_USER = (10, timedelta(minutes=15))
# Code checks per address across all its codes. Each code allows only 5 guesses, but new codes
# can be requested every few minutes, so without this cap a 6-digit code falls to slow guessing.
CODE_CHECK_PER_EMAIL = (20, timedelta(hours=24))
# Characters of a personal access token after its prefix kept to tell tokens apart in the list.
TOKEN_HINT_CHARS = 6

Client = Literal["web", "native"]
ChallengePurpose = Literal["continue", "reset_password", "change_email", "reauth"]


@dataclass(frozen=True)
class RequestMeta:
    ip: str | None
    user_agent: str | None


@dataclass
class AuthRuntime:
    """Per-app collaborators, kept on `app.state.auth_runtime` so tests can swap them."""

    mailer: Mailer
    google: GoogleVerifier


@dataclass
class SignedIn:
    user: AuthUser
    session: AuthSession
    token: str  # cookie value (web) or refresh token (native)
    client: Client


# --- users ----------------------------------------------------------------------------------


def user_by_id(db: Session, user_id: str) -> AuthUser | None:
    return db.get(AuthUser, user_id)


def active_user_ids(ctx: SyncCtx, user_ids: list[str], since: datetime) -> set[str]:
    """Which of these users used Semestra since `since`: a session or an access token of theirs
    was used (background work for an abandoned account can wait until it comes back)."""
    if not user_ids:
        return set()
    sessions = ctx.db.scalars(
        select(AuthSession.user_id).where(
            AuthSession.user_id.in_(user_ids), AuthSession.last_used_at >= since
        )
    )
    tokens = ctx.db.scalars(
        select(AuthPersonalAccessToken.user_id).where(
            AuthPersonalAccessToken.user_id.in_(user_ids),
            AuthPersonalAccessToken.last_used_at >= since,
        )
    )
    return {*sessions, *tokens}


def user_by_email(db: Session, email: str) -> AuthUser | None:
    return (
        db.execute(select(AuthUser).where(AuthUser.email == email, AuthUser.deleted_at.is_(None)))
    ).scalar_one_or_none()


def user_out(ctx: SyncCtx, user: AuthUser) -> UserOut:
    db = ctx.db
    in_app = ctx.auth is not None and ctx.auth.kind == "app"
    # The desktop app's server, also to a program that connects to it with a token.
    channel: AppChannel | None = getattr(ctx.state, "app_channel", None)
    identities = (
        (
            db.execute(
                select(AuthIdentity)
                .where(AuthIdentity.user_id == user.id)
                .order_by(AuthIdentity.created_at)
            )
        )
        .scalars()
        .all()
    )
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        avatar_url=user.avatar_url,
        locale=user.locale,
        has_password=user.password_hash is not None,
        has_passkey=db.scalar(select(exists().where(AuthPasskey.user_id == user.id))) or False,
        identities=[
            IdentityOut(provider="google", email=i.email, created_at=i.created_at)
            for i in identities
        ],
        signs_in=not in_app,
        reachable=channel is None,
        connectable=channel is None or channel.connect_origin is not None,
        connect_origin=channel.connect_origin if channel else None,
        created_at=user.created_at,
    )


def own_email(user: AuthUser) -> str:
    if user.email is None:
        raise AppError("auth.no_email", 409)
    return user.email


def _check_new_user(ctx: SyncCtx, email: str, password: str | None) -> None:
    if password is not None:
        crypto.validate_password(password, email)
    if user_by_email(ctx.db, email) is not None:
        raise AppError("auth.email_in_use", 409)


def _insert_user(
    ctx: SyncCtx,
    *,
    email: str,
    display_name: str,
    password_hash: str | None,
    avatar_url: str | None = None,
) -> AuthUser:
    user = AuthUser(
        email=email,
        email_verified_at=ctx.now,
        display_name=display_name,
        avatar_url=avatar_url,
        password_hash=password_hash,
        locale=ctx.locale,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(user)
    ctx.db.flush()
    return user


# --- email challenges -----------------------------------------------------------------------


def _send_later(
    ctx: SyncCtx,
    to: str | None,
    template: str,
    locale: str,
    params: dict[str, object],
    challenge_id: str | None = None,
) -> None:
    """Queues an email to go out once the request's transaction has committed; an account
    without an address gets none."""
    if to is None:
        return
    runtime: AuthRuntime = ctx.state.auth_runtime
    category = "auth_verification" if template.startswith("verification_code") else "auth_notice"
    message = OutgoingEmail(
        to,
        render_email(template, locale, params, web_origin=ctx.settings.public_web_origin),
        idempotency_key=challenge_id,
        tags=(("category", category), ("purpose", template)),
    )
    state = ctx.state

    async def deliver() -> None:
        try:
            message_id = await runtime.mailer.send(message)
            if challenge_id is not None and message_id:

                def note(db: Session) -> None:
                    db.execute(
                        update(AuthEmailChallenge)
                        .where(AuthEmailChallenge.id == challenge_id)
                        .values(provider_message_id=message_id)
                    )
                    db.commit()

                await own_session(state, note)
        except Exception:
            log.exception("email_send_failed", template=template)

    ctx.after_commit.append(deliver)


def start_challenge(
    ctx: SyncCtx,
    *,
    email: str,
    purpose: ChallengePurpose,
    meta: RequestMeta,
    user_id: str | None = None,
) -> EmailStartResult:
    """Creates and (after commit) emails a code. Same response whether or not the account exists."""
    s, db = ctx.settings, ctx.db
    count, window = EMAIL_START_PER_EMAIL
    ratelimit.hit(db, s, ctx.now, "email_start_email", email, limit=count, window=window)
    if meta.ip:
        count, window = EMAIL_START_PER_IP
        ratelimit.hit(
            db, s, ctx.now, "email_start_ip", ratelimit.network(meta.ip), limit=count, window=window
        )

    stmt = select(AuthEmailChallenge).where(
        AuthEmailChallenge.email == email,
        AuthEmailChallenge.purpose == purpose,
        AuthEmailChallenge.consumed_at.is_(None),
    )
    if user_id is not None:
        # Codes asked for by a signed-in user (`change_email`, `reauth`) are theirs alone:
        # another account asking for the same address must not touch them.
        stmt = stmt.where(AuthEmailChallenge.user_id == user_id)
    live = (db.execute(stmt.order_by(AuthEmailChallenge.last_sent_at.desc()))).scalars().all()
    if live and live[0].last_sent_at + RESEND_INTERVAL > ctx.now:
        wait = (live[0].last_sent_at + RESEND_INTERVAL - ctx.now).total_seconds()
        raise AppError("common.rate_limited", 429, retry_after_seconds=math.ceil(wait))
    for old in live:
        old.consumed_at = ctx.now  # only the newest code is valid

    existing = user_by_email(db, email)
    code = crypto.new_code()
    challenge = AuthEmailChallenge(
        id=new_id(),
        email=email,
        purpose=purpose,
        user_id=user_id,
        attempts=0,
        max_attempts=5,
        expires_at=ctx.now + CODE_TTL,
        last_sent_at=ctx.now,
        request_ip=meta.ip,
        user_agent=(meta.user_agent or "")[:512] or None,
        code_hash="",
    )
    challenge.code_hash = crypto.code_hash(s, challenge.id, code)
    db.add(challenge)

    locale = existing.locale if existing and existing.locale else ctx.locale
    # A reset code for an address without an account could never work: tell its owner that
    # instead. Only the mailbox sees the difference; the response stays the same.
    template = (
        "reset_password_no_account"
        if purpose == "reset_password" and existing is None
        else f"verification_code_{purpose}"
    )
    _send_later(
        ctx,
        email,
        template,
        locale,
        {
            "code": code,
            "minutes": int(CODE_TTL.total_seconds() // 60),
            "email": email,
            "login_url": f"{s.public_web_origin}/login",
        },
        challenge_id=challenge.id,
    )
    return EmailStartResult(
        resend_in_seconds=int(RESEND_INTERVAL.total_seconds()),
        expires_in_seconds=int(CODE_TTL.total_seconds()),
    )


def _check_code(
    ctx: SyncCtx,
    *,
    email: str,
    purpose: ChallengePurpose,
    code: str,
    user_id: str | None = None,
) -> AuthEmailChallenge:
    """Validates a code against the newest open challenge; counts wrong attempts."""
    stmt = select(AuthEmailChallenge).where(
        AuthEmailChallenge.email == email,
        AuthEmailChallenge.purpose == purpose,
        AuthEmailChallenge.consumed_at.is_(None),
        AuthEmailChallenge.verified_at.is_(None),
    )
    if user_id is not None:
        stmt = stmt.where(AuthEmailChallenge.user_id == user_id)
    challenge = (
        (ctx.db.execute(stmt.order_by(AuthEmailChallenge.last_sent_at.desc()))).scalars().first()
    )
    if challenge is None:
        raise AppError("auth.invalid_code", 400)
    if challenge.expires_at <= ctx.now:
        raise AppError("auth.code_expired", 400)
    # Only checks against a live code count, so requests for an address with no pending code
    # cannot lock its owner out without a single email reaching them.
    count, window = CODE_CHECK_PER_EMAIL
    ratelimit.hit(
        ctx.db, ctx.settings, ctx.now, "code_check_email", email, limit=count, window=window
    )
    # Every guess is counted by one atomic UPDATE *before* the code is compared, so a burst of
    # parallel guesses cannot get more than `max_attempts` comparisons.
    claimed = (
        ctx.db.execute(
            update(AuthEmailChallenge)
            .where(
                AuthEmailChallenge.id == challenge.id,
                AuthEmailChallenge.attempts < AuthEmailChallenge.max_attempts,
                AuthEmailChallenge.consumed_at.is_(None),
            )
            .values(attempts=AuthEmailChallenge.attempts + 1)
            .returning(AuthEmailChallenge.attempts)
            .execution_options(synchronize_session=False)
        )
    ).first()
    if claimed is None:
        raise AppError("auth.too_many_attempts", 429)
    ctx.db.commit()  # the attempt counts even if the request fails later
    expected = crypto.code_hash(ctx.settings, challenge.id, code)
    if not hmac.compare_digest(challenge.code_hash, expected):
        used_up = claimed.attempts >= challenge.max_attempts
        if used_up:
            challenge.consumed_at = ctx.now  # the code is void after the last miss
            ctx.db.commit()
        raise AppError(
            "auth.too_many_attempts" if used_up else "auth.invalid_code", 429 if used_up else 400
        )
    return challenge


# --- sessions -------------------------------------------------------------------------------


def create_session(ctx: SyncCtx, user: AuthUser, client: Client, meta: RequestMeta) -> SignedIn:
    s = ctx.settings
    web = client == "web"
    token = crypto.new_token(crypto.SESSION_PREFIX if web else crypto.REFRESH_PREFIX)
    ttl = timedelta(days=s.session_ttl_days if web else s.refresh_token_ttl_days)
    session = AuthSession(
        user_id=user.id,
        kind=client,
        refresh_token_hash=crypto.hash_token(token),
        user_agent=(meta.user_agent or "")[:512] or None,
        ip=meta.ip,
        created_at=ctx.now,
        verified_at=ctx.now,
        last_used_at=ctx.now,
        expires_at=ctx.now + ttl,
    )
    ctx.db.add(session)
    ctx.db.flush()
    return SignedIn(user, session, token, client)


def token_pair(ctx: AnyCtx, signed_in: SignedIn) -> TokenPair:
    s = ctx.settings
    return TokenPair(
        access_token=crypto.issue_access_token(s, signed_in.user.id, signed_in.session.id, ctx.now),
        refresh_token=signed_in.token,
        expires_in=s.access_token_ttl_seconds,
    )


def revoke_sessions(
    db: Session, user_id: str, now: datetime, *, except_id: str | None = None
) -> None:
    stmt = (
        update(AuthSession)
        .where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    if except_id is not None:
        stmt = stmt.where(AuthSession.id != except_id)
    db.execute(stmt)


def end_session_by_token(ctx: SyncCtx, cookie_token: str | None) -> None:
    """Ends the web session this cookie value belongs to, whichever account it is."""
    if not cookie_token:
        return
    ctx.db.execute(
        update(AuthSession)
        .where(
            AuthSession.refresh_token_hash == crypto.hash_token(cookie_token),
            AuthSession.kind == "web",
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=ctx.now)
    )


def revoke_all_for_user(db: Session, user_id: str, now: datetime) -> None:
    """Revokes every session and personal access token (used by account deletion, M13)."""
    revoke_sessions(db, user_id, now)
    revoke_tokens(db, user_id, now)


# A rotated-out refresh token presented this soon after its rotation is a concurrent request
# that lost the race; later reuse means the token was copied and revokes the session.
REFRESH_REUSE_GRACE = timedelta(seconds=10)


def refresh_native(ctx: SyncCtx, refresh_token: str, meta: RequestMeta) -> SignedIn:
    """Rotates a native refresh token. Reusing a rotated token revokes the whole session."""
    digest = crypto.hash_token(refresh_token)
    expired = AppError("auth.session_expired", 401)
    session = (
        ctx.db.execute(
            select(AuthSession).where(
                AuthSession.refresh_token_hash == digest, AuthSession.kind == "native"
            )
        )
    ).scalar_one_or_none()
    if session is None:
        replayed = (
            ctx.db.execute(
                select(AuthSession).where(AuthSession.previous_refresh_token_hash == digest)
            )
        ).scalar_one_or_none()
        if replayed is not None and replayed.revoked_at is None:
            if ctx.now - replayed.last_used_at < REFRESH_REUSE_GRACE:
                # Sent together with the refresh that rotated it (several app requests at once):
                # a lost race, not a stolen token.
                raise expired
            replayed.revoked_at = ctx.now
            ctx.db.commit()
            log.warning("refresh_token_replay", session_id=replayed.id, user_id=replayed.user_id)
        raise expired
    user = ctx.db.get(AuthUser, session.user_id)
    if session.revoked_at is not None or session.expires_at <= ctx.now:
        raise expired
    if user is None or user.deleted_at is not None:
        raise expired

    new_token = crypto.new_token(crypto.REFRESH_PREFIX)
    # Claim the current token atomically: of several concurrent refreshes with the same token,
    # exactly one rotates it; the rest lose here and get a plain 401 (not a replay revocation).
    try:
        claimed = (
            ctx.db.execute(
                update(AuthSession)
                .where(AuthSession.id == session.id, AuthSession.refresh_token_hash == digest)
                .values(
                    refresh_token_hash=crypto.hash_token(new_token),
                    previous_refresh_token_hash=digest,
                    last_used_at=ctx.now,
                    expires_at=ctx.now + timedelta(days=ctx.settings.refresh_token_ttl_days),
                    user_agent=meta.user_agent[:512] if meta.user_agent else session.user_agent,
                )
                .returning(AuthSession.id)
                .execution_options(synchronize_session=False)
            )
        ).first()
    except OperationalError:  # SQLite refuses the write when a concurrent rotation committed first
        ctx.db.rollback()
        raise expired from None
    if claimed is None:
        raise expired
    ctx.db.refresh(session)
    return SignedIn(user, session, new_token, "native")


# --- flows ----------------------------------------------------------------------------------


def notify_new_sign_in(ctx: SyncCtx, signed_in: SignedIn, meta: RequestMeta) -> None:
    user = signed_in.user
    # Pushed to the account's other devices (M18); the email is the instance's choice.
    data = {"session_id": signed_in.session.id, "user_agent": meta.user_agent}
    events.publish(ctx, "auth.session.created", data, user_id=user.id)
    if not ctx.settings.notify_new_sign_in:
        return
    _send_later(
        ctx,
        user.email,
        "new_sign_in",
        user.locale or ctx.locale,
        {
            "name": user.display_name,
            "time": ctx.now.strftime("%Y-%m-%d %H:%M"),
            "device": meta.user_agent or "-",
            "ip": meta.ip or "-",
            "settings_url": f"{ctx.settings.public_web_origin}/?settings=account/account#sessions",
        },
    )


def verify_email_code(
    ctx: SyncCtx, email: str, code: str, client: Client, meta: RequestMeta
) -> tuple[SignedIn | None, str | None]:
    """§4.1 step 2: (signed_in, None) for an existing account, (None, token) for a new one."""
    challenge = _check_code(ctx, email=email, purpose="continue", code=code)
    user = user_by_email(ctx.db, email)
    if user is not None:
        challenge.verified_at = challenge.consumed_at = ctx.now
        if user.email_verified_at is None:
            user.email_verified_at = ctx.now
        signed_in = create_session(ctx, user, client, meta)
        notify_new_sign_in(ctx, signed_in, meta)
        return signed_in, None
    return None, _issue_verified_token(ctx, challenge, crypto.REGISTRATION_PREFIX)


def _issue_verified_token(ctx: SyncCtx, challenge: AuthEmailChallenge, prefix: str) -> str:
    """Marks a checked code as verified and returns the token that carries it to the next step.

    The code is spent once here, so whatever the next step rejects (a weak password, a missing
    name) can be fixed and sent again without a new code.
    """
    token = crypto.new_token(prefix)
    challenge.verified_at = ctx.now
    challenge.verification_token_hash = crypto.hash_token(token)
    return token


def _verified_challenge(
    ctx: SyncCtx, token: str, purpose: ChallengePurpose, expired_code: str
) -> AuthEmailChallenge:
    challenge = (
        ctx.db.execute(
            select(AuthEmailChallenge).where(
                AuthEmailChallenge.verification_token_hash == crypto.hash_token(token),
                AuthEmailChallenge.purpose == purpose,
                AuthEmailChallenge.consumed_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    if (
        challenge is None
        or challenge.verified_at is None
        or challenge.verified_at + VERIFIED_TTL <= ctx.now
    ):
        raise AppError(expired_code, 400)
    return challenge


def _create_user(
    ctx: SyncCtx, *, email: str, display_name: str, avatar_url: str | None = None
) -> AuthUser:
    """A user without a password (signing up with Google)."""
    _check_new_user(ctx, email, None)
    return _insert_user(
        ctx, email=email, display_name=display_name, password_hash=None, avatar_url=avatar_url
    )


def _registration_challenge(
    ctx: SyncCtx, registration_token: str, password: str | None
) -> AuthEmailChallenge:
    challenge = _verified_challenge(
        ctx, registration_token, "continue", "auth.registration_expired"
    )
    _check_new_user(ctx, challenge.email, password)
    return challenge


def _register(
    ctx: SyncCtx,
    challenge: AuthEmailChallenge,
    display_name: str,
    password_hash: str | None,
    client: Client,
    meta: RequestMeta,
) -> SignedIn:
    user = _insert_user(
        ctx, email=challenge.email, display_name=display_name, password_hash=password_hash
    )
    challenge.consumed_at = ctx.now
    return create_session(ctx, user, client, meta)


async def complete_registration(
    ctx: Ctx,
    registration_token: str,
    display_name: str,
    password: str | None,
    client: Client,
    meta: RequestMeta,
) -> SignedIn:
    challenge = await ctx.run(_registration_challenge, registration_token, password)
    password_hash = await crypto.hash_password(password) if password is not None else None
    return await ctx.run(_register, challenge, display_name, password_hash, client, meta)


def _login_lookup(ctx: SyncCtx, email: str, meta: RequestMeta) -> AuthUser | None:
    s, db = ctx.settings, ctx.db
    count, window = LOGIN_PER_EMAIL
    ratelimit.hit(db, s, ctx.now, "login_email", email, limit=count, window=window)
    if meta.ip:
        count, window = LOGIN_PER_IP
        ratelimit.hit(
            db, s, ctx.now, "login_ip", ratelimit.network(meta.ip), limit=count, window=window
        )
    return user_by_email(db, email)


def _login_session(ctx: SyncCtx, user: AuthUser, client: Client, meta: RequestMeta) -> SignedIn:
    signed_in = create_session(ctx, user, client, meta)
    notify_new_sign_in(ctx, signed_in, meta)
    return signed_in


async def login_with_password(
    ctx: Ctx, email: str, password: str, client: Client, meta: RequestMeta
) -> SignedIn:
    user = await ctx.run(_login_lookup, email, meta)
    ok = await crypto.verify_password(password, user.password_hash if user else None)
    if not ok or user is None or user.password_hash is None:
        raise AppError("auth.invalid_credentials", 401)
    if crypto.needs_rehash(user.password_hash):
        user.password_hash = await crypto.hash_password(password)
    return await ctx.run(_login_session, user, client, meta)


def _after_password_change(ctx: SyncCtx, user: AuthUser) -> None:
    _send_later(
        ctx,
        user.email,
        "password_changed",
        user.locale or ctx.locale,
        {
            "name": user.display_name,
            "reset_url": f"{ctx.settings.public_web_origin}/login/reset",
        },
    )


def verify_reset_code(ctx: SyncCtx, email: str, code: str) -> str:
    """§4.4 step 2: a correct code becomes a reset token for choosing the new password."""
    challenge = _check_code(ctx, email=email, purpose="reset_password", code=code)
    if user_by_email(ctx.db, email) is None:
        # The account went away after the code was sent: indistinguishable from a bad code.
        challenge.consumed_at = ctx.now
        ctx.db.commit()
        raise AppError("auth.invalid_code", 400)
    return _issue_verified_token(ctx, challenge, crypto.RESET_PREFIX)


def _reset_challenge(ctx: SyncCtx, reset_token: str, new_password: str) -> AuthUser:
    challenge = _verified_challenge(ctx, reset_token, "reset_password", "auth.reset_expired")
    user = user_by_email(ctx.db, challenge.email)
    if user is None:
        raise AppError("auth.reset_expired", 400)
    crypto.validate_password(new_password, user.email)
    challenge.consumed_at = ctx.now
    return user


def _reset(
    ctx: SyncCtx, user: AuthUser, password_hash: str, client: Client, meta: RequestMeta
) -> SignedIn:
    user.password_hash = password_hash
    if user.email_verified_at is None:
        user.email_verified_at = ctx.now
    # Whoever knew the old password may have left a token behind: everything goes.
    revoke_all_for_user(ctx.db, user.id, ctx.now)
    _after_password_change(ctx, user)
    return create_session(ctx, user, client, meta)


async def reset_password(
    ctx: Ctx, reset_token: str, new_password: str, client: Client, meta: RequestMeta
) -> SignedIn:
    user = await ctx.run(_reset_challenge, reset_token, new_password)
    password_hash = await crypto.hash_password(new_password)
    return await ctx.run(_reset, user, password_hash, client, meta)


def login_with_google(
    ctx: SyncCtx, claims: GoogleClaims, client: Client, meta: RequestMeta
) -> SignedIn:
    """§4.3: by identity subject, else by verified email (auto-link), else a new account."""
    db = ctx.db
    identity = (
        db.execute(
            select(AuthIdentity).where(
                AuthIdentity.provider == "google", AuthIdentity.subject == claims.subject
            )
        )
    ).scalar_one_or_none()
    user = db.get(AuthUser, identity.user_id) if identity else None
    if user is not None and user.deleted_at is not None:
        # The Google account belongs to a deleted user: never fall through to provisioning.
        raise AppError("auth.invalid_credentials", 401)
    if user is None:
        user = user_by_email(db, claims.email)
        if user is None:
            user = _create_user(
                ctx,
                email=claims.email,
                display_name=claims.name or claims.email.split("@")[0],
                avatar_url=claims.picture,
            )
        if identity is None:
            db.add(
                AuthIdentity(
                    user_id=user.id,
                    provider="google",
                    subject=claims.subject,
                    email=claims.email,
                    created_at=ctx.now,
                )
            )
        if user.email_verified_at is None:
            user.email_verified_at = ctx.now  # Google verified this address
    elif identity is not None:
        identity.email = claims.email  # the Google account's address may have changed
    signed_in = create_session(ctx, user, client, meta)
    notify_new_sign_in(ctx, signed_in, meta)
    return signed_in


def logout(ctx: SyncCtx) -> None:
    # The desktop app's session is not signed in to, so there is nothing to sign out of.
    if ctx.auth and ctx.auth.session_id and ctx.auth.kind != "app":
        ctx.db.execute(
            update(AuthSession)
            .where(AuthSession.id == ctx.auth.session_id, AuthSession.revoked_at.is_(None))
            .values(revoked_at=ctx.now)
        )


def require_recent_auth(ctx: AnyCtx) -> None:
    """Sensitive account actions need this session to have proved who is using it in the last
    10 minutes: by signing in, or with one of the `reauth_*` checks below (M01 §4.5).

    Raises `auth.reauth_required`; the client then asks for the password, an emailed code or
    Google right where the user is, and sends the action again.
    """
    verified = ctx.auth.verified_at if ctx.auth else None
    if verified is None or ctx.now - verified > REAUTH_WINDOW:
        raise AppError("auth.reauth_required", 403)


def reauth_remaining(ctx: AnyCtx) -> int:
    """Seconds left before sensitive actions ask the user to confirm it's them again (0 = now)."""
    verified = ctx.auth.verified_at if ctx.auth else None
    if verified is None:
        return 0
    return max(0, math.floor((verified + REAUTH_WINDOW - ctx.now).total_seconds()))


def current_session_id(ctx: AnyCtx) -> str:
    # Personal access tokens have no session to verify; they cannot reach these anyway.
    if ctx.auth is None or ctx.auth.session_id is None:
        raise AppError("auth.reauth_required", 403)
    return ctx.auth.session_id


def mark_verified(ctx: SyncCtx, session_id: str) -> None:
    ctx.db.execute(
        update(AuthSession).where(AuthSession.id == session_id).values(verified_at=ctx.now)
    )


def _reauth_password_limit(ctx: SyncCtx, user_id: str) -> None:
    count, window = REAUTH_PASSWORD_PER_USER
    ratelimit.hit(
        ctx.db, ctx.settings, ctx.now, "reauth_password_user", user_id, limit=count, window=window
    )


async def reauth_with_password(ctx: Ctx, password: str) -> None:
    user = require_user(ctx)
    session_id = current_session_id(ctx)
    await ctx.run(_reauth_password_limit, user.id)
    if not await crypto.verify_password(password, user.password_hash):
        raise AppError("auth.wrong_password", 400)
    await ctx.run(mark_verified, session_id)


def reauth_email_start(ctx: SyncCtx) -> EmailStartResult:
    """Emails a code to the account's own address; works for every account."""
    user = require_user(ctx)
    current_session_id(ctx)
    meta = RequestMeta(ip=None, user_agent=None)
    email = own_email(user)
    return start_challenge(ctx, email=email, purpose="reauth", meta=meta, user_id=user.id)


def reauth_email_verify(ctx: SyncCtx, code: str) -> None:
    user = require_user(ctx)
    session_id = current_session_id(ctx)
    challenge = _check_code(
        ctx, email=own_email(user), purpose="reauth", code=code, user_id=user.id
    )
    challenge.verified_at = challenge.consumed_at = ctx.now
    mark_verified(ctx, session_id)


def reauth_with_google(ctx: SyncCtx, claims: GoogleClaims) -> None:
    """The Google account must be the one linked to this user, not just any signed-in one."""
    user = require_user(ctx)
    session_id = current_session_id(ctx)
    issued = claims.issued_at
    if issued is None or not ctx.now - REAUTH_GOOGLE_MAX_AGE <= issued <= ctx.now + timedelta(
        minutes=1
    ):
        raise AppError("auth.google_invalid_token", 401)
    linked = (
        ctx.db.execute(
            select(AuthIdentity.id).where(
                AuthIdentity.user_id == user.id,
                AuthIdentity.provider == "google",
                AuthIdentity.subject == claims.subject,
            )
        )
    ).scalar_one_or_none()
    if linked is None:
        raise AppError("auth.identity_mismatch", 403)
    mark_verified(ctx, session_id)


def revoke_tokens(db: Session, user_id: str, now: datetime) -> None:
    db.execute(
        update(AuthPersonalAccessToken)
        .where(
            AuthPersonalAccessToken.user_id == user_id,
            AuthPersonalAccessToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )


# --- account management (capabilities) ------------------------------------------------------


def _replace_avatar(ctx: SyncCtx, user: AuthUser, new_url: str) -> UserOut:
    avatar.discard_after_commit(ctx, user.avatar_url)
    user.avatar_url = new_url
    ctx.db.flush()
    return user_out(ctx, user)


async def upload_avatar(ctx: Ctx, raw: bytes) -> UserOut:
    user = require_user(ctx)
    new_url = await avatar.store(ctx, user.id, raw)
    return await ctx.run(_replace_avatar, user, new_url)


def update_profile(
    ctx: SyncCtx, display_name: str | None, avatar_url: str | None, *, set_avatar: bool
) -> UserOut:
    user = require_user(ctx)
    if display_name is not None:
        user.display_name = display_name
    if set_avatar and avatar_url != user.avatar_url:
        avatar.discard_after_commit(ctx, user.avatar_url)
        user.avatar_url = avatar_url
    ctx.db.flush()
    return user_out(ctx, user)


def set_locale_cache(ctx: AnyCtx, locale: str | None) -> None:
    """Keep `auth_users.locale` (read for emails and request locale) equal to the M11 preference."""
    require_user(ctx).locale = locale


def require_user(ctx: AnyCtx) -> AuthUser:
    if ctx.user is None:
        raise AppError("common.unauthenticated", 401)
    return ctx.user


def _password_change_limit(ctx: SyncCtx, user_id: str) -> None:
    ratelimit.hit(
        ctx.db,
        ctx.settings,
        ctx.now,
        "password_change_user",
        user_id,
        limit=10,
        window=timedelta(minutes=15),
    )


def _password_changed(ctx: SyncCtx, user: AuthUser) -> UserOut:
    revoke_sessions(ctx.db, user.id, ctx.now, except_id=ctx.auth.session_id if ctx.auth else None)
    revoke_tokens(ctx.db, user.id, ctx.now)
    _after_password_change(ctx, user)
    ctx.db.flush()
    return user_out(ctx, user)


async def change_password(ctx: Ctx, current_password: str | None, new_password: str) -> UserOut:
    user = require_user(ctx)
    if user.password_hash is not None:
        await ctx.run(_password_change_limit, user.id)
        if current_password is None or not await crypto.verify_password(
            current_password, user.password_hash
        ):
            raise AppError("auth.invalid_credentials", 401)
    else:
        require_recent_auth(ctx)
    crypto.validate_password(new_password, user.email)
    user.password_hash = await crypto.hash_password(new_password)
    return await ctx.run(_password_changed, user)


def change_email_start(ctx: SyncCtx, new_email: str, meta: RequestMeta) -> EmailStartResult:
    user = require_user(ctx)
    require_recent_auth(ctx)
    if new_email == user.email:
        raise AppError("auth.email_in_use", 409)
    if user_by_email(ctx.db, new_email) is not None:
        raise AppError("auth.email_in_use", 409)
    # Capabilities carry no client IP, so cap the signed-in user instead: otherwise one account
    # could mail arbitrarily many different addresses.
    count, window = CHANGE_EMAIL_PER_USER
    ratelimit.hit(
        ctx.db, ctx.settings, ctx.now, "change_email_user", user.id, limit=count, window=window
    )
    return start_challenge(ctx, email=new_email, purpose="change_email", meta=meta, user_id=user.id)


def change_email_confirm(ctx: SyncCtx, code: str) -> UserOut:
    user = require_user(ctx)
    pending = (
        (
            ctx.db.execute(
                select(AuthEmailChallenge)
                .where(
                    AuthEmailChallenge.user_id == user.id,
                    AuthEmailChallenge.purpose == "change_email",
                    AuthEmailChallenge.consumed_at.is_(None),
                    AuthEmailChallenge.verified_at.is_(None),
                )
                .order_by(AuthEmailChallenge.last_sent_at.desc())
            )
        )
        .scalars()
        .first()
    )
    if pending is None:
        raise AppError("auth.invalid_code", 400)
    challenge = _check_code(
        ctx, email=pending.email, purpose="change_email", code=code, user_id=user.id
    )
    if user_by_email(ctx.db, challenge.email) is not None:
        raise AppError("auth.email_in_use", 409)
    challenge.verified_at = challenge.consumed_at = ctx.now
    old_email = user.email
    user.email = challenge.email
    user.email_verified_at = ctx.now
    revoke_sessions(ctx.db, user.id, ctx.now, except_id=ctx.auth.session_id if ctx.auth else None)
    # The old address is the one place the real owner still hears about a takeover.
    _send_later(
        ctx,
        old_email,
        "email_changed",
        user.locale or ctx.locale,
        {"name": user.display_name, "new_email": user.email},
    )
    ctx.db.flush()
    return user_out(ctx, user)


def link_google(ctx: SyncCtx, claims: GoogleClaims) -> UserOut:
    user = require_user(ctx)
    # A new sign-in method is a way back into the account (and into `reauth_with_google`).
    require_recent_auth(ctx)
    identity = (
        ctx.db.execute(
            select(AuthIdentity).where(
                AuthIdentity.provider == "google", AuthIdentity.subject == claims.subject
            )
        )
    ).scalar_one_or_none()
    if identity is not None and identity.user_id != user.id:
        raise AppError("auth.identity_in_use", 409)
    if identity is None:
        ctx.db.add(
            AuthIdentity(
                user_id=user.id,
                provider="google",
                subject=claims.subject,
                email=claims.email,
                created_at=ctx.now,
            )
        )
    if user.avatar_url is None and claims.picture:
        user.avatar_url = claims.picture
    ctx.db.flush()
    return user_out(ctx, user)


def unlink_google(ctx: SyncCtx) -> UserOut:
    """Always allowed: the email code is a login method that cannot be removed."""
    user = require_user(ctx)
    identities = (
        (
            ctx.db.execute(
                select(AuthIdentity).where(
                    AuthIdentity.user_id == user.id, AuthIdentity.provider == "google"
                )
            )
        )
        .scalars()
        .all()
    )
    for identity in identities:
        ctx.db.delete(identity)
    ctx.db.flush()
    return user_out(ctx, user)


def list_sessions(ctx: SyncCtx) -> list[SessionOut]:
    user = require_user(ctx)
    rows = (
        (
            ctx.db.execute(
                select(AuthSession)
                .where(
                    AuthSession.user_id == user.id,
                    AuthSession.kind != "app",
                    AuthSession.revoked_at.is_(None),
                    AuthSession.expires_at > ctx.now,
                )
                .order_by(AuthSession.last_used_at.desc())
            )
        )
        .scalars()
        .all()
    )
    current = ctx.auth.session_id if ctx.auth else None
    return [
        SessionOut(
            id=r.id,
            kind="web" if r.kind == "web" else "native",
            user_agent=r.user_agent,
            ip=r.ip,
            created_at=r.created_at,
            last_used_at=r.last_used_at,
            expires_at=r.expires_at,
            current=r.id == current,
        )
        for r in rows
    ]


def revoke_session(ctx: SyncCtx, session_id: str) -> None:
    user = require_user(ctx)
    session = ctx.db.get(AuthSession, session_id)
    if session is None or session.user_id != user.id:
        raise not_found("session", session_id)
    if session.revoked_at is None:
        session.revoked_at = ctx.now


def revoke_other_sessions(ctx: SyncCtx) -> None:
    user = require_user(ctx)
    revoke_sessions(ctx.db, user.id, ctx.now, except_id=ctx.auth.session_id if ctx.auth else None)


def _token_out(row: AuthPersonalAccessToken) -> TokenOut:
    return TokenOut(
        id=row.id,
        kind="oauth" if row.kind == "oauth" else "token",
        name=row.name,
        prefix=row.prefix,
        app="chatgpt" if row.app == "chatgpt" else "claude" if row.app == "claude" else None,
        scopes=[s for s in row.scopes if s in ("read", "write")],
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        expires_at=row.expires_at,
    )


def list_tokens(ctx: SyncCtx) -> list[TokenOut]:
    user = require_user(ctx)
    rows = (
        (
            ctx.db.execute(
                select(AuthPersonalAccessToken)
                .where(
                    AuthPersonalAccessToken.user_id == user.id,
                    AuthPersonalAccessToken.revoked_at.is_(None),
                )
                .order_by(AuthPersonalAccessToken.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    return [_token_out(r) for r in rows]


def token_name(ctx: SyncCtx, token_id: str) -> str | None:
    """The name the user gave one of their tokens (revoked ones included)."""
    return ctx.db.scalar(
        select(AuthPersonalAccessToken.name).where(
            AuthPersonalAccessToken.id == token_id,
            AuthPersonalAccessToken.user_id == ctx.user_id,
        )
    )


def create_token(
    ctx: SyncCtx,
    name: str,
    scopes: list[TokenScope],
    expires_in_days: int | None,
) -> TokenCreated:
    user = require_user(ctx)
    # A token outlives the session that made it: a stolen cookie must not be able to mint one.
    require_recent_auth(ctx)
    plaintext = crypto.new_token(crypto.PAT_PREFIX)
    # `write` implies `read`; store the canonical set.
    canonical: list[TokenScope] = ["read", "write"] if "write" in scopes else ["read"]
    row = AuthPersonalAccessToken(
        user_id=user.id,
        name=name,
        token_hash=crypto.hash_token(plaintext),
        prefix=plaintext[: len(crypto.PAT_PREFIX) + TOKEN_HINT_CHARS],
        scopes=list(canonical),
        expires_at=ctx.now + timedelta(days=expires_in_days) if expires_in_days else None,
        created_at=ctx.now,
    )
    ctx.db.add(row)
    ctx.db.flush()
    return TokenCreated(**_token_out(row).model_dump(), token=plaintext)


def revoke_token(ctx: SyncCtx, token_id: str) -> None:
    user = require_user(ctx)
    row = ctx.db.get(AuthPersonalAccessToken, token_id)
    if row is None or row.user_id != user.id:
        raise not_found("token", token_id)
    if row.revoked_at is None:
        row.revoked_at = ctx.now

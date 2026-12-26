"""Account capabilities (M01 §5). Only `account.profile.get` is open to agents and MCP clients."""

from typing import Any

from pydantic import BaseModel, Field
from starlette.datastructures import State

from semestra.core.capability import Http, NoInput, capability
from semestra.core.context import AnyCtx, Ctx, SyncCtx, run_as_system
from semestra.core.events import events
from semestra.modules.auth import passkeys, service
from semestra.modules.auth.identity import app_account
from semestra.modules.auth.schemas import (
    Code,
    DisplayName,
    Email,
    EmailStartResult,
    PasskeyList,
    PasskeyOut,
    Password,
    SessionList,
    TokenCreated,
    TokenList,
    TokenScope,
    UserOut,
    WebAuthnOptions,
)

HTTP_ONLY = ("http",)

ACCOUNT_UPDATED = "auth.account.updated"
"""The profile or the sign-in methods (password, Google, passkeys) changed: other tabs show them."""


def _changed[T](ctx: AnyCtx, result: T) -> T:
    events.publish(ctx, ACCOUNT_UPDATED, {})
    return result


async def app_address_changed(state: State) -> None:
    """Every window of the desktop app shows where other programs connect
    (`UserOut.connect_origin`), and none of them asked for the change."""

    def tell(ctx: SyncCtx) -> None:
        if (user := app_account(ctx.db)) is not None:
            events.publish(ctx, ACCOUNT_UPDATED, {}, user_id=user.id)

    await run_as_system(state, None, tell)


def _meta(ctx: AnyCtx) -> service.RequestMeta:
    # Capabilities have no request object; the security-relevant IP is only needed for sign-in.
    return service.RequestMeta(ip=None, user_agent=None)


@capability(
    name="account.profile.get",
    summary="Get the signed-in user's account profile.",
    description="""Use when you need the user's name, email address or preferred language.
Do not use to read academic data; use the academics, grading or schedule capabilities.""",
    effect="read",
    http=Http("GET", "/account/me"),
    tags=("account",),
    agent_output_fields=("display_name", "email", "locale"),
)
def me_get(ctx: SyncCtx, inp: NoInput) -> UserOut:
    assert ctx.user is not None
    return service.user_out(ctx, ctx.user)


class ProfileUpdateInput(BaseModel):
    display_name: DisplayName | None = Field(default=None, description="New display name")
    avatar_url: str | None = Field(
        default=None,
        max_length=2048,
        pattern=r"^https://",
        description="HTTPS URL of the avatar image; send null to fall back to initials",
    )


@capability(
    name="account.profile.update",
    summary="Update the display name or avatar.",
    description="Change the signed-in user's profile. Not available to agents.",
    effect="write",
    http=Http("PATCH", "/account/profile"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def profile_update(ctx: SyncCtx, inp: ProfileUpdateInput) -> UserOut:
    return _changed(
        ctx,
        service.update_profile(
            ctx, inp.display_name, inp.avatar_url, set_avatar="avatar_url" in inp.model_fields_set
        ),
    )


class PasswordChangeInput(BaseModel):
    current_password: Password | None = Field(
        default=None, description="Current password; omit when the account has none yet"
    )
    new_password: Password = Field(description="The new password")


@capability(
    name="account.password.change",
    summary="Change or set the account password.",
    description="Change the password (or set the first one). Signs out all other sessions.",
    effect="write",
    http=Http("POST", "/account/password/change"),
    expose=HTTP_ONLY,
    tags=("account",),
)
async def password_change(ctx: Ctx, inp: PasswordChangeInput) -> UserOut:
    return _changed(ctx, await service.change_password(ctx, inp.current_password, inp.new_password))


class EmailChangeStartInput(BaseModel):
    new_email: Email = Field(description="The new email address; a code is sent to it")


@capability(
    name="account.email.change_start",
    summary="Start changing the account email.",
    description="Sends a verification code to the new address. Not available to agents.",
    effect="write",
    http=Http("POST", "/account/email/change-start"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def email_change_start(ctx: SyncCtx, inp: EmailChangeStartInput) -> EmailStartResult:
    return service.change_email_start(ctx, inp.new_email, _meta(ctx))


class EmailChangeConfirmInput(BaseModel):
    code: Code = Field(description="The 6-digit code sent to the new address")


@capability(
    name="account.email.change_confirm",
    summary="Confirm the new account email with its code.",
    description="Finishes an email change started with account.email.change_start.",
    effect="write",
    http=Http("POST", "/account/email/change-confirm"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def email_change_confirm(ctx: SyncCtx, inp: EmailChangeConfirmInput) -> UserOut:
    return _changed(ctx, service.change_email_confirm(ctx, inp.code))


class GoogleLinkInput(BaseModel):
    id_token: str = Field(max_length=4096, description="Google Identity Services ID token")


@capability(
    name="account.google.link",
    summary="Link a Google account to the signed-in user.",
    description="Links the Google account behind the given ID token. Not available to agents.",
    effect="write",
    http=Http("POST", "/account/google/link"),
    expose=HTTP_ONLY,
    tags=("account",),
)
async def google_link(ctx: Ctx, inp: GoogleLinkInput) -> UserOut:
    claims = await ctx.state.auth_runtime.google.verify(inp.id_token)
    return _changed(ctx, await ctx.run(service.link_google, claims))


@capability(
    name="account.google.unlink",
    summary="Unlink Google from the signed-in user.",
    description="Removes the Google sign-in. Email code sign-in always remains available.",
    effect="destructive",
    http=Http("POST", "/account/google/unlink"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def google_unlink(ctx: SyncCtx, inp: NoInput) -> UserOut:
    return _changed(ctx, service.unlink_google(ctx))


@capability(
    name="account.session.list",
    summary="List the signed-in devices.",
    description="Lists active sessions of the signed-in user. Not available to agents.",
    effect="read",
    http=Http("GET", "/account/sessions"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def sessions_list(ctx: SyncCtx, inp: NoInput) -> SessionList:
    return SessionList(items=service.list_sessions(ctx))


class SessionRevokeInput(BaseModel):
    session_id: str = Field(description="Id of the session to sign out")


class Revoked(BaseModel):
    ok: bool = True


@capability(
    name="account.session.revoke",
    summary="Sign out one device.",
    description="Revokes a session. Revoking the current session signs this browser out.",
    effect="destructive",
    http=Http("DELETE", "/account/sessions/{session_id}"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def sessions_revoke(ctx: SyncCtx, inp: SessionRevokeInput) -> Revoked:
    service.revoke_session(ctx, inp.session_id)
    return Revoked()


@capability(
    name="account.session.revoke_others",
    summary="Sign out all other devices.",
    description="Revokes every session except the current one.",
    effect="destructive",
    http=Http("POST", "/account/sessions/revoke-others"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def sessions_revoke_others(ctx: SyncCtx, inp: NoInput) -> Revoked:
    service.revoke_other_sessions(ctx)
    return Revoked()


@capability(
    name="account.token.list",
    summary="List personal access tokens.",
    description="Lists the user's non-revoked personal access tokens (never the secrets).",
    effect="read",
    http=Http("GET", "/account/tokens"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def tokens_list(ctx: SyncCtx, inp: NoInput) -> TokenList:
    return TokenList(items=service.list_tokens(ctx))


class TokenCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=60, description="A label, e.g. the client name")
    scopes: list[TokenScope] = Field(
        default_factory=lambda: ["read"],
        min_length=1,
        description="`read` allows read capabilities only; `write` also allows changes",
    )
    expires_in_days: int | None = Field(
        default=None, ge=1, le=3650, description="Lifetime in days; omit for no expiry"
    )


@capability(
    name="account.token.create",
    summary="Create a personal access token for an MCP client.",
    description="Creates a token. The plaintext is returned once and cannot be retrieved again.",
    effect="write",
    http=Http("POST", "/account/tokens"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def tokens_create(ctx: SyncCtx, inp: TokenCreateInput) -> TokenCreated:
    return service.create_token(ctx, inp.name.strip(), inp.scopes, inp.expires_in_days)


class TokenRevokeInput(BaseModel):
    id: str = Field(description="Id of the token to revoke")


@capability(
    name="account.token.revoke",
    summary="Revoke a personal access token.",
    description="Revokes the token immediately.",
    effect="destructive",
    http=Http("DELETE", "/account/tokens/{id}"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def tokens_revoke(ctx: SyncCtx, inp: TokenRevokeInput) -> Revoked:
    service.revoke_token(ctx, inp.id)
    return Revoked()


# --- re-authentication (M01 §4.5) ------------------------------------------------------------
# Sensitive actions (API tokens, email change, account deletion, a first password) answer
# `auth.reauth_required` when this session last proved who is using it over 10 minutes ago.
# Any one of these checks renews that for the current session, and the client retries.

REAUTH_NOTE = " Renews re-authentication for the current session. Not available to agents."


class ReauthStatus(BaseModel):
    remaining_seconds: int = Field(
        description="Seconds until sensitive actions ask to confirm it's you again (0: now)"
    )


@capability(
    name="account.reauth.status",
    summary="How long the current session stays confirmed.",
    description="Lets the client ask the user to confirm it's them before a sensitive action, "
    "instead of after it is refused. Not available to agents.",
    effect="read",
    http=Http("GET", "/account/reauth"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def reauth_status(ctx: SyncCtx, inp: NoInput) -> ReauthStatus:
    return ReauthStatus(remaining_seconds=service.reauth_remaining(ctx))


def _verified(ctx: AnyCtx) -> ReauthStatus:
    # The check just stamped the session; the window starts now.
    return ReauthStatus(remaining_seconds=int(service.REAUTH_WINDOW.total_seconds()))


class ReauthPasswordInput(BaseModel):
    password: Password = Field(description="The account password")


@capability(
    name="account.reauth.password",
    summary="Confirm it is you with the account password.",
    description="Checks the password." + REAUTH_NOTE,
    effect="write",
    http=Http("POST", "/account/reauth/password"),
    expose=HTTP_ONLY,
    tags=("account",),
)
async def reauth_password(ctx: Ctx, inp: ReauthPasswordInput) -> ReauthStatus:
    await service.reauth_with_password(ctx, inp.password)
    return _verified(ctx)


@capability(
    name="account.reauth.email_start",
    summary="Email a code to confirm it is you.",
    description="Sends a 6-digit code to the account's email address. Not available to agents.",
    effect="write",
    http=Http("POST", "/account/reauth/email-start"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def reauth_email_start(ctx: SyncCtx, inp: NoInput) -> EmailStartResult:
    return service.reauth_email_start(ctx)


class ReauthEmailVerifyInput(BaseModel):
    code: Code = Field(description="The 6-digit code from account.reauth.email_start")


@capability(
    name="account.reauth.email_verify",
    summary="Confirm it is you with the emailed code.",
    description="Checks the code sent by account.reauth.email_start." + REAUTH_NOTE,
    effect="write",
    http=Http("POST", "/account/reauth/email-verify"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def reauth_email_verify(ctx: SyncCtx, inp: ReauthEmailVerifyInput) -> ReauthStatus:
    service.reauth_email_verify(ctx, inp.code)
    return _verified(ctx)


@capability(
    name="account.reauth.google",
    summary="Confirm it is you with the linked Google account.",
    description="Checks a Google ID token for the account's linked Google sign-in." + REAUTH_NOTE,
    effect="write",
    http=Http("POST", "/account/reauth/google"),
    expose=HTTP_ONLY,
    tags=("account",),
)
async def reauth_google(ctx: Ctx, inp: GoogleLinkInput) -> ReauthStatus:
    claims = await ctx.state.auth_runtime.google.verify(inp.id_token)
    await ctx.run(service.reauth_with_google, claims)
    return _verified(ctx)


class ReauthPasskeyInput(BaseModel):
    credential: dict[str, Any] = Field(
        description="The browser's answer to account.reauth.passkey_options, as JSON"
    )


@capability(
    name="account.reauth.passkey_options",
    summary="Start confirming it is you with a passkey.",
    description="A WebAuthn challenge for one of the user's passkeys. Not available to agents.",
    effect="write",
    http=Http("POST", "/account/reauth/passkey-options"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def reauth_passkey_options(ctx: SyncCtx, inp: NoInput) -> WebAuthnOptions:
    return passkeys.reauth_options(ctx)


@capability(
    name="account.reauth.passkey",
    summary="Confirm it is you with a passkey.",
    description="Checks the answer to account.reauth.passkey_options." + REAUTH_NOTE,
    effect="write",
    http=Http("POST", "/account/reauth/passkey"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def reauth_passkey(ctx: SyncCtx, inp: ReauthPasskeyInput) -> ReauthStatus:
    passkeys.reauth(ctx, inp.credential)
    return _verified(ctx)


@capability(
    name="account.passkey.list",
    summary="List the user's passkeys.",
    description="Passkeys registered for signing in. Not available to agents.",
    effect="read",
    http=Http("GET", "/account/passkeys"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def passkey_list(ctx: SyncCtx, inp: NoInput) -> PasskeyList:
    return passkeys.list_passkeys(ctx)


@capability(
    name="account.passkey.register_options",
    summary="Start adding a passkey.",
    description="A WebAuthn creation challenge; needs a recent confirmation that it is the "
    "user. Not available to agents.",
    effect="write",
    http=Http("POST", "/account/passkeys/options"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def passkey_register_options(ctx: SyncCtx, inp: NoInput) -> WebAuthnOptions:
    return passkeys.register_options(ctx)


class PasskeyRegisterInput(BaseModel):
    credential: dict[str, Any] = Field(
        description="The browser's answer to account.passkey.register_options, as JSON"
    )
    device: str | None = Field(
        default=None,
        max_length=60,
        description="The browser and system it is added on, shown when no name is given",
    )


@capability(
    name="account.passkey.register",
    summary="Add a passkey.",
    description="Saves the credential created for account.passkey.register_options. "
    "Not available to agents.",
    effect="write",
    http=Http("POST", "/account/passkeys"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def passkey_register(ctx: SyncCtx, inp: PasskeyRegisterInput) -> PasskeyOut:
    return _changed(ctx, passkeys.register(ctx, inp.credential, inp.device))


class PasskeyRenameInput(BaseModel):
    passkey_id: str = Field(description="Id of the passkey")
    name: DisplayName = Field(description="New name")


@capability(
    name="account.passkey.rename",
    summary="Rename a passkey.",
    description="Changes the name shown in the list. Not available to agents.",
    effect="write",
    http=Http("PATCH", "/account/passkeys/{passkey_id}"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def passkey_rename(ctx: SyncCtx, inp: PasskeyRenameInput) -> PasskeyOut:
    return _changed(ctx, passkeys.rename(ctx, inp.passkey_id, inp.name))


class PasskeyDeleteInput(BaseModel):
    passkey_id: str = Field(description="Id of the passkey")


@capability(
    name="account.passkey.delete",
    summary="Remove a passkey.",
    description="It can no longer sign in. Not available to agents.",
    effect="destructive",
    http=Http("DELETE", "/account/passkeys/{passkey_id}"),
    expose=HTTP_ONLY,
    tags=("account",),
)
def passkey_delete(ctx: SyncCtx, inp: PasskeyDeleteInput) -> Revoked:
    passkeys.delete_passkey(ctx, inp.passkey_id)
    return _changed(ctx, Revoked())

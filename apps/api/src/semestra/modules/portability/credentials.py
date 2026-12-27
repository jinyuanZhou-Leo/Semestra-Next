"""The credentials of a backup (M13 §2.1): AI provider keys and LMS sign-ins, sealed with a
password the user chooses.

Everything else in a backup can be read by whoever has the file; these never can without the
password, which is kept nowhere: the request that names it seals (or opens) them at once, and jobs
only ever see the result. The key comes from the password with Argon2id (RFC 9106's second
recommended parameters), and AES-256-GCM both hides the credentials and tells a wrong password.

Each credential is sealed with where it is sent (`registry.Secret`): the rest of the backup can be
changed by whoever has the file, and a changed address must not receive the restored secret.

The parameters belong to `VERSION` and are not read from the file, so a made-up backup cannot ask
the server for more memory or time.
"""

import asyncio
import base64
import os
import unicodedata
import weakref

import anyio
from argon2.low_level import Type, hash_secret_raw
from cryptography.exceptions import InvalidTag
from cryptography.fernet import InvalidToken
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel, TypeAdapter, ValidationError

from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.core.security import decrypt, encrypt
from semestra.modules.portability.registry import Secret

VERSION = 1
SALT_BYTES = 16
NONCE_BYTES = 12
_PURPOSE = b"semestra-backup-credentials:1"

# module → id of the row they belong to → the secret.
Credentials = dict[str, dict[str, Secret]]
_CREDENTIALS = TypeAdapter(Credentials)

# Deriving a key takes 64 MiB, so one at a time in the whole process (its event loop).
_deriving: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, anyio.CapacityLimiter] = (
    weakref.WeakKeyDictionary()
)


class Sealed(BaseModel):
    """`credentials.json` in the archive; the values are base64."""

    version: int
    salt: str
    nonce: str
    data: str


def wrong_password() -> AppError:
    return AppError("portability.wrong_password", 400)


def _key(password: str, salt: bytes) -> bytes:
    # The same password typed on another system may arrive composed differently ("é").
    secret = unicodedata.normalize("NFC", password).encode()
    return hash_secret_raw(
        secret, salt, time_cost=3, memory_cost=64 * 1024, parallelism=4, hash_len=32, type=Type.ID
    )


def _seal(credentials: Credentials, password: str) -> str:
    salt, nonce = os.urandom(SALT_BYTES), os.urandom(NONCE_BYTES)
    data = AESGCM(_key(password, salt)).encrypt(
        nonce, _CREDENTIALS.dump_json(credentials), _PURPOSE
    )
    salt_, nonce_, data_ = (base64.b64encode(v).decode() for v in (salt, nonce, data))
    return Sealed(version=VERSION, salt=salt_, nonce=nonce_, data=data_).model_dump_json()


def _open(sealed: str, password: str) -> Credentials:
    damaged = AppError("portability.credentials_damaged", 400)
    try:
        box = Sealed.model_validate_json(sealed)
        salt, nonce, data = (
            base64.b64decode(v, validate=True) for v in (box.salt, box.nonce, box.data)
        )
    except ValidationError, ValueError:
        raise damaged from None
    if box.version != VERSION:
        raise AppError("portability.unsupported_version", 400, version=f"credentials {box.version}")
    if len(salt) != SALT_BYTES or len(nonce) != NONCE_BYTES:
        raise damaged
    try:
        plain = AESGCM(_key(password, salt)).decrypt(nonce, data, _PURPOSE)
    except InvalidTag:
        raise wrong_password() from None
    try:
        return _CREDENTIALS.validate_json(plain)
    except ValidationError:
        raise damaged from None


def _one_at_a_time() -> anyio.CapacityLimiter:
    loop = asyncio.get_running_loop()
    if loop not in _deriving:
        _deriving[loop] = anyio.CapacityLimiter(1)
    return _deriving[loop]


async def seal(credentials: Credentials, password: str) -> str:
    """Off the event loop: deriving the key takes about a tenth of a second."""
    return await anyio.to_thread.run_sync(_seal, credentials, password, limiter=_one_at_a_time())


async def open_sealed(sealed: str, password: str) -> Credentials:
    """Raises `portability.wrong_password` or `portability.credentials_damaged`."""
    return await anyio.to_thread.run_sync(_open, sealed, password, limiter=_one_at_a_time())


def keep(settings: Settings, credentials: Credentials) -> str:
    """Opened credentials as they wait for the import job: under this server's own key, like the
    credentials in use."""
    return encrypt(settings, _CREDENTIALS.dump_json(credentials).decode())


def kept(settings: Settings, value: str) -> Credentials:
    try:
        return _CREDENTIALS.validate_json(decrypt(settings, value))
    except InvalidToken:
        raise AppError("portability.import_not_ready", 409) from None

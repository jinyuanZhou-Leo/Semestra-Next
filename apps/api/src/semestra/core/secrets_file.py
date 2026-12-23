"""The keys a self-contained install makes for itself on its first start: `secrets.env` in the
data directory, which `Settings` reads (`core/config.py`). Used by the container entrypoint
(`python -m semestra.core.secrets_file <path>`) and the desktop app."""

import os
import secrets
import sys
from pathlib import Path


def ensure(path: Path) -> bool:
    """Writes new keys unless the file exists. True when it did."""
    from cryptography.fernet import Fernet

    if path.exists():
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    text = (
        f"SEMESTRA_SECRET_KEY={secrets.token_urlsafe(48)}\n"
        f"SEMESTRA_ENCRYPTION_KEY={Fernet.generate_key().decode()}\n"
    )
    # Whole or not at all: a file cut short would lock the user out of what they encrypt with it.
    partial = path.with_name(path.name + ".partial")
    partial.unlink(missing_ok=True)
    with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    partial.replace(path)
    return True


if __name__ == "__main__":
    if ensure(Path(sys.argv[1])):
        sys.stderr.write(
            f"semestra: generated {sys.argv[1]}. BACK THIS FILE UP: without "
            "SEMESTRA_ENCRYPTION_KEY the stored API keys of your users can no longer be "
            "decrypted.\n"
        )

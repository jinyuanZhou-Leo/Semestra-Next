import base64
import binascii
import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All configuration. Environment variables use the SEMESTRA_ prefix.

    Modules add their own settings here and document them in deploy/.env.example.
    """

    # `<DATA_DIR>/secrets.env` is where the container entrypoint stores generated keys
    # (SEMESTRA_AUTO_SECRETS); reading it here lets `docker exec ... semestra backup` and other
    # processes that bypass the entrypoint see the same keys. Real environment variables win.
    model_config = SettingsConfigDict(
        env_prefix="SEMESTRA_",
        env_file=(".env", Path(os.environ.get("SEMESTRA_DATA_DIR", "./data")) / "secrets.env"),
        extra="ignore",
        # An empty variable (`SEMESTRA_ENCRYPTION_KEY=` from .env.example) means "not set", so it
        # does not hide the generated key in secrets.env.
        env_ignore_empty=True,
        # Validation errors must not print SECRET_KEY / ENCRYPTION_KEY and other credentials.
        hide_input_in_errors=True,
    )

    env: Literal["dev", "test", "prod"] = "dev"
    log_level: str = "INFO"

    data_dir: Path = Path("./data")
    database_url: str = "sqlite:///./data/semestra.db"

    # SECRET_KEY signs tokens; ENCRYPTION_KEY (Fernet key) encrypts user-provided secrets.
    secret_key: str = "dev-only-secret-change-me-0123456789abcdef"  # noqa: S105
    encryption_key: str = ""

    public_web_origin: str = "http://localhost:5173"
    public_api_origin: str = "http://localhost:8000"
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173"])
    cookie_domain: str | None = None

    # Background jobs (M00 §3.7): worker tasks in the API process. Tests turn autostart off and
    # drive the queue themselves.
    job_concurrency: int = 2
    # Of those, how many may run bulk jobs (rebuilding vectors, model downloads) at once.
    job_bulk_concurrency: int = 1
    # Workers of their own for background jobs (the LMS course sync and the files it brings),
    # besides the ones above: the syncs wait on the network, so several courses sync at once;
    # reading the files they bring stays one at a time (`at_once`).
    job_background_concurrency: int = 3
    jobs_autostart: bool = True
    # Import the SDKs of the AI provider kinds in use in a thread after start (seconds of work
    # tests don't need).
    ai_warm_up: bool = True
    # Outbound requests to user-chosen hosts may reach private networks (self-hosting only).
    allow_private_egress: bool = False
    # Self-hosting only: connect Canvas by signing in on the school's own login page, through
    # the Canvas mobile app's OAuth client, for a refresh token that does not expire (M09 §2.3).
    lms_canvas_sign_in: bool = False
    # The shortest background LMS sync interval users may pick (M09 §4.1): shorter choices are
    # left out of the settings form, and a stored shorter one syncs at this interval.
    lms_sync_min_interval: Literal["15m", "30m", "1h", "6h", "1d"] = "15m"

    storage_local_root: Path = Path("./data/storage")
    user_storage_quota_bytes: int = 52_428_800
    # Largest single file a user may upload (M07 §4).
    files_max_upload_bytes: int = 26_214_400
    # Parsing runs in a child process with these limits, so a hostile file cannot stall a
    # worker or exhaust the API's memory (M07 §3.1).
    files_parse_timeout_seconds: float = 300
    files_parse_memory_bytes: int = 2_147_483_648
    # Local OCR of scanned pages (self-hosting, `semestra-api[ocr]`): PaddleOCR on ONNX Runtime,
    # CPU only, so it runs the same in Docker and natively on a Mac. Users can pick it (or one of
    # its models) for OCR when the extra is installed and this is on (the `-ocr` image does).
    local_ocr: bool = False
    # The model used when a user picks none, `<name>_det` + `<name>_rec`: PP-OCRv6_tiny|small|
    # medium or PP-OCRv5_mobile|server.
    local_ocr_model: str = "PP-OCRv6_medium"
    # OCR runs in a child process (one at a time); each page must be read within this much of the
    # one before (the first gets two more minutes to load the model); generous so a slow CPU still
    # finishes. No address-space limit:
    # ONNX Runtime reserves far more virtual memory than it uses.
    local_ocr_page_timeout_seconds: float = 60
    # CalDAV for to-do lists (self-hosting): Apple Reminders and other to-do apps add the server
    # as a CalDAV account and sync a Program's lists both ways (`modules/caldav`). The
    # self-hosting compose file turns it on.
    caldav: bool = False
    # Local embedding (self-hosting, `semestra-api[embedding]`): text embedding models on ONNX
    # Runtime in a long-lived child process. Users can pick one of the presets (or, with
    # `local_embedding_custom`, any Hugging Face model that has an ONNX export) when the extra is
    # installed and this is on (the `-local` image does).
    local_embedding: bool = False
    # Used when a user picks none: multilingual-e5-small | bge-m3 | qwen3-embedding-0.6b.
    local_embedding_model: str = "multilingual-e5-small"
    # Users may add Hugging Face models; files are shared by the whole server, so a busy
    # multi-user server may turn this off. Larger models are refused.
    local_embedding_custom: bool = True
    local_embedding_max_gb: float = 3
    # Where models are kept (default `<DATA_DIR>/models/embedding`).
    local_embedding_dir: Path | None = None
    # auto picks CUDA (the `local-cuda` extra) when it is there, otherwise the CPU.
    local_embedding_device: Literal["auto", "cpu", "cuda"] = "auto"
    # Inference threads (0 = half the cores, leaving the rest to the API).
    local_embedding_threads: int = 0
    # The child process exits after this long without a request, giving its memory back.
    local_embedding_idle_seconds: float = 600
    # How many models stay loaded at once (users who picked different models take turns without
    # reloading). Each costs its own memory: about 0.9 GB for e5-small, 1.6 GB for bge-m3.
    local_embedding_max_loaded: int = 2

    email_backend: Literal["console", "smtp", "resend"] = "console"
    email_from: str = "Semestra <no-reply@semestra.jyleo.cc>"
    email_reply_to: str = ""
    resend_api_key: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_starttls: bool = True
    google_client_id: str = ""

    # Auth (M01). None = derive from PUBLIC_API_ORIGIN (Secure when it is https).
    cookie_secure: bool | None = None
    session_ttl_days: int = 30
    access_token_ttl_seconds: int = 15 * 60
    refresh_token_ttl_days: int = 60
    # How many reverse proxies sit in front of the API; the client IP is taken from the
    # X-Forwarded-For entry that many hops from the right. 0 = ignore the header.
    trusted_proxy_hops: int = 0
    notify_new_sign_in: bool = False

    # AI (M06). A self-hosted instance may configure one provider every user shares; it is only
    # used when the user has configured nothing that serves the purpose.
    instance_ai_kind: Literal[
        "",
        "anthropic",
        "anthropic_compatible",
        "openai",
        "openai_compatible",
        "openai_responses",
        "gemini",
        "ollama",
    ] = ""
    instance_ai_base_url: str = ""
    instance_ai_chat_model: str = ""
    instance_ai_embedding_model: str = ""
    instance_ai_api_key: str = ""
    # Most requests sent to it at once (e.g. 1 for a small Ollama server); 0 = no limit.
    instance_ai_max_concurrency: int = 0
    # Dev only: write prompts and outputs to DATA_DIR/ai-debug/ (never in prod).
    ai_debug_log: bool = False

    # Deployment (M15)
    serve_web: bool = False  # all-in-one image: serve the built SPA from this process
    web_dist_dir: Path = Path("./web")
    sentry_dsn: str = ""  # empty disables error tracking
    # Share of requests and jobs whose trace is sent (0 turns tracing off); unset = 1.0 outside
    # prod and 0.1 in prod.
    sentry_traces_sample_rate: float | None = Field(default=None, ge=0, le=1)
    backup_dir: str = ""  # non-empty enables the built-in daily backup into this directory
    backup_keep: int = 7  # database snapshots to keep per database

    @field_validator("database_url")
    @classmethod
    def _synchronous_driver(cls, value: str) -> str:
        # Earlier versions named the asynchronous driver (`sqlite+aiosqlite://`), and
        # self-hosted `.env` files still do: the same database through the standard driver.
        # URL schemes are case-insensitive, and stray spaces are easy to leave in a `.env`.
        value = value.strip()
        prefix = "sqlite+aiosqlite:"
        if value[: len(prefix)].lower() == prefix:
            return "sqlite:" + value[len(prefix) :]
        return value

    @model_validator(mode="after")
    def _require_real_secrets_in_prod(self) -> Settings:
        if self.env == "prod" and (
            not self.secret_key or self.secret_key.startswith("dev-only") or not self.encryption_key
        ):
            raise ValueError("SEMESTRA_SECRET_KEY and SEMESTRA_ENCRYPTION_KEY must be set in prod")
        return self

    @model_validator(mode="after")
    def _check_encryption_key(self) -> Settings:
        # Fail at startup, not on the first saved API key or Canvas connection. Never echo it.
        if self.encryption_key:
            try:
                raw = base64.urlsafe_b64decode(self.encryption_key.encode())
            except binascii.Error, ValueError:
                raw = b""
            if len(raw) != 32:
                raise ValueError(
                    "SEMESTRA_ENCRYPTION_KEY is not a Fernet key (32 url-safe base64-encoded "
                    "bytes, 44 characters ending in '='). Generate one with `python -c \"from "
                    'cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.'
                )
        return self

    @model_validator(mode="after")
    def _require_resend_credentials(self) -> Settings:
        if self.email_backend == "resend" and not (self.resend_api_key and self.email_from):
            raise ValueError(
                "SEMESTRA_RESEND_API_KEY and SEMESTRA_EMAIL_FROM must be set when "
                "SEMESTRA_EMAIL_BACKEND=resend"
            )
        return self

    @property
    def is_prod(self) -> bool:
        return self.env == "prod"

    @property
    def use_secure_cookies(self) -> bool:
        if self.cookie_secure is not None:
            return self.cookie_secure
        return self.public_api_origin.startswith("https://")


@lru_cache
def get_settings() -> Settings:
    return Settings()

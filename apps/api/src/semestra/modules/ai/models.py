from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from semestra.core.db import Base, OwnedMixin, TimestampMixin, new_id


class AiProvider(Base, OwnedMixin, TimestampMixin):
    """A model provider the user connected with their own key (M06 §3).

    The instance-wide provider of a self-hosted deployment is not stored: it is built from the
    `SEMESTRA_INSTANCE_AI_*` environment variables (see `resolve.instance_provider`).
    """

    __tablename__ = "ai_providers"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String)
    display_name: Mapped[str] = mapped_column(String)
    base_url: Mapped[str | None] = mapped_column(String, default=None)
    api_key_encrypted: Mapped[str | None] = mapped_column(String, default=None)
    key_hint: Mapped[str | None] = mapped_column(String, default=None)
    capabilities: Mapped[list[str]] = mapped_column(JSON, default=list)
    enabled: Mapped[bool] = mapped_column(default=True)
    # Most requests sent to the provider at once; None = the default (`adapters.limits`).
    max_concurrency: Mapped[int | None] = mapped_column(Integer, default=None)
    # How long Anthropic keeps a conversation cached ("5m" or "1h"); other kinds ignore it.
    prompt_cache: Mapped[str] = mapped_column(String, default="5m", server_default="5m")
    last_checked_at: Mapped[datetime | None] = mapped_column(default=None)
    last_error_code: Mapped[str | None] = mapped_column(String, default=None)


class AiModelAssignment(Base):
    """Which model serves a purpose for a user. Deleting the provider deletes the row."""

    __tablename__ = "ai_model_assignments"

    user_id: Mapped[str] = mapped_column(
        String, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    purpose: Mapped[str] = mapped_column(String, primary_key=True)
    # Null only for OCR on a self-hosted install with local OCR: `model` then names a local
    # PaddleOCR model (`local_ocr.MODELS`).
    provider_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("ai_providers.id", ondelete="CASCADE"), index=True
    )
    # None with no provider: "Auto", kept for its `params`.
    model: Mapped[str | None] = mapped_column(String, default=None)
    # {temperature?, max_tokens?, reasoning_effort?}, validated by `schemas.ModelParams`. They
    # belong to the purpose: they stay when the model changes, and apply on "Auto" too.
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class AiUsageEvent(Base, OwnedMixin):
    """One model call: tokens and an estimated cost (M06 §3). Never the prompt or output."""

    __tablename__ = "ai_usage_events"
    __table_args__ = (Index("ix_ai_usage_events_user_created", "user_id", "created_at"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    purpose: Mapped[str] = mapped_column(String)
    provider_kind: Mapped[str] = mapped_column(String)
    model: Mapped[str] = mapped_column(String)
    source_module: Mapped[str] = mapped_column(String)
    source_ref: Mapped[str | None] = mapped_column(String, default=None)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cached_tokens: Mapped[int | None] = mapped_column(Integer, default=None)
    cache_write_tokens: Mapped[int | None] = mapped_column(Integer, default=None)
    cost_usd_estimate: Mapped[float | None] = mapped_column(Float, default=None)
    # Made with the server's own provider (the operator's key): shown in usage, but not the
    # user's money, so outside the monthly limit (`usage_limit`).
    instance: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String)  # 'ok' | 'error'
    error_code: Mapped[str | None] = mapped_column(String, default=None)
    created_at: Mapped[datetime] = mapped_column()

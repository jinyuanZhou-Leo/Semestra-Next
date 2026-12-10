from datetime import date, datetime
from typing import Annotated, Literal, get_args

from pydantic import BaseModel, Field, SecretStr, StringConstraints

from semestra.modules.ai.catalog import ProviderKind
from semestra.modules.ai.llm import ProviderCapability, Purpose

# Errors that say something about the provider itself: recorded on it (its card's status) and,
# for the provider serving a purpose, given as that purpose's `provider_error`. The interface
# has a word for each (`PROVIDER_ERROR_LABEL`), which the generated type keeps in step.
ProviderError = Literal[
    "ai.invalid_key", "ai.out_of_credit", "ai.provider_unreachable", "ai.provider_error"
]
PROVIDER_ERRORS: frozenset[str] = frozenset(get_args(ProviderError))

# --- providers ------------------------------------------------------------------------------


class Provider(BaseModel):
    id: str
    kind: ProviderKind
    display_name: str
    base_url: str | None
    # Masked key, e.g. "sk-…abcd"; the key itself is never returned.
    key_hint: str | None
    capabilities: list[ProviderCapability]
    # False for kinds whose capabilities are fixed (the user cannot edit them).
    capabilities_editable: bool
    enabled: bool
    # Most requests sent at once; None = the default (4).
    max_concurrency: int | None
    # How long conversations stay cached; only Anthropic offers the hour.
    prompt_cache: Literal["5m", "1h"]
    last_checked_at: datetime | None
    last_error_code: str | None
    created_at: datetime
    updated_at: datetime


class ProviderList(BaseModel):
    items: list[Provider]


class ProviderCreateInput(BaseModel):
    kind: ProviderKind = Field(description="Provider type.")
    display_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
    ] = Field(
        description="Name shown in the list (the client names an unnamed one after its type)."
    )
    base_url: str | None = Field(
        default=None,
        max_length=500,
        description="API base URL; required for the compatible kinds and ollama.",
    )
    api_key: SecretStr | None = Field(default=None, description="API key (stored encrypted).")
    capabilities: list[ProviderCapability] | None = Field(
        default=None,
        description="What the endpoint supports; only for the compatible kinds and ollama.",
    )


class ProviderUpdateInput(BaseModel):
    id: str = Field(description="Provider id.")
    display_name: str | None = Field(default=None, max_length=60, description="New name.")
    base_url: str | None = Field(default=None, max_length=500, description="New base URL.")
    api_key: SecretStr | None = Field(
        default=None, description="New API key; the provider is checked again before saving."
    )
    capabilities: list[ProviderCapability] | None = Field(
        default=None, description="New capabilities (compatible kinds and ollama only)."
    )
    enabled: bool | None = Field(default=None, description="Turn the provider on or off.")
    max_concurrency: int | None = Field(
        default=None,
        ge=1,
        le=32,
        description="Most requests sent to the provider at once; null for the default (4).",
    )
    prompt_cache: Literal["5m", "1h"] | None = Field(
        default=None,
        description=(
            "How long conversations stay cached (Anthropic only): an hour costs more to write and "
            "saves only when the user comes back after 5 to 60 minutes."
        ),
    )


class ProviderRef(BaseModel):
    id: str = Field(description="Provider id.")


class ProviderDeleted(BaseModel):
    id: str
    # Purposes whose model choice was removed with the provider.
    cleared_purposes: list[Purpose]


class ProviderCheck(BaseModel):
    ok: bool
    error_code: str | None
    checked_at: datetime


class ModelOption(BaseModel):
    id: str
    display_name: str | None = None
    kind: Literal["text", "embedding", "other"] | None = Field(
        default=None,
        description=(
            "What the model produces: text (it can answer), embeddings, or something else"
            " (speech, images); null when neither the provider nor the price data says."
        ),
    )


class ModelList(BaseModel):
    items: list[ModelOption]
    # True when the endpoint cannot list its models: the user types the model name.
    manual_entry: bool


# --- assignments ----------------------------------------------------------------------------


class ModelParams(BaseModel):
    temperature: float | None = Field(default=None, ge=0, le=2, description="Sampling temperature.")
    max_tokens: int | None = Field(default=None, ge=1, le=200_000, description="Output cap.")
    reasoning_effort: Literal["minimal", "low", "medium", "high"] | None = Field(
        default=None, description="Reasoning effort, for models that support it."
    )


class RecommendedModel(BaseModel):
    provider_id: str
    model: str


class Assignment(BaseModel):
    purpose: Purpose
    provider_id: str | None
    model: str | None
    params: ModelParams
    # What is used when no model is chosen (M06 §4 step 2), if anything.
    recommended: RecommendedModel | None


class AssignmentList(BaseModel):
    items: list[Assignment]


class AssignmentUpdateInput(BaseModel):
    purpose: Purpose = Field(description="Which purpose to configure.")
    provider_id: str | None = Field(
        description="Provider to use; null removes the choice (the recommended default applies), "
        "or, for ocr and embedding with a local model name in `model`, picks that model this "
        "server runs itself."
    )
    model: str | None = Field(
        default=None, min_length=1, max_length=200, description="Model name at that provider."
    )
    params: ModelParams | None = Field(
        default=None,
        description="Model parameters for the purpose; left out, the current ones stay.",
    )


class AssignmentParamsInput(BaseModel):
    purpose: Purpose = Field(description="Which purpose to configure.")
    params: ModelParams = Field(
        description="Its model parameters, whichever model serves it (on Auto too)."
    )


# --- status and usage -----------------------------------------------------------------------

Source = Literal["assignment", "default", "instance", "local"]


class PurposeStatus(BaseModel):
    purpose: Purpose
    available: bool
    # How the model was chosen: the user's choice, a provider default, the instance provider, or
    # (OCR and embedding) a model the self-hosted install runs itself, which `model` then names.
    source: Source | None
    provider_id: str | None
    provider_kind: ProviderKind | None
    provider_name: str | None
    model: str | None
    # Why the purpose is unavailable: no provider connected at all, or none of the connected
    # ones can do it (e.g. read images). None while available.
    reason: Literal["no_provider", "unsupported"] | None = None
    # The last call to the serving provider failed for a reason only the user can fix there
    # (`PROVIDER_ERRORS`): the purpose is configured, but will fail until they do.
    provider_error: ProviderError | None = None
    # This month's cost reached the user's limit and the serving model is not free: calls for
    # this purpose stop with `ai.usage_limit_reached` until the limit is raised or the month ends.
    usage_limited: bool = False


class LocalModels(BaseModel):
    """Models a self-hosted server runs itself for one purpose (local OCR, local embedding)."""

    purpose: Literal["ocr", "embedding"]
    # What a user can pick: the built-in models, then (embedding) Hugging Face models already on
    # this server or picked by this user, by repository name.
    models: list[str]
    # The one used when the user picks nothing.
    default: str
    downloaded: list[str]
    # Bytes each downloaded model takes on disk.
    sizes: dict[str, int] = Field(default_factory=dict)
    # Downloading now for anyone (a file being processed, another user's pick).
    downloading: list[str]
    # The user's download of the model this purpose uses (a `core.job`, while it runs or after
    # it failed).
    download_job: str | None
    # Whether the user may add a Hugging Face model by its repository name.
    custom: bool = False


class UsageLimit(BaseModel):
    # None: no limit (the default).
    monthly_limit_usd: float | None
    # This month's estimated cost (models without a known price count as nothing).
    spent_usd: float
    # Paid calls are stopped until `resets_on` (or until the limit is raised).
    reached: bool
    # The next month's first day in the user's time zone, when paid calls run again.
    resets_on: date


class AiStatusGet(BaseModel):
    items: list[PurposeStatus]
    usage_limit: UsageLimit
    # Self-hosted installs only; empty elsewhere.
    local: list[LocalModels] = Field(default_factory=list)


class LocalModelDownloadInput(BaseModel):
    purpose: Literal["ocr", "embedding"] = Field(description="What the model is for.")
    model: str | None = Field(
        default=None,
        max_length=200,
        description="A local model; defaults to the one this user's purpose uses.",
    )


class LocalModelDeleteInput(BaseModel):
    purpose: Literal["ocr", "embedding"] = Field(description="What the model is for.")
    model: str = Field(max_length=200, description="The local model to remove from this server.")


class LocalModelDeleted(BaseModel):
    purpose: Literal["ocr", "embedding"]
    model: str


class LocalModelDownload(BaseModel):
    # The download's job id; null when the model is already on this server.
    job_id: str | None


class UsageInput(BaseModel):
    days: int | None = Field(
        default=None,
        ge=1,
        le=3660,
        description="How many days back to summarise, today included; omit for all time.",
    )
    start: date | None = Field(
        default=None, description="First local day to summarise; overrides `days`."
    )
    end: date | None = Field(
        default=None, description="Last local day to summarise (inclusive); defaults to today."
    )
    tz: str = Field(default="UTC", max_length=64, description="IANA time zone for day buckets.")


class UsageTotals(BaseModel):
    calls: int
    errors: int
    input_tokens: int
    # The part of `input_tokens` the provider read from its prompt cache.
    cached_tokens: int
    output_tokens: int
    cost_usd: float | None


class UsageDay(BaseModel):
    date: date
    purpose: Purpose
    calls: int
    input_tokens: int
    output_tokens: int
    cost_usd: float | None
    # False when some of these calls used a model without a known price (a lower bound).
    cost_complete: bool


class UsageRow(UsageTotals):
    key: str
    # False when some of these calls used a model without a known price (a lower bound).
    cost_complete: bool


class UsageSummary(BaseModel):
    # Start of the first local day covered (for all time: the day of the first call, else today).
    since: datetime
    # The last local day covered (inclusive).
    until: date
    totals: UsageTotals
    # False when some calls used a model without a known price (the cost is a lower bound).
    cost_complete: bool
    by_day: list[UsageDay]
    by_purpose: list[UsageRow]
    by_module: list[UsageRow]
    by_model: list[UsageRow]

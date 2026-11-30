"""The conversation an agent tool runs in, set by the loop around every capability call: a memory
records where it came from, the chat tools leave the conversation itself out."""

from contextvars import ContextVar

conversation: ContextVar[str | None] = ContextVar("agent_conversation", default=None)

# The turn runs on its own (a routine on schedule), not for a user waiting on it: its model calls
# count as background work and stop at the monthly AI limit (M06 §7.1).
background: ContextVar[bool] = ContextVar("agent_background", default=False)

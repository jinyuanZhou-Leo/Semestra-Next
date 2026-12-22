"""How many tools one MCP connection may call a minute (M12 §5)."""

import math
from collections import OrderedDict, deque
from datetime import datetime, timedelta

from semestra.core.errors import AppError

# Tool calls one token makes in a minute. A model working through a batch makes a few a second
# for a while; a loop that got stuck does not stop there.
CALLS_PER_MINUTE = 120


class CallLimit:
    """At most `CALLS_PER_MINUTE` tool calls a minute for each token. In memory, not in the
    database like the sign-in limits: those must survive a restart and count failures, this
    only stops a runaway client, and a write to SQLite for every read would cost more than most
    reads do."""

    def __init__(self) -> None:
        self._calls: OrderedDict[str, deque[datetime]] = OrderedDict()  # last used at the end

    def hit(self, key: str, now: datetime) -> None:
        window = timedelta(minutes=1)
        while self._calls and next(iter(self._calls.values()))[-1] <= now - window:
            self._calls.popitem(last=False)
        calls = self._calls.setdefault(key, deque())
        while calls and calls[0] <= now - window:
            calls.popleft()
        if len(calls) >= CALLS_PER_MINUTE:
            wait = math.ceil((calls[0] + window - now).total_seconds())
            raise AppError("common.rate_limited", 429, retry_after_seconds=max(1, wait))
        calls.append(now)
        self._calls.move_to_end(key)

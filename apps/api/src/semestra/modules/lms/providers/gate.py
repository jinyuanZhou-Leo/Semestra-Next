"""How many requests one connection has on the platform at once, and who goes first (M09 §2.3,
"并发上限").

Every read of a connection (the sync, file downloads, the pages the user opens) goes through
its gate. A platform that tells how much of its rate limit is left (Canvas:
`X-Rate-Limit-Remaining`) sets how many may be in flight. Canvas throttles with a leaky bucket per
token (canvas-lms `request_throttle.rb`): each request holds `COST` of it until it ends, and a
request is refused once the bucket is used up to its high-water mark (700 on Instructure's hosted
Canvas, 600 by default). So the gate lets in as many as keep at least `LOW` of the bucket left
while they are all in flight: 8 for a bucket of 700, 6 for 600, fewer as the platform reports
less left, down to one at a time, and never more than `MOST`. It judges the bucket only from what
the platform said (`Place.left`), never above what it said or `START` assumes; until it has said
more, `START` (safe for either bucket). Throttling that happens anyway is an answer like
any other (`lms.rate_limited`): the round stops and the next one reads again.

Work someone waits for goes first (M00 §3.7, at the level of requests): reads made by a job of
the `background` lane (the sync, the files it brings) wait while any other read waits, and while
more than one may be in flight they leave one place free for those. Each kind is let in first
come, first served.
"""

import asyncio
import itertools
import math
from collections import deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from semestra.core import jobs

# What Canvas holds of its bucket for each request until it ends (`up_front_cost`).
COST = 50.0
# What the requests in flight leave of the bucket, at least: 300, less some room for what the
# requests themselves cost on top (a fraction of a unit to a few each, drained at 10 a second),
# so a bucket of 700 still lets 8 in and one of 600 lets 6.
LOW = 280.0
# In flight at once before the platform has said what is left, and at most.
START = 6
MOST = 10


def allowed(bucket: float, *, low: float = LOW, most: int = MOST) -> int:
    """How many requests may be in flight when `bucket` is left with none of ours in it: as many
    as keep `low` left, at least one."""
    return max(1, min(most, int((bucket - low) // COST)))


class Place:
    """One request's place in the gate (`Gate.slot`), for as long as it holds it."""

    def __init__(self, gate: Gate, held: bool) -> None:
        self._gate = gate
        self.held = held
        self.open = True

    async def left(self, remaining: float | None) -> None:
        """What the platform said is left of its limit in the answer to this request (None: it
        didn't say). Only while the place is held: the gate counts this request as in flight.
        A request the platform does not hold against its limit tells nothing."""
        if not self.open:
            raise RuntimeError("told what is left after the request's place was given back")
        if self.held:
            await self._gate._left(remaining)


class Gate:
    def __init__(self, start: int = START, most: int = MOST, low: float = LOW) -> None:
        self.most = most
        self.low = low
        self.limit = min(start, most)
        self.busy = 0
        self.busy_background = 0
        self._tickets = itertools.count()
        # What is left of the bucket with none of ours in it, as far as is known (see `_left`):
        # at first what `start` assumes, so the first answers, which come while `start` are in
        # flight, can only narrow it.
        self.bucket = low + COST * self.limit
        # In flight and held against the bucket (sent with the token, see `slot`).
        self._held = 0
        self._waiting: dict[bool, deque[int]] = {False: deque(), True: deque()}
        self._changed = asyncio.Condition()

    def _may_enter(self, ticket: int, background: bool) -> bool:
        if self.busy >= self.limit:
            return False
        if not background:
            return self._waiting[False][0] == ticket
        # Behind every read someone waits for, and one place left for them while more than one
        # may be in flight.
        return (
            not self._waiting[False]
            and self._waiting[True][0] == ticket
            and self.busy_background < max(1, self.limit - 1)
        )

    @asynccontextmanager
    async def slot(
        self, background: bool | None = None, *, held: bool = True
    ) -> AsyncIterator[Place]:
        """A place for one request; `background` defaults to whether a background job asks, and
        `held` says whether the platform holds it against its limit (not a file download from
        another host). The request tells the place what its answer says is left (`Place.left`)
        before giving it back."""
        if background is None:
            background = jobs.in_background()
        async with self._changed:
            ticket = next(self._tickets)
            queue = self._waiting[background]
            queue.append(ticket)
            try:
                await self._changed.wait_for(lambda: self._may_enter(ticket, background))
            finally:
                queue.remove(ticket)
                # The next in line may enter now (or after a cancelled wait).
                self._changed.notify_all()
            self.busy += 1
            self.busy_background += background
            self._held += held
        place = Place(self, held)
        try:
            yield place
        finally:
            place.open = False
            async with self._changed:
                self._held -= held
                self.busy -= 1
                self.busy_background -= background
                self._changed.notify_all()

    async def _left(self, remaining: float | None) -> None:
        """What the platform said is left of its limit (None, or not a finite number: it didn't
        say), told by a request it holds that still holds its place.

        It is what was left besides the requests of ours the platform still held then: none
        of them at least, and at most the others in flight now (an answer may be on its way
        while the platform no longer holds its request, and one let in since may not have
        reached it yet). So the bucket with none of ours in it lies between `remaining` and
        `remaining` plus what the others hold: the gate keeps the highest it has seen, lowered
        to the most it can be now (others using the token, a smaller bucket), and never guesses
        above what was seen (or, before that, what `start` assumes)."""
        if remaining is None or not math.isfinite(remaining):
            return
        at_most = remaining + COST * (self._held - 1)
        bucket = min(max(self.bucket, remaining), at_most)
        self.bucket = bucket
        limit = allowed(bucket, low=self.low, most=self.most)
        if limit == self.limit:
            return
        async with self._changed:
            self.limit = limit
            self._changed.notify_all()

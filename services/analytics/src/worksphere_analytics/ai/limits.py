"""Per-organization rate limit and a cap on concurrent model calls (in-process; Redis arrives in A07)."""

from __future__ import annotations

import asyncio
import math
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager


class RateLimiter:
    """Sliding one-minute window per key."""

    def __init__(self, per_minute: int, clock: Callable[[], float] = time.monotonic) -> None:
        self.per_minute = per_minute
        self.clock = clock
        self.hits: dict[str, deque[float]] = {}

    def check(self, key: str) -> int | None:
        """Records a hit and returns None, or returns seconds to wait if the key is over its limit."""
        now = self.clock()
        q = self.hits.setdefault(key, deque())
        while q and q[0] <= now - 60:
            q.popleft()
        if len(q) >= self.per_minute:
            return max(1, math.ceil(q[0] + 60 - now))
        q.append(now)
        return None


class ConcurrencyGate:
    def __init__(self, limit: int, wait_seconds: float) -> None:
        self.sem = asyncio.Semaphore(limit)
        self.wait = wait_seconds

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[bool]:
        """Yields True with a slot held, or False if none freed up in time (caller degrades)."""
        try:
            await asyncio.wait_for(self.sem.acquire(), timeout=self.wait)
        except TimeoutError:
            yield False
            return
        try:
            yield True
        finally:
            self.sem.release()

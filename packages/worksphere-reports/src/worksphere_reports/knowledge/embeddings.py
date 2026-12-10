"""
Embedders. `LocalHashEmbedder` is a port of the API's LocalEmbedder
(apps/api/src/ai/embeddings.ts) and produces the same vectors, so chunks made
here are interchangeable with chunks the API makes. `OpenAICompatibleEmbedder`
calls any /embeddings endpoint, with retries for throttling and outages.
"""

from __future__ import annotations

import json
import math
import random
import re
import time
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Protocol

DIMENSIONS = 1536
STOP_WORDS = frozenset(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "has",
        "have",
        "in",
        "is",
        "it",
        "its",
        "of",
        "on",
        "or",
        "that",
        "the",
        "this",
        "to",
        "was",
        "were",
        "will",
        "with",
    ]
)
_TOKEN = re.compile(r"[^\W_]+")


class Embedder(Protocol):
    model: str
    version: int

    def embed(self, texts: list[str]) -> list[list[float]]: ...


class EmbeddingError(Exception):
    """`retryable` errors (throttling, outages) may succeed on a later attempt."""

    def __init__(self, message: str, *, retryable: bool, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retryable = retryable
        self.retry_after = retry_after


def tokenize(text: str) -> list[str]:
    """Same tokens as the TypeScript `tokenize`: lowercase, NFKD, letters/digits runs, no stop words."""
    return [w for w in _TOKEN.findall(unicodedata.normalize("NFKD", text.lower())) if w not in STOP_WORDS]


def _fnv1a(text: str, seed: int = 0x811C9DC5) -> int:
    # Over UTF-16 code units, like JavaScript's charCodeAt.
    h = seed
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


@dataclass
class LocalHashEmbedder:
    version: int = 1
    dimensions: int = DIMENSIONS
    model: str = "local-hash"

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._vector(t) for t in texts]

    def _vector(self, text: str) -> list[float]:
        v = [0.0] * self.dimensions
        words = tokenize(text)
        features = [
            *words,
            *(f"{w[:5]}~" for w in words if len(w) > 5),
            *(f"{a} {b}" for a, b in pairwise(words)),
        ]
        counts: dict[str, int] = {}
        for f in features:
            counts[f] = counts.get(f, 0) + 1
        for feature, count in counts.items():
            h = _fnv1a(feature)
            sign = 1 if _fnv1a(feature, 0x9747B28C) & 1 else -1
            v[h % self.dimensions] += sign * (1 + math.log(count))
        v[0] += 1e-3
        norm = math.hypot(*v)
        return [x / norm for x in v]


Transport = Callable[[str, dict[str, str], bytes, float], tuple[int, dict[str, str], bytes]]


def _urllib_transport(
    url: str, headers: dict[str, str], body: bytes, timeout: float
) -> tuple[int, dict[str, str], bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers or {}), err.read() if err.fp else b""


@dataclass
class OpenAICompatibleEmbedder:
    base_url: str
    api_key: str
    model: str
    version: int = 1
    timeout: float = 30.0
    max_attempts: int = 5
    transport: Transport = _urllib_transport
    sleep: Callable[[float], None] = time.sleep
    rng: random.Random = field(default_factory=random.Random)
    attempts_made: int = 0

    def embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        body = json.dumps({"model": self.model, "input": texts, "dimensions": DIMENSIONS}).encode()
        headers = {"content-type": "application/json", "authorization": f"Bearer {self.api_key}"}
        for attempt in range(1, self.max_attempts + 1):
            self.attempts_made += 1
            try:
                return self._once(body, headers, len(texts))
            except EmbeddingError as err:
                if not err.retryable or attempt == self.max_attempts:
                    raise
                # Exponential backoff with jitter, or the provider's Retry-After if it gave one.
                wait = (
                    err.retry_after
                    if err.retry_after is not None
                    else min(8.0, 0.5 * 2 ** (attempt - 1)) * (0.75 + self.rng.random() * 0.5)
                )
                self.sleep(min(wait, 60.0))
        raise AssertionError("unreachable")

    def _once(self, body: bytes, headers: dict[str, str], expected: int) -> list[list[float]]:
        try:
            status, res_headers, payload = self.transport(
                f"{self.base_url.rstrip('/')}/embeddings", headers, body, self.timeout
            )
        except (TimeoutError, OSError) as err:
            raise EmbeddingError(f"embedding request failed: {type(err).__name__}", retryable=True) from None
        if status == 429 or status >= 500:
            retry_after = res_headers.get("retry-after") or res_headers.get("Retry-After")
            raise EmbeddingError(
                f"embedding provider returned {status}",
                retryable=True,
                retry_after=float(retry_after) if retry_after and retry_after.isdigit() else None,
            )
        if status != 200:
            raise EmbeddingError(f"embedding provider returned {status}", retryable=False)
        try:
            data = sorted(json.loads(payload)["data"], key=lambda d: d["index"])
            vectors = [[float(x) for x in d["embedding"]] for d in data]
        except (ValueError, KeyError, TypeError):
            raise EmbeddingError("embedding response had the wrong shape", retryable=False) from None
        if len(vectors) != expected or any(len(v) != DIMENSIONS for v in vectors):
            raise EmbeddingError("embedding response had the wrong size", retryable=False)
        return vectors

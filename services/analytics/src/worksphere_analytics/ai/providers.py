"""
Chat model providers behind one small interface, so the briefing code does not
care whether it talks to Groq, any other OpenAI-compatible endpoint, or the
deterministic fake used by tests and demos.
"""

from __future__ import annotations

import asyncio
import json
import random
import re
import time
from dataclasses import dataclass
from typing import Any, Protocol

import httpx


@dataclass(frozen=True, slots=True)
class Completion:
    text: str
    model: str
    input_tokens: int | None
    output_tokens: int | None
    latency_ms: int


class ProviderError(Exception):
    """`kind` is one of timeout, throttled, unavailable, refused, bad_response."""

    def __init__(self, kind: str, message: str, *, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after

    @property
    def retryable(self) -> bool:
        return self.kind in ("timeout", "throttled", "unavailable")


class ChatModel(Protocol):
    name: str

    async def complete(self, messages: list[dict[str, str]], *, max_tokens: int) -> Completion: ...


class OpenAICompatibleChat:
    """POST {base_url}/chat/completions with JSON output requested. Retries only what can succeed later."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float,
        max_retries: int,
        sleep: Any = asyncio.sleep,
    ) -> None:
        self.client = client
        self.url = base_url.rstrip("/") + "/chat/completions"
        self.api_key = api_key
        self.name = model
        self.timeout = timeout
        self.max_retries = max_retries
        self.sleep = sleep

    async def complete(self, messages: list[dict[str, str]], *, max_tokens: int) -> Completion:
        body = {
            "model": self.name,
            "messages": messages,
            "temperature": 0.2,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        for attempt in range(self.max_retries + 1):
            try:
                return await self._once(body)
            except ProviderError as err:
                if not err.retryable or attempt == self.max_retries:
                    raise
                wait = (
                    err.retry_after if err.retry_after is not None else 0.5 * 2**attempt * (0.75 + random.random() / 2)
                )
                await self.sleep(min(wait, 10.0))
        raise AssertionError("unreachable")

    async def _once(self, body: dict[str, Any]) -> Completion:
        started = time.monotonic()
        try:
            res = await self.client.post(
                self.url, json=body, headers={"authorization": f"Bearer {self.api_key}"}, timeout=self.timeout
            )
        except httpx.TimeoutException:
            raise ProviderError("timeout", "model call timed out") from None
        except httpx.HTTPError as err:
            raise ProviderError("unavailable", f"model endpoint unreachable ({type(err).__name__})") from None
        if res.status_code == 429:
            ra = res.headers.get("retry-after")
            raise ProviderError(
                "throttled",
                "model provider is rate limiting",
                retry_after=float(ra) if ra and ra.replace(".", "", 1).isdigit() else None,
            )
        if res.status_code >= 500:
            raise ProviderError("unavailable", f"model provider returned {res.status_code}")
        if res.status_code != 200:
            # 400/401/403/404: our request or key is wrong; retrying will not help.
            raise ProviderError("refused", f"model provider returned {res.status_code}")
        try:
            data = res.json()
            text = data["choices"][0]["message"]["content"] or ""
            usage = data.get("usage") or {}
        except (ValueError, KeyError, IndexError, TypeError):
            raise ProviderError("bad_response", "model response had the wrong shape") from None
        return Completion(
            text=text,
            model=str(data.get("model") or self.name),
            input_tokens=usage.get("prompt_tokens"),
            output_tokens=usage.get("completion_tokens"),
            latency_ms=round((time.monotonic() - started) * 1000),
        )


class FakeChat:
    """
    Deterministic stand-in: answers from the context block in the prompt, so tests
    and offline demos behave the same every time. `behaviour` simulates failures.
    """

    def __init__(self, name: str = "fake-briefing", behaviour: str = "ok") -> None:
        self.name = name
        self.behaviour = behaviour
        self.calls = 0

    async def complete(self, messages: list[dict[str, str]], *, max_tokens: int) -> Completion:
        self.calls += 1
        if self.behaviour == "timeout":
            raise ProviderError("timeout", "model call timed out")
        if self.behaviour == "down":
            raise ProviderError("unavailable", "model provider returned 503")
        if self.behaviour == "garbage":
            return Completion("Sure! Here's your briefing: everything is fine.", self.name, 10, 10, 1)
        if self.behaviour == "invented":
            text = json.dumps(
                {
                    "summary": "All good.",
                    "risks": [
                        {"title": "Ghost task", "detail": "Made up.", "severity": "high", "evidence": ["ZZ-999"]}
                    ],
                    "suggestions": [],
                }
            )
            return Completion(text, self.name, 10, 10, 1)
        context = json.loads(re.search(r"<context>\s*(\{.*\})\s*</context>", messages[-1]["content"], re.S).group(1))  # type: ignore[union-attr]
        facts = context["facts"]
        risks = [
            {
                "title": r["message"][:110],
                "detail": f"Derived from {r['code'].replace('_', ' ')}.",
                "severity": "high" if r["impact"] <= -15 else "medium",
                "evidence": r["taskKeys"][:3],
            }
            for r in facts["reasons"][:4]
        ]
        evidence_refs = [e["ref"] for e in context["evidence"]][:2]
        suggestions = [
            {
                "text": "Review the cited tasks with their owners this week.",
                "evidence": (risks[0]["evidence"] if risks else evidence_refs)[:2],
            }
        ]
        text = json.dumps(
            {
                "summary": f"{context['project']['name']} is {facts['status'].replace('_', ' ')} with a score of {facts['score']}.",
                "risks": risks,
                "suggestions": suggestions,
            }
        )
        return Completion(text, self.name, len(messages[-1]["content"]) // 4, len(text) // 4, 1)

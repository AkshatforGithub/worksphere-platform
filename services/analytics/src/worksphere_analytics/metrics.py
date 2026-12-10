"""Prometheus metrics, one registry per app so tests do not share counters. No prompt or task text is ever a label."""

from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Histogram


class Metrics:
    def __init__(self) -> None:
        self.registry = CollectorRegistry()
        self.requests = Histogram(
            "analytics_http_request_seconds",
            "HTTP request latency",
            ["route", "method", "status"],
            registry=self.registry,
        )
        self.briefings = Counter(
            "analytics_briefings_total", "Briefings by the path that produced them", ["mode"], registry=self.registry
        )
        self.fallbacks = Counter(
            "analytics_ai_fallbacks_total", "Briefings that degraded, by reason", ["reason"], registry=self.registry
        )
        self.ai_calls = Counter(
            "analytics_ai_calls_total", "Model calls by outcome", ["model", "outcome"], registry=self.registry
        )
        self.ai_latency = Histogram(
            "analytics_ai_call_seconds",
            "Model call latency",
            ["model"],
            registry=self.registry,
            buckets=(0.25, 0.5, 1, 2, 4, 8, 16, 32),
        )
        self.tokens = Counter(
            "analytics_ai_tokens_total", "Tokens used by model calls", ["model", "kind"], registry=self.registry
        )

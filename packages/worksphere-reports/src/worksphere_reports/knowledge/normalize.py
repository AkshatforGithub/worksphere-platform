"""
Cleaning text before it is chunked and embedded: Unicode normalization,
control characters, whitespace, and the same redaction the API applies to
what the assistant reads (emails, secrets, card-like numbers).
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable

_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u2028\u2029\ufeff]")

_RULES: list[tuple[str, re.Pattern[str], str | Callable[[re.Match[str]], str]]] = [
    ("email", re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I), "[email removed]"),
    ("secret", re.compile(r"\b(?:sk|pk|rk|xai)-[A-Za-z0-9_-]{16,}"), "[secret removed]"),
    ("secret", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"), "[secret removed]"),
    ("secret", re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[secret removed]"),
    ("secret", re.compile(r"\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}"), "[secret removed]"),
    (
        "secret",
        re.compile(r"\b(password|passwd|secret|api[_-]?key|token)(\s*[:=]\s*)\S+", re.I),
        lambda m: f"{m[1]}{m[2]}[secret removed]",
    ),
    ("secret", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*"), "Bearer [secret removed]"),
    ("number", re.compile(r"\b(?:\d[ -]?){12,18}\d\b"), "[number removed]"),
]


def redact(text: str) -> tuple[str, set[str]]:
    kinds: set[str] = set()
    for kind, pattern, replacement in _RULES:
        text, n = pattern.subn(replacement, text)
        if n:
            kinds.add(kind)
    return text, kinds


def normalize(text: str) -> tuple[str, set[str]]:
    """Returns cleaned text and the kinds of data that were redacted."""
    text = unicodedata.normalize("NFKC", text)
    text = _CONTROL.sub("", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return redact(text)

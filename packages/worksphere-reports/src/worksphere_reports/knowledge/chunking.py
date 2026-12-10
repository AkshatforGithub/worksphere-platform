"""
Port of the API's chunker (apps/api/src/ai/chunking.ts). Same input, same
chunks: tests compare it with output captured from the TypeScript version.
"""

from __future__ import annotations

import re


def chunk_text(text: str, max_chars: int = 800, overlap_chars: int = 120) -> list[str]:
    if overlap_chars >= max_chars:
        raise ValueError("overlap_chars must be smaller than max_chars")
    clean = re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", re.sub(r"\r\n?", "\n", text))).strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]

    pieces: list[str] = []
    for paragraph in clean.split("\n\n"):
        if len(paragraph) <= max_chars:
            pieces.append(paragraph)
            continue
        for sentence in re.split(r"(?<=[.!?])\s+", paragraph):
            if len(sentence) <= max_chars:
                pieces.append(sentence)
            else:
                pieces.extend(_hard_split(sentence, max_chars))

    chunks: list[str] = []
    current = ""
    for piece in pieces:
        joined = f"{current} {piece}" if current else piece
        if len(joined) <= max_chars:
            current = joined
            continue
        chunks.append(current)
        tail = _overlap_tail(current, overlap_chars)
        current = f"{tail} {piece}" if tail and len(tail) + 1 + len(piece) <= max_chars else piece
    if current:
        chunks.append(current)
    return chunks


def _hard_split(text: str, max_chars: int) -> list[str]:
    out: list[str] = []
    rest = text
    while len(rest) > max_chars:
        cut = rest.rfind(" ", 0, max_chars + 1)
        at = cut if cut > max_chars / 2 else max_chars
        out.append(rest[:at].strip())
        rest = rest[at:].strip()
    if rest:
        out.append(rest)
    return out


def _overlap_tail(text: str, overlap_chars: int) -> str:
    if overlap_chars <= 0:
        return ""
    start = max(len(text) - overlap_chars, 0)
    space = text.find(" ", start)
    return "" if space == -1 else text[space + 1 :]

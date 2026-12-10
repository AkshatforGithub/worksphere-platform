"""
Builds assistant knowledge chunks from a document export, in batches that can
be retried and resumed.

Stages, all streaming:
  1. read + validate   one JSON line at a time; bad lines are counted, not fatal
  2. stage + dedupe    into SQLite (on disk, not memory), keeping the newest
                       version of each source; exact repeats are dropped
  3. normalize         Unicode, whitespace, redaction of emails and secrets
  4. plan              skip unchanged sources (same content hash, same embedder),
                       remove deleted ones, skip copies of identical text
  5. chunk + embed     whole sources per batch; a failed batch marks only its
                       sources as failed and the run continues
  6. export            chunks.jsonl, written atomically from the checkpoint store

Re-running is safe: chunk ids are derived from content, finished sources are
skipped, and each batch is committed in one transaction, so a crash loses at
most the batch in flight.
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import sys
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from ..reader import MAX_LINE_CHARS, InputError, open_text
from .chunking import chunk_text
from .embeddings import Embedder, EmbeddingError
from .models import Chunk, KnowledgeDoc
from .normalize import normalize

Log = Callable[[dict[str, Any]], None]


def stderr_log(event: dict[str, Any]) -> None:
    print(json.dumps({"ts": round(time.time(), 3), **event}), file=sys.stderr)


@dataclass
class PipelineConfig:
    org_id: str
    batch_size: int = 32
    max_attempts: int = 3
    chunk_max_chars: int = 800
    chunk_overlap_chars: int = 120


@dataclass
class RunSummary:
    lines: int = 0
    invalid: int = 0
    other_org: int = 0
    duplicates: int = 0
    superseded: int = 0
    unchanged: int = 0
    empty: int = 0
    duplicate_content: int = 0
    deleted: int = 0
    embedded_sources: int = 0
    chunks_written: int = 0
    failed_sources: int = 0
    dead_sources: int = 0
    batches: int = 0
    failed_batches: int = 0
    redacted: dict[str, int] = field(default_factory=dict)
    total_chunks: int = 0
    embedding_model: str = ""
    embedding_version: int = 0
    seconds: float = 0.0
    issues: list[dict[str, Any]] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.failed_sources == 0


SCHEMA = """
create table if not exists docs (
  key text primary key,
  org_id text not null,
  project_id text not null,
  updated_at text not null,
  content_hash text,
  status text not null check (status in ('done', 'failed', 'dead', 'deleted')),
  attempts integer not null default 0,
  error text,
  embedding_model text,
  embedding_version integer
);
create table if not exists chunks (
  id text primary key,
  doc_key text not null,
  chunk_index integer not null,
  record text not null
);
create index if not exists chunks_doc_idx on chunks (doc_key, chunk_index);
create table if not exists staged (
  key text primary key,
  updated_at text not null,
  payload text not null
);
"""


def content_hash(text: str, roles: Iterable[str]) -> str:
    """Same formula as the API's indexer, so its incremental sync sees these chunks as current."""
    return hashlib.sha256(f"{text}\u0000{','.join(roles)}".encode()).hexdigest()


def chunk_id(doc_key: str, digest: str, index: int, model: str, version: int) -> str:
    return "chk_" + hashlib.sha256(f"{doc_key}|{digest}|{index}|{model}|{version}".encode()).hexdigest()[:24]


class KnowledgePipeline:
    def __init__(self, config: PipelineConfig, embedder: Embedder, state_path: Path, log: Log = stderr_log) -> None:
        self.config = config
        self.embedder = embedder
        self.log = log
        state_path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(state_path)
        self.db.execute("pragma journal_mode = wal")
        self.db.executescript(SCHEMA)
        # A second connection streams staged rows while the first writes results (WAL allows both).
        self.reader = sqlite3.connect(state_path)

    def close(self) -> None:
        self.reader.close()
        self.db.close()

    # --- 1 + 2: read, validate, stage ---------------------------------------

    def _stage(self, lines: Iterable[str], summary: RunSummary) -> None:
        self.db.execute("delete from staged")
        for line_no, line in enumerate(lines, start=1):
            if not line.strip():
                continue
            summary.lines += 1
            problem = self._stage_line(line)
            if problem == "other_org":
                summary.other_org += 1
            elif problem == "duplicate":
                summary.duplicates += 1
            elif problem == "superseded":
                summary.superseded += 1
            elif problem:
                summary.invalid += 1
                if len(summary.issues) < 100:
                    summary.issues.append({"line": line_no, "problem": problem})
        self.db.commit()

    def _stage_line(self, line: str) -> str | None:
        if len(line) > MAX_LINE_CHARS:
            return "line too long"
        try:
            doc = KnowledgeDoc.model_validate_json(line)
        except ValidationError as err:
            first = err.errors()[0]
            return f"{'.'.join(str(p) for p in first['loc']) or 'record'}: {first['msg']}"
        if doc.org_id != self.config.org_id:
            return "other_org"
        payload = doc.model_dump_json(by_alias=True)
        at = doc.updated_at.isoformat()
        row = self.db.execute("select updated_at, payload from staged where key = ?", (doc.key,)).fetchone()
        if row is None:
            self.db.execute("insert into staged (key, updated_at, payload) values (?, ?, ?)", (doc.key, at, payload))
            return None
        if row[1] == payload:
            return "duplicate"
        if at >= row[0]:
            self.db.execute("update staged set updated_at = ?, payload = ? where key = ?", (at, payload, doc.key))
        return "superseded"

    # --- 3 + 4: normalize and plan -------------------------------------------

    def _plan(self, summary: RunSummary) -> Iterator[tuple[KnowledgeDoc, str, str]]:
        """Yields (doc, normalized text, content hash) for sources that need embedding."""
        model, version = self.embedder.model, self.embedder.version
        seen_hashes: set[tuple[str, str]] = set()
        for (payload,) in self.reader.execute("select payload from staged order by key"):
            doc = KnowledgeDoc.model_validate_json(payload)
            if doc.deleted:
                prev_status = self.db.execute("select status from docs where key = ?", (doc.key,)).fetchone()
                if prev_status and prev_status[0] == "deleted":
                    summary.unchanged += 1
                    continue
                self._remove(doc, "deleted")
                summary.deleted += 1
                continue
            text, kinds = normalize(doc.text)
            for k in kinds:
                summary.redacted[k] = summary.redacted.get(k, 0) + 1
            if not text:
                # Nothing searchable left; drop any older chunks for it.
                self._remove(doc, "done")
                summary.empty += 1
                continue
            digest = content_hash(text, doc.allowed_roles)
            prev = self.db.execute(
                "select content_hash, status, attempts, embedding_model, embedding_version from docs where key = ?",
                (doc.key,),
            ).fetchone()
            if prev and prev[0] == digest and prev[3] == model and prev[4] == version:
                if prev[1] == "done":
                    summary.unchanged += 1
                    continue
                if prev[1] == "dead" or prev[2] >= self.config.max_attempts:
                    summary.dead_sources += 1
                    continue
            # The same text pasted into two places of one project is indexed once.
            if (doc.project_id, digest) in seen_hashes:
                self._remove(doc, "done", digest)
                summary.duplicate_content += 1
                continue
            seen_hashes.add((doc.project_id, digest))
            yield doc, text, digest

    def _remove(self, doc: KnowledgeDoc, status: str, digest: str | None = None) -> None:
        with self.db:
            self.db.execute("delete from chunks where doc_key = ?", (doc.key,))
            self.db.execute(
                """insert into docs (key, org_id, project_id, updated_at, content_hash, status, attempts, error, embedding_model, embedding_version)
                   values (?, ?, ?, ?, ?, ?, 0, null, ?, ?)
                   on conflict (key) do update set updated_at = excluded.updated_at, content_hash = excluded.content_hash,
                     status = excluded.status, attempts = 0, error = null, embedding_model = excluded.embedding_model, embedding_version = excluded.embedding_version""",
                (
                    doc.key,
                    doc.org_id,
                    doc.project_id,
                    doc.updated_at.isoformat(),
                    digest,
                    status,
                    self.embedder.model,
                    self.embedder.version,
                ),
            )

    # --- 5: chunk, embed, commit per batch -------------------------------------

    def _batches(
        self, planned: Iterator[tuple[KnowledgeDoc, str, str]]
    ) -> Iterator[list[tuple[KnowledgeDoc, str, list[str]]]]:
        batch: list[tuple[KnowledgeDoc, str, list[str]]] = []
        size = 0
        for doc, text, digest in planned:
            pieces = chunk_text(text, self.config.chunk_max_chars, self.config.chunk_overlap_chars)
            batch.append((doc, digest, pieces))
            size += len(pieces)
            if size >= self.config.batch_size:
                yield batch
                batch, size = [], 0
        if batch:
            yield batch

    def _embed_batch(self, batch: list[tuple[KnowledgeDoc, str, list[str]]], number: int, summary: RunSummary) -> None:
        started = time.monotonic()
        texts = [p for _, _, pieces in batch for p in pieces]
        try:
            vectors: list[list[float]] = []
            for i in range(0, len(texts), self.config.batch_size):
                vectors.extend(self.embedder.embed(texts[i : i + self.config.batch_size]))
        except EmbeddingError as err:
            summary.failed_batches += 1
            with self.db:
                for doc, digest, _ in batch:
                    self.db.execute(
                        """insert into docs (key, org_id, project_id, updated_at, content_hash, status, attempts, error, embedding_model, embedding_version)
                           values (?, ?, ?, ?, ?, 'failed', 1, ?, ?, ?)
                           on conflict (key) do update set status = case when docs.content_hash = excluded.content_hash and docs.attempts + 1 >= ? then 'dead' else 'failed' end,
                             attempts = case when docs.content_hash = excluded.content_hash then docs.attempts + 1 else 1 end,
                             content_hash = excluded.content_hash, error = excluded.error, updated_at = excluded.updated_at,
                             embedding_model = excluded.embedding_model, embedding_version = excluded.embedding_version""",
                        (
                            doc.key,
                            doc.org_id,
                            doc.project_id,
                            doc.updated_at.isoformat(),
                            digest,
                            str(err)[:200],
                            self.embedder.model,
                            self.embedder.version,
                            self.config.max_attempts,
                        ),
                    )
            summary.failed_sources += len(batch)
            self.log(
                {
                    "event": "batch_failed",
                    "batch": number,
                    "sources": len(batch),
                    "error": str(err)[:200],
                    "retryable": err.retryable,
                }
            )
            return

        position = 0
        with self.db:
            for doc, digest, pieces in batch:
                self.db.execute("delete from chunks where doc_key = ?", (doc.key,))
                for index, content in enumerate(pieces):
                    chunk = Chunk(
                        id=chunk_id(doc.key, digest, index, self.embedder.model, self.embedder.version),
                        org_id=doc.org_id,
                        project_id=doc.project_id,
                        source_type=doc.source_type,
                        source_id=doc.source_id,
                        source_ref=doc.source_ref,
                        chunk_index=index,
                        content=content,
                        content_hash=digest,
                        embedding=vectors[position],
                        embedding_model=self.embedder.model,
                        embedding_version=self.embedder.version,
                        allowed_roles=doc.allowed_roles,
                    )
                    position += 1
                    self.db.execute(
                        "insert or replace into chunks (id, doc_key, chunk_index, record) values (?, ?, ?, ?)",
                        (chunk.id, doc.key, index, chunk.model_dump_json(by_alias=True)),
                    )
                self.db.execute(
                    """insert into docs (key, org_id, project_id, updated_at, content_hash, status, attempts, error, embedding_model, embedding_version)
                       values (?, ?, ?, ?, ?, 'done', 0, null, ?, ?)
                       on conflict (key) do update set updated_at = excluded.updated_at, content_hash = excluded.content_hash, status = 'done',
                         attempts = 0, error = null, embedding_model = excluded.embedding_model, embedding_version = excluded.embedding_version""",
                    (
                        doc.key,
                        doc.org_id,
                        doc.project_id,
                        doc.updated_at.isoformat(),
                        digest,
                        self.embedder.model,
                        self.embedder.version,
                    ),
                )
        summary.embedded_sources += len(batch)
        summary.chunks_written += len(texts)
        self.log(
            {
                "event": "batch_done",
                "batch": number,
                "sources": len(batch),
                "chunks": len(texts),
                "ms": round((time.monotonic() - started) * 1000),
            }
        )

    # --- 6: export -----------------------------------------------------------

    def export(self, path: Path) -> int:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        count = 0
        with tmp.open("w", encoding="utf-8") as f:
            for (record,) in self.db.execute("select record from chunks order by doc_key, chunk_index"):
                f.write(record + "\n")
                count += 1
        os.replace(tmp, path)
        return count

    # --- whole run -------------------------------------------------------------

    def run(self, source: str, out_dir: Path) -> RunSummary:
        started = time.monotonic()
        summary = RunSummary(embedding_model=self.embedder.model, embedding_version=self.embedder.version)
        self.log(
            {
                "event": "run_started",
                "source": "stdin" if source == "-" else Path(source).name,
                "org": self.config.org_id,
                "embedder": f"{self.embedder.model} v{self.embedder.version}",
            }
        )
        try:
            with open_text(source) as f:
                self._stage(f, summary)
        except UnicodeDecodeError:
            raise InputError("input is not valid UTF-8 text") from None
        for number, batch in enumerate(self._batches(self._plan(summary)), start=1):
            summary.batches += 1
            self._embed_batch(batch, number, summary)
        summary.total_chunks = self.export(out_dir / "chunks.jsonl")
        summary.seconds = round(time.monotonic() - started, 3)
        (out_dir / "run-summary.json").write_text(json.dumps(asdict(summary), indent=2) + "\n", encoding="utf-8")
        self.log({"event": "run_finished", **{k: v for k, v in asdict(summary).items() if k != "issues"}})
        return summary

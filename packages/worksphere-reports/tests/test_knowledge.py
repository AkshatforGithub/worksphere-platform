import json
from pathlib import Path
from typing import Any

import pytest

from worksphere_reports.knowledge.chunking import chunk_text
from worksphere_reports.knowledge.embeddings import (
    EmbeddingError,
    LocalHashEmbedder,
    OpenAICompatibleEmbedder,
    tokenize,
)
from worksphere_reports.knowledge.normalize import normalize
from worksphere_reports.knowledge.pipeline import KnowledgePipeline, PipelineConfig

PARITY = json.loads((Path(__file__).parent / "fixtures" / "ts_parity.json").read_text())


# --- parity with the API (apps/api/src/ai) ------------------------------------


def test_tokens_match_typescript() -> None:
    for case, tokens in zip(PARITY["embeddings"], PARITY["tokens"], strict=True):
        assert tokenize(case["text"]) == tokens


def test_chunks_match_typescript() -> None:
    for case in PARITY["chunks"]:
        assert chunk_text(case["text"], case["maxChars"], case["overlapChars"]) == case["chunks"]


def test_local_vectors_match_typescript() -> None:
    embedder = LocalHashEmbedder()
    for case in PARITY["embeddings"]:
        vector = embedder.embed([case["text"]])[0]
        sparse = [(j, x) for j, x in enumerate(vector) if x != 0]
        assert [j for j, _ in sparse] == [j for j, _ in case["sparse"]]
        assert all(abs(a - b) < 1e-12 for (_, a), (_, b) in zip(sparse, case["sparse"], strict=True))


# --- normalization -------------------------------------------------------------


def test_normalize_cleans_and_redacts() -> None:
    text, kinds = normalize(
        "Ping ana@example.com​  about\r\n\r\n\r\n\r\nthe key sk-abcdefghijklmnopqrstuv and card 4111 1111 1111 1111. ﬁle"
    )
    assert "@" not in text and "sk-abc" not in text and "4111" not in text
    assert "\n\n\n" not in text and "​" not in text and text.endswith("file")
    assert kinds == {"email", "secret", "number"}


# --- remote embedder retries -------------------------------------------------


def fake_transport(responses: list[tuple[int, dict[str, str], Any]]) -> Any:
    calls: list[bytes] = []

    def transport(url: str, headers: dict[str, str], body: bytes, timeout: float) -> tuple[int, dict[str, str], bytes]:
        calls.append(body)
        status, h, payload = responses.pop(0)
        return status, h, json.dumps(payload).encode() if not isinstance(payload, bytes) else payload

    transport.calls = calls  # type: ignore[attr-defined]
    return transport


def ok_payload(n: int) -> dict[str, Any]:
    return {"data": [{"index": i, "embedding": [0.0] * 1536} for i in reversed(range(n))]}


def test_remote_embedder_backs_off_and_honours_retry_after() -> None:
    waits: list[float] = []
    transport = fake_transport([(429, {"retry-after": "7"}, {}), (503, {}, {}), (200, {}, ok_payload(2))])
    e = OpenAICompatibleEmbedder("http://x", "k", "m", transport=transport, sleep=waits.append)
    assert len(e.embed(["a", "b"])) == 2
    assert waits[0] == 7.0 and 0 < waits[1] <= 1.5 and e.attempts_made == 3


def test_remote_embedder_does_not_retry_client_errors_or_bad_shapes() -> None:
    e = OpenAICompatibleEmbedder("http://x", "k", "m", transport=fake_transport([(401, {}, {})]), sleep=lambda _s: None)
    with pytest.raises(EmbeddingError) as err:
        e.embed(["a"])
    assert not err.value.retryable and e.attempts_made == 1
    e = OpenAICompatibleEmbedder(
        "http://x",
        "k",
        "m",
        transport=fake_transport([(200, {}, {"data": [{"index": 0, "embedding": [1.0]}]})]),
        sleep=lambda _s: None,
    )
    with pytest.raises(EmbeddingError, match="wrong size"):
        e.embed(["a"])


def test_remote_embedder_gives_up_after_max_attempts() -> None:
    e = OpenAICompatibleEmbedder(
        "http://x", "k", "m", max_attempts=3, transport=fake_transport([(500, {}, {})] * 3), sleep=lambda _s: None
    )
    with pytest.raises(EmbeddingError):
        e.embed(["a"])
    assert e.attempts_made == 3


# --- pipeline -----------------------------------------------------------------


def doc(
    source_id: str, text: str, *, org: str = "org_acme", updated: str = "2026-11-01T10:00:00Z", **extra: Any
) -> dict[str, Any]:
    return {
        "orgId": org,
        "projectId": "p_platform",
        "sourceType": "task",
        "sourceId": source_id,
        "sourceRef": f"WS-{source_id}",
        "text": text,
        "updatedAt": updated,
        **extra,
    }


def write(path: Path, rows: list[Any]) -> str:
    path.write_text("".join((r if isinstance(r, str) else json.dumps(r)) + "\n" for r in rows))
    return str(path)


class FlakyEmbedder(LocalHashEmbedder):
    def __init__(self, fail_on: str) -> None:
        super().__init__()
        self.fail_on = fail_on
        self.calls = 0

    def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        if any(self.fail_on in t for t in texts):
            raise EmbeddingError("provider returned 503", retryable=True)
        return super().embed(texts)


def run(tmp: Path, rows: list[Any], embedder: Any = None, **config: Any) -> Any:
    pipeline = KnowledgePipeline(
        PipelineConfig(org_id="org_acme", **config),
        embedder or LocalHashEmbedder(),
        tmp / "out" / "state.sqlite",
        log=lambda _e: None,
    )
    try:
        return pipeline.run(write(tmp / "docs.jsonl", rows), tmp / "out")
    finally:
        pipeline.close()


def chunks(tmp: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in (tmp / "out" / "chunks.jsonl").read_text().splitlines()]


def test_pipeline_validates_scopes_and_dedupes(tmp_path: Path) -> None:
    rows = [
        doc("1", "Audit log export to CSV. Contact ops@example.com"),
        doc("1", "Audit log export to CSV. Contact ops@example.com"),  # exact repeat
        doc("2", "old text", updated="2026-11-01T09:00:00Z"),
        doc("2", "Newer description of the billing page", updated="2026-11-02T09:00:00Z"),
        doc("3", "Secret plans", org="org_globex"),
        doc("4", "Same text twice"),
        doc("5", "Same text twice"),
        doc("6", "Owners only", allowedRoles=["org_owner", "org_owner"]),
        {**doc("7", "x"), "allowedRoles": ["platform_admin"]},
        "{not json",
    ]
    s = run(tmp_path, rows)
    assert (s.duplicates, s.superseded, s.other_org, s.invalid, s.duplicate_content) == (1, 1, 1, 2, 1)
    out = chunks(tmp_path)
    assert {c["sourceId"] for c in out} == {"1", "2", "4", "6"}
    assert all(c["orgId"] == "org_acme" and len(c["embedding"]) == 1536 for c in out)
    assert "@" not in next(c for c in out if c["sourceId"] == "1")["content"] and s.redacted == {"email": 1}
    assert next(c for c in out if c["sourceId"] == "2")["content"].startswith("Newer")
    assert next(c for c in out if c["sourceId"] == "6")["allowedRoles"] == ["org_owner"]


def test_rerun_is_idempotent_and_incremental(tmp_path: Path) -> None:
    rows = [doc("1", "First task"), doc("2", "Second task")]
    first = run(tmp_path, rows)
    before = (tmp_path / "out" / "chunks.jsonl").read_text()
    again = run(tmp_path, rows)
    assert (first.embedded_sources, again.embedded_sources, again.unchanged) == (2, 0, 2)
    assert (tmp_path / "out" / "chunks.jsonl").read_text() == before
    changed = run(
        tmp_path, [doc("1", "First task, edited", updated="2026-11-03T00:00:00Z"), {**doc("2", ""), "deleted": True}]
    )
    assert (changed.embedded_sources, changed.deleted) == (1, 1)
    assert [c["content"] for c in chunks(tmp_path)] == ["First task, edited"]


def test_failed_batches_are_isolated_and_resumed(tmp_path: Path) -> None:
    rows = [doc("1", "fine one"), doc("2", "boom here"), doc("3", "fine three")]
    s = run(tmp_path, rows, FlakyEmbedder("boom"), batch_size=1)
    assert (s.embedded_sources, s.failed_sources, s.ok) == (2, 1, False)
    assert {c["sourceId"] for c in chunks(tmp_path)} == {"1", "3"}
    s = run(tmp_path, rows)  # provider recovered
    assert (s.embedded_sources, s.unchanged, s.ok) == (1, 2, True)
    assert {c["sourceId"] for c in chunks(tmp_path)} == {"1", "2", "3"}


def test_sources_that_keep_failing_are_parked(tmp_path: Path) -> None:
    rows = [doc("1", "boom always")]
    flaky = FlakyEmbedder("boom")
    for _ in range(3):
        run(tmp_path, rows, flaky, max_attempts=2)
    assert flaky.calls == 2  # third run skips it as dead
    assert run(tmp_path, rows, flaky, max_attempts=2).dead_sources == 1


def test_embedder_version_change_reembeds(tmp_path: Path) -> None:
    rows = [doc("1", "Some text")]
    run(tmp_path, rows)
    s = run(tmp_path, rows, LocalHashEmbedder(version=2))
    assert s.embedded_sources == 1 and chunks(tmp_path)[0]["embeddingVersion"] == 2


def test_summary_file_is_written(tmp_path: Path) -> None:
    run(tmp_path, [doc("1", "Some text")])
    summary = json.loads((tmp_path / "out" / "run-summary.json").read_text())
    assert summary["total_chunks"] == 1 and summary["embedding_model"] == "local-hash"

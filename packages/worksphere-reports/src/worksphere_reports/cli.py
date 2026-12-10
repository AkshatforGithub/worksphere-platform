"""
Command line: `wsreports <command>`.

  analyze    activity export -> project, people, weekly and overdue reports
  generate   deterministic synthetic export (sample data, benchmarks)
  bench      throughput and peak memory on a generated export
  knowledge  documents -> assistant chunks with embeddings (resumable)

Exit codes: 0 success, 1 unusable input or configuration, 2 too many invalid
records, 3 some sources failed to embed (re-run to retry them).
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import sys
import tempfile
import time
import tracemalloc
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from . import __version__
from .knowledge.embeddings import Embedder, LocalHashEmbedder, OpenAICompatibleEmbedder
from .knowledge.pipeline import KnowledgePipeline, PipelineConfig, stderr_log
from .metrics import ActivityAnalyzer
from .models import ActivityEvent
from .reader import InputError, Issue, read_events, read_events_from_api
from .reports import write_report
from .sample import generate_events

EXIT_OK, EXIT_INPUT, EXIT_INVALID, EXIT_PARTIAL = 0, 1, 2, 3


class TooManyInvalid(Exception):
    pass


def analyze(
    events: Iterator[ActivityEvent | Issue],
    *,
    as_of: date,
    out_dir: Path,
    formats: set[str],
    max_error_rate: float,
    errors_cap: int = 1000,
) -> dict[str, Any]:
    """Runs the analyzer over a stream and writes the reports. Returns the summary."""
    started = time.monotonic()
    analyzer = ActivityAnalyzer(as_of)
    counts = {"records": 0, "valid": 0, "invalid": 0, "other_org": 0}
    by_kind: dict[str, int] = {}
    out_dir.mkdir(parents=True, exist_ok=True)
    errors_path = out_dir / "errors.jsonl"
    with errors_path.open("w", encoding="utf-8") as errors:
        for item in events:
            counts["records"] += 1
            if isinstance(item, Issue):
                if item.kind == "other_org":
                    counts["other_org"] += 1
                    continue
                counts["invalid"] += 1
                by_kind[item.kind] = by_kind.get(item.kind, 0) + 1
                if counts["invalid"] <= errors_cap:
                    errors.write(json.dumps({"line": item.line, "kind": item.kind, "message": item.message}) + "\n")
                continue
            counts["valid"] += 1
            analyzer.add(item)
    considered = counts["valid"] + counts["invalid"]
    rate = counts["invalid"] / considered if considered else 0.0
    report = analyzer.report()
    summary = {
        "asOf": as_of.isoformat(),
        **counts,
        "invalidByKind": by_kind,
        "invalidRate": round(rate, 4),
        "duplicates": report.duplicates,
        "eventsApplied": report.events_applied,
        "tasksTracked": len(analyzer.tasks),
        "projects": len(report.projects),
        "overdueTasks": len(report.overdue),
        "firstEventAt": report.first_event_at,
        "lastEventAt": report.last_event_at,
        "seconds": round(time.monotonic() - started, 3),
        "generatedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "version": __version__,
    }
    write_report(report, out_dir, formats, summary)
    if rate > max_error_rate:
        raise TooManyInvalid(
            f"{counts['invalid']} of {considered} records were invalid ({rate:.1%}, limit {max_error_rate:.1%}); see {errors_path}"
        )
    return summary


def _cmd_analyze(args: argparse.Namespace) -> int:
    formats = {f.strip() for f in args.format.split(",") if f.strip()}
    if not formats <= {"csv", "json"}:
        raise InputError("--format takes csv, json or both")
    as_of = date.fromisoformat(args.as_of) if args.as_of else datetime.now(UTC).date()
    if args.api_url:
        events = read_events_from_api(
            args.api_url, os.environ.get("WORKSPHERE_TOKEN", ""), since=args.since, project_id=args.project
        )
    else:
        if not args.input:
            raise InputError("give an input file (or - for stdin), or --api-url")
        events = read_events(args.input, org_id=args.org, fmt=args.input_format)
    summary = analyze(events, as_of=as_of, out_dir=Path(args.out), formats=formats, max_error_rate=args.max_error_rate)
    print(
        f"{summary['valid']} events ({summary['invalid']} invalid, {summary['duplicates']} duplicates) -> {summary['projects']} projects, "
        f"{summary['overdueTasks']} overdue tasks. Reports in {args.out}"
    )
    return EXIT_OK


def _cmd_generate(args: argparse.Namespace) -> int:
    lines = generate_events(
        events=args.events,
        tasks=args.tasks,
        seed=args.seed,
        org_id=args.org,
        bad_rate=args.bad_rate,
        duplicate_rate=args.duplicate_rate,
    )
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        # No file name and mtime=0 in the gzip header keep the output byte-identical between runs.
        raw = gzip.GzipFile(filename="", fileobj=f, mode="wb", mtime=0) if out.suffix == ".gz" else f
        for line in lines:
            raw.write((line + "\n").encode())
        if raw is not f:
            raw.close()
    print(f"wrote {args.events} lines to {out}")
    return EXIT_OK


def _cmd_bench(args: argparse.Namespace) -> int:
    results = []
    with tempfile.TemporaryDirectory() as tmp:
        for n in args.sizes:
            path = Path(tmp) / f"events-{n}.jsonl.gz"
            with gzip.GzipFile(path, "wb", mtime=0) as raw:
                for line in generate_events(events=n, tasks=args.tasks, seed=7):
                    raw.write((line + "\n").encode())
            tracemalloc.start()
            started = time.perf_counter()
            summary = analyze(
                read_events(str(path)),
                as_of=date(2026, 12, 10),
                out_dir=Path(tmp) / f"out-{n}",
                formats={"csv"},
                max_error_rate=1.0,
            )
            seconds = time.perf_counter() - started
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            results.append(
                {
                    "events": n,
                    "tasks": summary["tasksTracked"],
                    "seconds": round(seconds, 2),
                    "eventsPerSecond": round(n / seconds),
                    "peakMiB": round(peak / 2**20, 1),
                }
            )
    print(json.dumps(results, indent=2))
    return EXIT_OK


def _embedder(args: argparse.Namespace) -> Embedder:
    if args.embedder == "local":
        return LocalHashEmbedder(version=args.embedding_version)
    key = os.environ.get("EMBEDDING_API_KEY", "")
    if not key or not args.embedding_model:
        raise InputError("openai-compatible embeddings need EMBEDDING_API_KEY and --embedding-model")
    return OpenAICompatibleEmbedder(
        base_url=args.embedding_base_url, api_key=key, model=args.embedding_model, version=args.embedding_version
    )


def _cmd_knowledge(args: argparse.Namespace) -> int:
    out = Path(args.out)
    pipeline = KnowledgePipeline(
        PipelineConfig(org_id=args.org, batch_size=args.batch_size, max_attempts=args.max_attempts),
        _embedder(args),
        out / "state.sqlite",
        log=(lambda _event: None) if args.quiet else stderr_log,
    )
    try:
        summary = pipeline.run(args.input, out)
    finally:
        pipeline.close()
    print(
        f"{summary.embedded_sources} sources embedded ({summary.chunks_written} chunks), {summary.unchanged} unchanged, "
        f"{summary.deleted} removed, {summary.invalid} invalid, {summary.failed_sources} failed. {summary.total_chunks} chunks in {out / 'chunks.jsonl'}"
    )
    if summary.invalid and summary.lines and summary.invalid / summary.lines > args.max_error_rate:
        return EXIT_INVALID
    return EXIT_OK if summary.ok else EXIT_PARTIAL


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="wsreports", description="WorkSphere activity reports and assistant knowledge pipeline."
    )
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--debug", action="store_true", help="show full tracebacks on errors")
    sub = p.add_subparsers(dest="command", required=True)

    a = sub.add_parser("analyze", help="build reports from an activity export")
    a.add_argument("input", nargs="?", help="export file (.jsonl, .csv, optionally .gz) or - for stdin")
    a.add_argument("--input-format", choices=["auto", "jsonl", "csv"], default="auto")
    a.add_argument("--api-url", help="read the export from a WorkSphere API instead (token in WORKSPHERE_TOKEN)")
    a.add_argument("--since", help="with --api-url: only events at or after this ISO time")
    a.add_argument("--project", help="with --api-url: only this project id")
    a.add_argument("--org", help="refuse events from any other organization")
    a.add_argument("--as-of", help="date overdue is measured against (YYYY-MM-DD, default today UTC)")
    a.add_argument("--out", default="out/reports", help="output directory")
    a.add_argument("--format", default="csv,json", help="csv, json or both")
    a.add_argument(
        "--max-error-rate", type=float, default=0.05, help="fail if more than this share of records is invalid"
    )
    a.set_defaults(run=_cmd_analyze)

    g = sub.add_parser("generate", help="write a deterministic synthetic export")
    g.add_argument("--events", type=int, default=10_000)
    g.add_argument("--tasks", type=int, default=500)
    g.add_argument("--seed", type=int, default=1)
    g.add_argument("--org", default="org_acme")
    g.add_argument("--bad-rate", type=float, default=0.0)
    g.add_argument("--duplicate-rate", type=float, default=0.0)
    g.add_argument("--out", required=True)
    g.set_defaults(run=_cmd_generate)

    b = sub.add_parser("bench", help="measure throughput and peak memory")
    b.add_argument("--sizes", type=int, nargs="+", default=[50_000, 200_000])
    b.add_argument("--tasks", type=int, default=2_000)
    b.set_defaults(run=_cmd_bench)

    k = sub.add_parser("knowledge", help="build assistant chunks from a document export")
    k.add_argument("input", help="documents (.jsonl, optionally .gz) or - for stdin")
    k.add_argument(
        "--org", required=True, help="the organization being processed; other organizations' documents are refused"
    )
    k.add_argument(
        "--out", default="out/knowledge", help="output directory (chunks.jsonl, state.sqlite, run-summary.json)"
    )
    k.add_argument("--embedder", choices=["local", "openai-compatible"], default="local")
    k.add_argument("--embedding-model", default="")
    k.add_argument("--embedding-base-url", default="https://api.openai.com/v1")
    k.add_argument("--embedding-version", type=int, default=1)
    k.add_argument("--batch-size", type=int, default=32)
    k.add_argument("--max-attempts", type=int, default=3)
    k.add_argument("--max-error-rate", type=float, default=0.05)
    k.add_argument("--quiet", action="store_true", help="no progress log on stderr")
    k.set_defaults(run=_cmd_knowledge)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        code: int = args.run(args)
        return code
    except TooManyInvalid as err:
        print(f"error: {err}", file=sys.stderr)
        return EXIT_INVALID
    except (InputError, ValueError, OSError) as err:
        if args.debug:
            raise
        print(f"error: {err}", file=sys.stderr)
        return EXIT_INPUT


if __name__ == "__main__":
    raise SystemExit(main())

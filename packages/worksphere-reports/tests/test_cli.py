import gzip
import hashlib
import json
from pathlib import Path

import pytest

from worksphere_reports.cli import EXIT_INPUT, EXIT_INVALID, EXIT_OK, main


def test_generate_is_deterministic(tmp_path: Path) -> None:
    a, b = tmp_path / "a.jsonl.gz", tmp_path / "b.jsonl.gz"
    assert main(["generate", "--events", "500", "--seed", "4", "--out", str(a)]) == EXIT_OK
    assert main(["generate", "--events", "500", "--seed", "4", "--out", str(b)]) == EXIT_OK
    assert hashlib.sha256(a.read_bytes()).digest() == hashlib.sha256(b.read_bytes()).digest()
    assert len(gzip.decompress(a.read_bytes()).splitlines()) == 500


def test_analyze_writes_all_reports(tmp_path: Path) -> None:
    data = tmp_path / "e.jsonl"
    main(["generate", "--events", "2000", "--tasks", "100", "--duplicate-rate", "0.02", "--out", str(data)])
    out = tmp_path / "out"
    assert main(["analyze", str(data), "--as-of", "2026-10-01", "--out", str(out)]) == EXIT_OK
    for name in ["projects", "people", "weekly", "overdue"]:
        assert (out / f"{name}.csv").exists() and (out / f"{name}.json").exists()
    summary = json.loads((out / "summary.json").read_text())
    assert summary["valid"] == 2000 and summary["duplicates"] > 0 and summary["invalid"] == 0
    projects = json.loads((out / "projects.json").read_text())
    assert sum(p["tasks_created"] for p in projects) == summary["tasksTracked"] == 100


def test_too_many_invalid_records_fails_but_still_writes(tmp_path: Path) -> None:
    data = tmp_path / "e.jsonl"
    main(["generate", "--events", "1000", "--bad-rate", "0.2", "--out", str(data)])
    out = tmp_path / "out"
    assert main(["analyze", str(data), "--out", str(out)]) == EXIT_INVALID
    assert (out / "summary.json").exists() and (out / "errors.jsonl").read_text().count("\n") > 100
    assert main(["analyze", str(data), "--out", str(out), "--max-error-rate", "0.5"]) == EXIT_OK


def test_input_errors_are_one_line(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "out"
    assert main(["analyze", str(tmp_path / "missing.jsonl"), "--out", str(out)]) == EXIT_INPUT
    assert main(["analyze", "--format", "xml", str(tmp_path / "x"), "--out", str(out)]) == EXIT_INPUT
    assert main(["analyze", "--api-url", "http://127.0.0.1:9", "--out", str(out)]) == EXIT_INPUT  # no token
    assert not out.exists()  # nothing half-written when the input is unusable
    errors = capsys.readouterr().err.strip().splitlines()
    assert len(errors) == 3 and all(e.startswith("error: ") for e in errors)
    assert "WORKSPHERE_TOKEN" in errors[2] and "Traceback" not in capsys.readouterr().err

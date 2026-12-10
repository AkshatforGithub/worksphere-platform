"""Writes a Report as CSV and/or JSON. Files appear atomically (write, then rename)."""

from __future__ import annotations

import csv
import json
import os
from collections.abc import Iterable
from dataclasses import asdict, fields, is_dataclass
from pathlib import Path
from typing import Any

from .metrics import OverdueRow, PersonRow, ProjectRow, Report, WeekRow

TABLES: dict[str, type] = {"projects": ProjectRow, "people": PersonRow, "weekly": WeekRow, "overdue": OverdueRow}


def _atomic_write(path: Path, write: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as f:
        write(f)
    os.replace(tmp, path)


def write_csv(path: Path, row_type: type, rows: Iterable[Any]) -> None:
    names = [f.name for f in fields(row_type)]

    def write(f: Any) -> None:
        writer = csv.writer(f)
        writer.writerow(names)
        for row in rows:
            writer.writerow(["" if getattr(row, n) is None else getattr(row, n) for n in names])

    _atomic_write(path, write)


def write_json(path: Path, payload: Any) -> None:
    def write(f: Any) -> None:
        json.dump(payload, f, indent=2, ensure_ascii=False, default=str)
        f.write("\n")

    _atomic_write(path, write)


def table_rows(report: Report) -> dict[str, list[Any]]:
    return {"projects": report.projects, "people": report.people, "weekly": report.weeks, "overdue": report.overdue}


def write_report(report: Report, out_dir: Path, formats: set[str], summary: dict[str, Any]) -> list[Path]:
    """Writes one file per table and format, plus summary.json. Returns the paths written."""
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for name, rows in table_rows(report).items():
        if "csv" in formats:
            write_csv(out_dir / f"{name}.csv", TABLES[name], rows)
            written.append(out_dir / f"{name}.csv")
        if "json" in formats:
            write_json(
                out_dir / f"{name}.json", [asdict(r) for r in rows if is_dataclass(r) and not isinstance(r, type)]
            )
            written.append(out_dir / f"{name}.json")
    write_json(out_dir / "summary.json", summary)
    written.append(out_dir / "summary.json")
    return written

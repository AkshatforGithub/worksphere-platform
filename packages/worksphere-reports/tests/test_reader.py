import gzip
import json
from pathlib import Path

import pytest

from worksphere_reports.models import ActivityEvent
from worksphere_reports.reader import InputError, Issue, read_events

EVENT = {
    "id": "ev_1",
    "occurredAt": "2026-11-01T10:00:00Z",
    "orgId": "org_acme",
    "projectId": "p_platform",
    "projectKey": "WS",
    "taskId": "t1",
    "taskKey": "WS-1",
    "actorId": "u_pm",
    "type": "task.created",
    "data": {"status": "todo"},
}


def write_jsonl(path: Path, rows: list[object]) -> Path:
    path.write_text("\n".join(r if isinstance(r, str) else json.dumps(r) for r in rows) + "\n")
    return path


def test_reads_valid_jsonl(tmp_path: Path) -> None:
    items = list(read_events(str(write_jsonl(tmp_path / "e.jsonl", [EVENT]))))
    assert len(items) == 1 and isinstance(items[0], ActivityEvent)
    assert items[0].task_key == "WS-1"


def test_reports_bad_lines_without_echoing_content(tmp_path: Path) -> None:
    rows = [
        "not json secret@example.com",
        {**EVENT, "occurredAt": "yesterday"},
        {**EVENT, "occurredAt": "2026-11-01T10:00:00"},
        [1, 2],
        {**EVENT, "type": "BAD"},
    ]
    items = list(read_events(str(write_jsonl(tmp_path / "e.jsonl", rows))))
    assert all(isinstance(i, Issue) for i in items)
    assert [i.kind for i in items if isinstance(i, Issue)] == ["json", "schema", "schema", "schema", "schema"]
    assert all("secret@" not in i.message for i in items if isinstance(i, Issue))


def test_refuses_other_orgs_when_scoped(tmp_path: Path) -> None:
    path = write_jsonl(tmp_path / "e.jsonl", [EVENT, {**EVENT, "id": "ev_2", "orgId": "org_globex"}])
    kinds = [
        type(i).__name__ if isinstance(i, ActivityEvent) else i.kind for i in read_events(str(path), org_id="org_acme")
    ]
    assert kinds == ["ActivityEvent", "other_org"]


def test_reads_gzip_and_csv(tmp_path: Path) -> None:
    gz = tmp_path / "e.jsonl.gz"
    with gzip.open(gz, "wt") as f:
        f.write(json.dumps(EVENT) + "\n")
    assert isinstance(next(read_events(str(gz))), ActivityEvent)
    csv_path = tmp_path / "e.csv"
    csv_path.write_text(
        'id,occurredAt,orgId,projectKey,taskId,actorId,type,data\nev_1,2026-11-01T10:00:00Z,org_acme,WS,t1,u_pm,task.created,"{""status"": ""done""}"\nev_2,2026-11-01T10:00:00Z,org_acme,WS,t1,u_pm,task.updated,{oops\n'
    )
    items = list(read_events(str(csv_path)))
    assert isinstance(items[0], ActivityEvent) and items[0].data == {"status": "done"}
    assert isinstance(items[1], Issue) and items[1].kind == "json"


def test_missing_file_and_columns_are_input_errors(tmp_path: Path) -> None:
    with pytest.raises(InputError):
        list(read_events(str(tmp_path / "nope.jsonl")))
    (tmp_path / "bad.csv").write_text("id,type\n1,x\n")
    with pytest.raises(InputError, match="missing columns"):
        list(read_events(str(tmp_path / "bad.csv")))

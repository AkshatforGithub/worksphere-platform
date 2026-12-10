"""
Streaming input: one record at a time from JSON Lines or CSV, plain or gzip,
a file, stdin or the WorkSphere API. Nothing here holds more than one line.

Each line becomes either an ActivityEvent or an Issue describing why it was
rejected. Issues never echo the line's content (it may hold personal data),
only where and why.
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, TextIO

from pydantic import ValidationError

from .models import ActivityEvent

MAX_LINE_CHARS = 1_000_000
IssueKind = Literal["json", "schema", "too_long", "other_org"]


@dataclass(frozen=True, slots=True)
class Issue:
    line: int
    kind: IssueKind
    message: str


class InputError(Exception):
    """A problem with the input as a whole (missing file, refused API call). Safe to show."""


@contextmanager
def open_text(source: str) -> Iterator[TextIO]:
    """Opens a path ("-" for stdin), decompressing .gz transparently."""
    if source == "-":
        yield sys.stdin
        return
    path = Path(source)
    if not path.is_file():
        raise InputError(f"input file not found: {source}")
    if path.suffix == ".gz":
        with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
            yield f
    else:
        with path.open("r", encoding="utf-8", newline="") as f:
            yield f


def _validate(line_no: int, obj: object, org_id: str | None) -> ActivityEvent | Issue:
    if not isinstance(obj, dict):
        return Issue(line_no, "schema", "expected a JSON object")
    try:
        event = ActivityEvent.model_validate(obj)
    except ValidationError as err:
        first = err.errors()[0]
        where = ".".join(str(p) for p in first["loc"]) or "record"
        return Issue(line_no, "schema", f"{where}: {first['msg']}")
    if org_id is not None and event.org_id != org_id:
        return Issue(line_no, "other_org", "event belongs to another organization")
    return event


def parse_jsonl(lines: Iterable[str], org_id: str | None = None) -> Iterator[ActivityEvent | Issue]:
    for line_no, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        if len(line) > MAX_LINE_CHARS:
            yield Issue(line_no, "too_long", f"line longer than {MAX_LINE_CHARS} characters")
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as err:
            yield Issue(line_no, "json", f"invalid JSON at column {err.colno}")
            continue
        yield _validate(line_no, obj, org_id)


CSV_COLUMNS = ("id", "occurredAt", "orgId", "projectId", "projectKey", "taskId", "taskKey", "actorId", "type", "data")


def parse_csv(f: TextIO, org_id: str | None = None) -> Iterator[ActivityEvent | Issue]:
    """CSV with the export's field names as headers; `data` holds a JSON object."""
    csv.field_size_limit(MAX_LINE_CHARS)
    reader = csv.DictReader(f)
    missing = {"id", "occurredAt", "orgId", "actorId", "type"} - set(reader.fieldnames or [])
    if missing:
        raise InputError(f"CSV is missing columns: {', '.join(sorted(missing))}")
    for row in reader:
        line_no = reader.line_num
        record: dict[str, object] = {k: (v if v != "" else None) for k, v in row.items() if k in CSV_COLUMNS}
        raw_data = row.get("data") or "{}"
        try:
            record["data"] = json.loads(raw_data)
        except json.JSONDecodeError:
            yield Issue(line_no, "json", "data column is not valid JSON")
            continue
        yield _validate(line_no, record, org_id)


def read_events(
    source: str, org_id: str | None = None, fmt: Literal["auto", "jsonl", "csv"] = "auto"
) -> Iterator[ActivityEvent | Issue]:
    """Events from a file or stdin. Format comes from the extension unless given."""
    # Checked now, not on first read, so callers fail before creating any output.
    if source != "-" and not Path(source).is_file():
        raise InputError(f"input file not found: {source}")
    kind = fmt
    if kind == "auto":
        kind = "csv" if source.removesuffix(".gz").endswith(".csv") else "jsonl"

    def events() -> Iterator[ActivityEvent | Issue]:
        with open_text(source) as f:
            yield from (parse_csv(f, org_id) if kind == "csv" else parse_jsonl(f, org_id))

    return events()


def read_events_from_api(
    base_url: str, token: str, *, since: str | None = None, project_id: str | None = None, timeout: float = 30.0
) -> Iterator[ActivityEvent | Issue]:
    """
    Streams the export straight from the API as the signed-in user, so the API's
    own permission check decides what may be read (owners and project managers).
    """
    if not token:
        raise InputError("set WORKSPHERE_TOKEN to an access token to read from the API")
    query = urllib.parse.urlencode({k: v for k, v in {"since": since, "projectId": project_id}.items() if v})
    url = f"{base_url.rstrip('/')}/api/v1/exports/activity" + (f"?{query}" if query else "")
    request = urllib.request.Request(
        url, headers={"authorization": f"Bearer {token}", "accept": "application/x-ndjson"}
    )
    try:
        response = urllib.request.urlopen(request, timeout=timeout)
    except urllib.error.HTTPError as err:
        reasons = {
            401: "the token was refused; sign in again",
            403: "this account may not export activity (owners and project managers only)",
        }
        raise InputError(f"API returned {err.code}: {reasons.get(err.code, 'request failed')}") from None
    except urllib.error.URLError as err:
        raise InputError(f"could not reach the API at {base_url}: {err.reason}") from None

    def events() -> Iterator[ActivityEvent | Issue]:
        with response:
            yield from parse_jsonl(io.TextIOWrapper(response, encoding="utf-8"))

    return events()

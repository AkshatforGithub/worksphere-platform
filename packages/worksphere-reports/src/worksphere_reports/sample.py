"""
Deterministic synthetic activity exports, for the sample dataset, tests and the
benchmark. The same arguments always produce byte-identical output.
"""

from __future__ import annotations

import json
import random
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta

STATUSES = ["todo", "in_progress", "review", "done"]
PRIORITIES = ["low", "medium", "high"]


def generate_events(
    *,
    events: int,
    tasks: int,
    seed: int,
    org_id: str = "org_acme",
    projects: tuple[str, ...] = ("WS", "CP", "DM"),
    people: int = 12,
    start: date = date(2026, 9, 1),
    bad_rate: float = 0.0,
    duplicate_rate: float = 0.0,
) -> Iterator[str]:
    """Yields JSON lines: task lifecycles plus comments, in time order, with optional bad and repeated lines."""
    rng = random.Random(seed)
    users = [f"u_{i:03d}" for i in range(people)]
    clock = datetime(start.year, start.month, start.day, 9, tzinfo=UTC)
    state: dict[int, dict[str, object]] = {}
    numbers = dict.fromkeys(projects, 0)
    previous: str | None = None
    for n in range(events):
        clock += timedelta(seconds=rng.randint(30, 600))
        if previous is not None and rng.random() < duplicate_rate:
            yield previous
            continue
        if rng.random() < bad_rate:
            yield rng.choice(
                [
                    '{"id": "broken"',
                    '{"id": "e", "type": "task.created"}',
                    "not json at all",
                    '{"id": "x", "occurredAt": "yesterday"}',
                ]
            )
            continue
        t = rng.randrange(tasks)
        s = state.get(t)
        base = {
            "id": f"ev_{seed}_{n:07d}",
            "occurredAt": clock.isoformat().replace("+00:00", "Z"),
            "orgId": org_id,
            "actorId": rng.choice(users),
        }
        if s is None:
            project = projects[t % len(projects)]
            numbers[project] += 1
            due = clock.date() + timedelta(days=rng.randint(-5, 40))
            s = {
                "project": project,
                "key": f"{project}-{numbers[project]}",
                "status": "todo",
                "assignee": rng.choice([*users, None]),
            }
            state[t] = s
            record = {
                **base,
                "projectId": f"p_{project.lower()}",
                "projectKey": project,
                "taskId": f"tsk_{seed}_{t:06d}",
                "taskKey": s["key"],
                "type": "task.created",
                "data": {
                    "title": f"Task {s['key']}",
                    "number": numbers[project],
                    "status": "todo",
                    "priority": rng.choice(PRIORITIES),
                    "assigneeId": s["assignee"],
                    "dueDate": due.isoformat(),
                },
            }
        else:
            common = {
                **base,
                "projectId": f"p_{str(s['project']).lower()}",
                "projectKey": s["project"],
                "taskId": f"tsk_{seed}_{t:06d}",
                "taskKey": s["key"],
            }
            roll = rng.random()
            # Finished work is mostly discussed, occasionally reopened.
            if s["status"] == "done" and roll < 0.9:
                roll = 0.95
            if roll < 0.55:
                current = str(s["status"])
                options = [x for x in STATUSES if x != current] if current != "done" else ["in_progress"]
                nxt = (
                    rng.choice(options)
                    if current == "done"
                    else STATUSES[min(STATUSES.index(current) + rng.choice([1, 1, 1, 2]), 3)]
                )
                s["status"] = nxt
                record = {
                    **common,
                    "type": "task.updated",
                    "data": {"from": {"status": current}, "to": {"status": nxt}},
                }
            elif roll < 0.7:
                assignee = rng.choice(users)
                record = {
                    **common,
                    "type": "task.updated",
                    "data": {"from": {"assigneeId": s["assignee"]}, "to": {"assigneeId": assignee}},
                }
                s["assignee"] = assignee
            else:
                record = {**common, "type": "comment.added", "data": {"commentId": f"c_{n}"}}
        previous = json.dumps(record, separators=(",", ":"))
        yield previous

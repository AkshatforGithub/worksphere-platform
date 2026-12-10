from datetime import date
from typing import Any

from worksphere_reports.metrics import ActivityAnalyzer, percentile
from worksphere_reports.models import ActivityEvent


def ev(
    id: str, at: str, type: str, task: str | None = "t1", data: dict[str, Any] | None = None, actor: str = "u_pm"
) -> ActivityEvent:
    return ActivityEvent.model_validate(
        {
            "id": id,
            "occurredAt": f"2026-11-{at}Z",
            "orgId": "org_acme",
            "projectKey": "WS",
            "taskId": task,
            "taskKey": f"WS-{task}" if task else None,
            "actorId": actor,
            "type": type,
            "data": data or {},
        }
    )


def run(events: list[ActivityEvent], as_of: date = date(2026, 11, 20)) -> Any:
    a = ActivityAnalyzer(as_of)
    for e in events:
        a.add(e)
    return a.report()


def test_lifecycle_cycle_time_and_reopen() -> None:
    r = run(
        [
            ev(
                "1",
                "01T00:00:00",
                "task.created",
                data={"status": "todo", "assigneeId": "u_dev", "dueDate": "2026-11-10"},
            ),
            ev("2", "03T00:00:00", "task.updated", data={"from": {"status": "todo"}, "to": {"status": "done"}}),
            ev("3", "04T00:00:00", "task.updated", data={"from": {"status": "done"}, "to": {"status": "in_progress"}}),
            ev("4", "05T00:00:00", "task.updated", data={"from": {"status": "in_progress"}, "to": {"status": "done"}}),
            ev("5", "05T01:00:00", "comment.added", task="t1"),
        ]
    )
    p = r.projects[0]
    assert (p.tasks_created, p.tasks_completed, p.tasks_reopened, p.open_tasks, p.comments) == (1, 1, 1, 0, 1)
    assert p.cycle_time_median_days == 2.0  # first completion counts
    assert next(x for x in r.people if x.user_id == "u_dev").tasks_completed == 1
    assert r.overdue == []


def test_duplicates_are_skipped() -> None:
    created = ev("1", "01T00:00:00", "task.created", data={"status": "todo"})
    r = run([created, created, ev("2", "02T00:00:00", "comment.added"), ev("2", "02T00:00:00", "comment.added")])
    assert r.duplicates == 2 and r.projects[0].tasks_created == 1 and r.projects[0].comments == 1


def test_overdue_uses_latest_due_date_and_skips_done_and_deleted() -> None:
    r = run(
        [
            ev(
                "1",
                "01T00:00:00",
                "task.created",
                task="a",
                data={"status": "todo", "dueDate": "2026-11-05", "title": "Late"},
            ),
            ev("2", "01T00:00:00", "task.created", task="b", data={"status": "todo", "dueDate": "2026-11-05"}),
            ev("3", "02T00:00:00", "task.updated", task="b", data={"to": {"dueDate": "2026-12-01"}}),
            ev("4", "01T00:00:00", "task.created", task="c", data={"status": "done", "dueDate": "2026-11-01"}),
            ev("5", "01T00:00:00", "task.created", task="d", data={"status": "todo", "dueDate": "2026-11-01"}),
            ev("6", "02T00:00:00", "task.deleted", task="d"),
        ]
    )
    assert [(o.task_key, o.days_overdue, o.title) for o in r.overdue] == [("WS-a", 15, "Late")]


def test_update_before_create_is_tolerated() -> None:
    r = run(
        [
            ev("2", "02T00:00:00", "task.updated", data={"to": {"status": "review"}}),
            ev("1", "01T00:00:00", "task.created", data={"status": "todo", "dueDate": "2026-11-05"}),
        ]
    )
    assert r.projects[0].tasks_created == 1 and r.overdue[0].status == "review"


def test_weekly_buckets_and_percentiles() -> None:
    r = run([ev("1", "02T00:00:00", "comment.added", task=None), ev("2", "09T00:00:00", "comment.added", task=None)])
    assert [w.week for w in r.weeks] == ["2026-W45", "2026-W46"]
    assert percentile([], 0.5) is None
    assert percentile([1.0, 2.0, 3.0, 4.0], 0.5) == 2.5
    assert percentile([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0], 0.9) == 9.1

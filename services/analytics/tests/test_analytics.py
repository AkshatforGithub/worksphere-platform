"""The scoring rules, checked against a project worked out by hand (see conftest.seed)."""

from datetime import UTC, date, datetime

from worksphere_analytics import analytics
from worksphere_analytics.analytics import TaskRow

AS_OF = date(2026, 11, 20)


def t(
    n: int,
    status: str = "todo",
    *,
    due: str | None = None,
    prio: str = "medium",
    who: str | None = "u1",
    created: str = "2026-10-01",
    done: str | None = None,
    milestone: str | None = None,
) -> TaskRow:
    return TaskRow(
        id=f"t{n}",
        key=f"P-{n}",
        title=f"Task {n}",
        status=status,
        priority=prio,
        assignee_id=who,
        due_date=date.fromisoformat(due) if due else None,
        created_at=datetime.fromisoformat(created).replace(tzinfo=UTC),
        completed_at=datetime.fromisoformat(done).replace(tzinfo=UTC) if done else None,
        milestone_id=milestone,
    )


def test_empty_project_is_healthy_with_no_rates() -> None:
    h = analytics.health([], AS_OF)
    assert h["score"] == 100 and h["status"] == "healthy" and h["completionRate"] is None and h["reasons"] == []


def test_overdue_unassigned_and_due_soon_deductions() -> None:
    tasks = [t(1, due="2026-11-01", prio="high"), t(2, due="2026-11-22", who=None), t(3), t(4)]
    h = analytics.health(tasks, AS_OF)
    codes = {r["code"]: r for r in h["reasons"]}
    assert codes["overdue"]["impact"] == -10 and codes["overdue"]["taskKeys"] == ["P-1"]
    assert codes["high_priority_overdue"]["impact"] == -5
    assert codes["unassigned"]["impact"] == -4  # 1 of 4 open, 15 * 0.25 rounds to 4
    assert codes["due_soon_not_started"]["taskKeys"] == ["P-2"]
    assert h["score"] == 100 - 10 - 5 - 4 - 2


def test_due_today_is_due_soon_not_overdue() -> None:
    h = analytics.health([t(1, due="2026-11-20")], AS_OF)
    assert h["counts"]["overdue"] == 0 and h["counts"]["dueSoon"] == 1


def test_throughput_drop_and_late_forecast() -> None:
    tasks = [t(i, "done", done=d) for i, d in enumerate(["2026-11-03", "2026-11-04", "2026-11-05"])] + [
        t(9, due="2026-12-30")
    ]
    h = analytics.health(tasks, AS_OF, project_due=date(2026, 11, 25))
    codes = {r["code"] for r in h["reasons"]}
    assert codes == {"throughput_drop", "forecast_late"}
    assert h["forecast"]["completedPerWeek"] == 0.75


def test_no_recent_completions_means_no_forecast() -> None:
    h = analytics.health([t(1)], AS_OF, project_due=date(2027, 1, 1))
    assert h["forecast"]["finishDate"] is None and any(r["code"] == "forecast_late" for r in h["reasons"])


def test_cycle_time_percentiles_and_window() -> None:
    tasks = [t(i, "done", created="2026-11-01", done=f"2026-11-{1 + d:02d}") for i, d in enumerate([1, 2, 3, 4, 10])]
    tasks.append(t(99, "done", created="2026-01-01", done="2026-02-01"))  # outside a 90-day window
    c = analytics.cycle_time(tasks, AS_OF)
    assert c["count"] == 5 and c["medianDays"] == 3.0 and c["p90Days"] == 7.6 and c["maxDays"] == 10.0


def test_score_never_goes_below_zero() -> None:
    late = [t(i, due="2026-01-01", prio="high", who=None) for i in range(50)]
    soon = [t(100 + i, due="2026-11-22", who=None) for i in range(5)]
    done_earlier = [t(200 + i, "done", done="2026-11-03") for i in range(3)]
    h = analytics.health(late + soon + done_earlier, AS_OF, project_due=date(2026, 1, 1))
    assert sum(r["impact"] for r in h["reasons"]) < -100
    assert h["score"] == 0 and h["status"] == "critical"


def test_delivery_states() -> None:
    from worksphere_analytics.analytics import MilestoneRow

    tasks = [
        t(1, "done", done="2026-11-18", milestone="a"),
        t(2, milestone="b"),
        t(3, milestone="c"),
        t(4, milestone="d"),
        t(5, "done", done="2026-11-10"),
        t(6, "done", done="2026-11-12"),
    ]
    ms = [
        MilestoneRow("a", "A", date(2026, 11, 1), "open"),
        MilestoneRow("b", "B", date(2026, 11, 10), "open"),
        MilestoneRow("c", "C", date(2026, 11, 22), "open"),
        MilestoneRow("d", "D", date(2027, 3, 1), "open"),
        MilestoneRow("e", "E", None, "open"),
    ]
    d = analytics.delivery(tasks, ms, AS_OF, None)
    assert [m["state"] for m in d["milestones"]] == ["done", "late", "at_risk", "on_track", "done"]
    assert d["onTrack"] is None


def test_benchmark_health_on_ten_thousand_tasks() -> None:
    import time

    tasks = [
        t(
            i,
            "done" if i % 3 == 0 else "todo",
            due=f"2026-{1 + i % 12:02d}-15",
            done="2026-11-10" if i % 3 == 0 else None,
            who=None if i % 7 == 0 else "u1",
        )
        for i in range(10_000)
    ]
    started = time.perf_counter()
    h = analytics.health(tasks, AS_OF)
    assert time.perf_counter() - started < 1.0
    assert h["counts"]["total"] == 10_000

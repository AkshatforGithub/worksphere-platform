"""
Pure analytics over a project's tasks. No I/O: the repository loads rows, these
functions turn them into numbers, so every rule here is unit-tested directly.

Definitions (also returned to callers so nobody has to guess):
- open:        status is not "done"
- overdue:     open and due_date is before as_of
- due soon:    open and due within the next 7 days (inclusive)
- completed:   the first time a task moved to "done" (activity log), or its last
               update when it is done but has no such event (imported data); unknown
               when it was created already done, so it is left out of rates
- cycle time:  completed - created, in days, for tasks that are done now
- throughput:  tasks completed per ISO week
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from worksphere_reports.metrics import percentile

DUE_SOON_DAYS = 7
THROUGHPUT_WEEKS = 6


@dataclass(frozen=True, slots=True)
class TaskRow:
    id: str
    key: str
    title: str
    status: str
    priority: str
    assignee_id: str | None
    due_date: date | None
    created_at: datetime
    completed_at: datetime | None
    milestone_id: str | None = None

    @property
    def open(self) -> bool:
        return self.status != "done"


@dataclass(frozen=True, slots=True)
class MilestoneRow:
    id: str
    name: str
    due_date: date | None
    status: str


@dataclass(frozen=True, slots=True)
class Reason:
    code: str
    message: str
    impact: int
    task_keys: tuple[str, ...] = ()


def plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def iso_week(d: date) -> str:
    y, w, _ = d.isocalendar()
    return f"{y}-W{w:02d}"


def overdue(tasks: Iterable[TaskRow], as_of: date) -> list[TaskRow]:
    return sorted(
        (t for t in tasks if t.open and t.due_date is not None and t.due_date < as_of),
        key=lambda t: (t.due_date, t.key),
    )


def due_soon(tasks: Iterable[TaskRow], as_of: date) -> list[TaskRow]:
    end = as_of + timedelta(days=DUE_SOON_DAYS)
    return sorted(
        (t for t in tasks if t.open and t.due_date is not None and as_of <= t.due_date <= end),
        key=lambda t: (t.due_date, t.key),
    )


def throughput(tasks: Iterable[TaskRow], as_of: date, weeks: int = THROUGHPUT_WEEKS) -> list[tuple[str, int]]:
    """Completions per ISO week for the last `weeks` weeks, oldest first, including empty weeks."""
    first = week_start(as_of) - timedelta(weeks=weeks - 1)
    counts: Counter[date] = Counter()
    for t in tasks:
        if t.status == "done" and t.completed_at is not None:
            d = t.completed_at.astimezone(UTC).date()
            if first <= d <= as_of:
                counts[week_start(d)] += 1
    return [(iso_week(first + timedelta(weeks=i)), counts[first + timedelta(weeks=i)]) for i in range(weeks)]


def cycle_days(tasks: Iterable[TaskRow], as_of: date, window_days: int) -> list[float]:
    since = as_of - timedelta(days=window_days)
    out = []
    for t in tasks:
        if t.status == "done" and t.completed_at is not None and t.completed_at.astimezone(UTC).date() >= since:
            out.append(max(0.0, (t.completed_at - t.created_at).total_seconds() / 86400))
    return sorted(out)


def cycle_time(tasks: Sequence[TaskRow], as_of: date, window_days: int = 90) -> dict[str, object]:
    values = cycle_days(tasks, as_of, window_days)
    by_priority = {}
    for p in ("high", "medium", "low"):
        vs = cycle_days((t for t in tasks if t.priority == p), as_of, window_days)
        by_priority[p] = {"count": len(vs), "medianDays": percentile(vs, 0.5), "p90Days": percentile(vs, 0.9)}
    return {
        "windowDays": window_days,
        "count": len(values),
        "medianDays": percentile(values, 0.5),
        "p75Days": percentile(values, 0.75),
        "p90Days": percentile(values, 0.9),
        "maxDays": round(values[-1], 2) if values else None,
        "byPriority": by_priority,
    }


def weekly_rate(tasks: Sequence[TaskRow], as_of: date, weeks: int = 4) -> float:
    """Average completions per week over the last `weeks` full-or-partial weeks."""
    series = throughput(tasks, as_of, weeks)
    return sum(n for _, n in series) / weeks


def forecast_finish(open_count: int, per_week: float, as_of: date) -> date | None:
    """When the open work would be done at the recent pace; None if nothing is moving."""
    if open_count == 0:
        return as_of
    if per_week <= 0:
        return None
    return as_of + timedelta(days=math.ceil(open_count / per_week * 7))


def health(tasks: Sequence[TaskRow], as_of: date, project_due: date | None = None) -> dict[str, object]:
    """A 0-100 score with the reasons behind it. Each deduction is a checkable fact."""
    open_tasks = [t for t in tasks if t.open]
    late = overdue(tasks, as_of)
    soon = due_soon(tasks, as_of)
    unassigned = [t for t in open_tasks if t.assignee_id is None]
    reasons: list[Reason] = []

    if open_tasks and late:
        ratio = len(late) / len(open_tasks)
        reasons.append(
            Reason(
                "overdue",
                f"{len(late)} of {plural(len(open_tasks), 'open task')} {'is' if len(late) == 1 else 'are'} overdue",
                -round(40 * ratio),
                tuple(t.key for t in late),
            )
        )
    high_late = [t for t in late if t.priority == "high"]
    if high_late:
        reasons.append(
            Reason(
                "high_priority_overdue",
                f"{plural(len(high_late), 'high-priority task')} {'is' if len(high_late) == 1 else 'are'} overdue",
                -min(20, 5 * len(high_late)),
                tuple(t.key for t in high_late),
            )
        )
    if open_tasks and unassigned:
        ratio = len(unassigned) / len(open_tasks)
        reasons.append(
            Reason(
                "unassigned",
                f"{plural(len(unassigned), 'open task')} {'has' if len(unassigned) == 1 else 'have'} no assignee",
                -round(15 * ratio),
                tuple(t.key for t in unassigned),
            )
        )
    not_started_soon = [t for t in soon if t.status == "todo"]
    if not_started_soon:
        reasons.append(
            Reason(
                "due_soon_not_started",
                f"{plural(len(not_started_soon), 'task')} due within {DUE_SOON_DAYS} days {'has' if len(not_started_soon) == 1 else 'have'} not started",
                -min(10, 2 * len(not_started_soon)),
                tuple(t.key for t in not_started_soon),
            )
        )

    series = throughput(tasks, as_of, 4)
    recent, earlier = sum(n for _, n in series[2:]), sum(n for _, n in series[:2])
    if earlier >= 2 and recent < earlier / 2:
        reasons.append(
            Reason("throughput_drop", f"completions fell from {earlier} to {recent} over the last two weeks", -10)
        )

    per_week = weekly_rate(tasks, as_of)
    finish = forecast_finish(len(open_tasks), per_week, as_of)
    if project_due is not None and open_tasks and (finish is None or finish > project_due):
        when = (
            "no recent completions to forecast from" if finish is None else f"forecast to finish {finish.isoformat()}"
        )
        reasons.append(Reason("forecast_late", f"project is due {project_due.isoformat()}, {when}", -15))

    score = max(0, min(100, 100 + sum(r.impact for r in reasons)))
    status = "healthy" if score >= 75 else "at_risk" if score >= 50 else "critical"
    counts = Counter(t.status for t in tasks)
    return {
        "asOf": as_of.isoformat(),
        "score": score,
        "status": status,
        "reasons": [
            {"code": r.code, "message": r.message, "impact": r.impact, "taskKeys": list(r.task_keys)} for r in reasons
        ],
        "counts": {
            "total": len(tasks),
            "open": len(open_tasks),
            "done": counts.get("done", 0),
            "byStatus": {s: counts.get(s, 0) for s in ("todo", "in_progress", "review", "done")},
            "overdue": len(late),
            "dueSoon": len(soon),
            "unassigned": len(unassigned),
        },
        "completionRate": round(counts.get("done", 0) / len(tasks), 3) if tasks else None,
        "throughput": [{"week": w, "completed": n} for w, n in throughput(tasks, as_of)],
        "cycleTime": cycle_time(tasks, as_of),
        "forecast": {
            "completedPerWeek": round(per_week, 2),
            "finishDate": finish.isoformat() if finish else None,
            "projectDueDate": project_due.isoformat() if project_due else None,
        },
        "overdueTasks": [task_ref(t, as_of) for t in late[:20]],
    }


def task_ref(t: TaskRow, as_of: date) -> dict[str, object]:
    return {
        "key": t.key,
        "title": t.title,
        "status": t.status,
        "priority": t.priority,
        "assigneeId": t.assignee_id,
        "dueDate": t.due_date.isoformat() if t.due_date else None,
        "daysOverdue": (as_of - t.due_date).days if t.due_date and t.due_date < as_of and t.open else 0,
    }


def delivery(
    tasks: Sequence[TaskRow], milestones: Sequence[MilestoneRow], as_of: date, project_due: date | None
) -> dict[str, object]:
    """Per milestone: how much is left and whether the recent pace finishes it in time."""
    per_week = weekly_rate(tasks, as_of)
    rows = []
    for m in milestones:
        mine = [t for t in tasks if t.milestone_id == m.id]
        left = sum(1 for t in mine if t.open)
        finish = forecast_finish(left, per_week, as_of)
        if left == 0:
            state = "done"
        elif m.due_date is None:
            state = "no_due_date"
        elif m.due_date < as_of:
            state = "late"
        elif finish is None or finish > m.due_date:
            state = "at_risk"
        else:
            state = "on_track"
        rows.append(
            {
                "id": m.id,
                "name": m.name,
                "dueDate": m.due_date.isoformat() if m.due_date else None,
                "status": m.status,
                "tasks": len(mine),
                "open": left,
                "forecastFinish": finish.isoformat() if finish else None,
                "state": state,
            }
        )
    open_all = sum(1 for t in tasks if t.open)
    finish_all = forecast_finish(open_all, per_week, as_of)
    return {
        "asOf": as_of.isoformat(),
        "completedPerWeek": round(per_week, 2),
        "openTasks": open_all,
        "projectDueDate": project_due.isoformat() if project_due else None,
        "forecastFinish": finish_all.isoformat() if finish_all else None,
        "onTrack": None if project_due is None else (finish_all is not None and finish_all <= project_due),
        "milestones": rows,
        "method": "open tasks divided by the average completions per week over the last 4 weeks",
    }

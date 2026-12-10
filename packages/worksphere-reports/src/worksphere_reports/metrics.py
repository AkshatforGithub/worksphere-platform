"""
Productivity metrics computed in one pass over the activity stream.

Memory grows with the number of tasks, people and weeks, never with the number
of events: each event updates a small per-task state and some counters, then
is dropped. Duplicate deliveries of the same event are skipped using the last
few event ids per task (exports and retries repeat events, rarely far apart).
"""

from __future__ import annotations

import math
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from datetime import UTC, date, datetime

from .models import ActivityEvent, TaskStatus, task_fields

RECENT_IDS_PER_TASK = 32
RECENT_IDS_OTHER = 50_000


@dataclass(slots=True)
class TaskState:
    task_id: str
    key: str | None
    project_key: str | None
    title: str | None = None
    status: TaskStatus = "todo"
    priority: str | None = None
    assignee_id: str | None = None
    due_date: date | None = None
    created_at: datetime | None = None
    first_done_at: datetime | None = None
    deleted: bool = False
    recent_ids: deque[str] = field(default_factory=lambda: deque(maxlen=RECENT_IDS_PER_TASK))


@dataclass(slots=True)
class ProjectCounters:
    created: int = 0
    completed: int = 0
    reopened: int = 0
    comments: int = 0
    cycle_days: list[float] = field(default_factory=list)


@dataclass(slots=True)
class PersonCounters:
    events: int = 0
    tasks_completed: int = 0
    comments: int = 0
    active_days: set[date] = field(default_factory=set)


@dataclass(slots=True)
class WeekCounters:
    events: int = 0
    created: int = 0
    completed: int = 0


@dataclass(frozen=True, slots=True)
class ProjectRow:
    project_key: str
    tasks_created: int
    tasks_completed: int
    tasks_reopened: int
    open_tasks: int
    overdue_tasks: int
    comments: int
    cycle_time_median_days: float | None
    cycle_time_p90_days: float | None


@dataclass(frozen=True, slots=True)
class PersonRow:
    user_id: str
    events: int
    active_days: int
    tasks_completed: int
    comments: int
    open_assigned: int
    overdue_assigned: int


@dataclass(frozen=True, slots=True)
class WeekRow:
    week: str
    events: int
    tasks_created: int
    tasks_completed: int


@dataclass(frozen=True, slots=True)
class OverdueRow:
    task_key: str
    project_key: str
    title: str
    assignee_id: str
    priority: str
    status: str
    due_date: str
    days_overdue: int


@dataclass(frozen=True, slots=True)
class Report:
    as_of: str
    projects: list[ProjectRow]
    people: list[PersonRow]
    weeks: list[WeekRow]
    overdue: list[OverdueRow]
    events_applied: int
    duplicates: int
    first_event_at: str | None
    last_event_at: str | None


def percentile(sorted_values: list[float], q: float) -> float | None:
    """Linear-interpolated percentile (same as numpy's default) of already sorted values."""
    if not sorted_values:
        return None
    pos = (len(sorted_values) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    value = sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (pos - lo)
    return round(value, 2)


def iso_week(d: date) -> str:
    year, week, _ = d.isocalendar()
    return f"{year}-W{week:02d}"


class ActivityAnalyzer:
    """Feed events with `add`, then call `report`. Events should be roughly chronological."""

    def __init__(self, as_of: date) -> None:
        self.as_of = as_of
        self.tasks: dict[str, TaskState] = {}
        self.projects: dict[str, ProjectCounters] = {}
        self.people: dict[str, PersonCounters] = {}
        self.weeks: dict[str, WeekCounters] = {}
        self._other_ids: OrderedDict[str, None] = OrderedDict()
        self.events_applied = 0
        self.duplicates = 0
        self.first_at: datetime | None = None
        self.last_at: datetime | None = None

    # --- input -------------------------------------------------------------

    def add(self, ev: ActivityEvent) -> bool:
        """Applies one event. Returns False if it was a duplicate and skipped."""
        task = self._task(ev) if ev.task_id else None
        if self._seen(ev, task):
            self.duplicates += 1
            return False

        self.events_applied += 1
        at = ev.occurred_at.astimezone(UTC)
        self.first_at = at if self.first_at is None or at < self.first_at else self.first_at
        self.last_at = at if self.last_at is None or at > self.last_at else self.last_at
        person = self.people.setdefault(ev.actor_id, PersonCounters())
        person.events += 1
        person.active_days.add(at.date())
        week = self.weeks.setdefault(iso_week(at.date()), WeekCounters())
        week.events += 1
        project = self.projects.setdefault(ev.project_key or ev.project_id or "(none)", ProjectCounters())

        if ev.type == "task.created" and task is not None:
            self._on_created(task, ev, at, project, week)
        elif ev.type == "task.updated" and task is not None:
            self._on_updated(task, ev, at, project, week)
        elif ev.type == "task.deleted" and task is not None:
            task.deleted = True
        elif ev.type == "comment.added":
            project.comments += 1
            person.comments += 1
        return True

    def _task(self, ev: ActivityEvent) -> TaskState:
        assert ev.task_id is not None
        task = self.tasks.get(ev.task_id)
        if task is None:
            task = TaskState(task_id=ev.task_id, key=ev.task_key, project_key=ev.project_key)
            self.tasks[ev.task_id] = task
        task.key = task.key or ev.task_key
        task.project_key = task.project_key or ev.project_key
        return task

    def _seen(self, ev: ActivityEvent, task: TaskState | None) -> bool:
        if task is not None:
            if ev.id in task.recent_ids:
                return True
            task.recent_ids.append(ev.id)
            return False
        if ev.id in self._other_ids:
            return True
        self._other_ids[ev.id] = None
        if len(self._other_ids) > RECENT_IDS_OTHER:
            self._other_ids.popitem(last=False)
        return False

    def _on_created(
        self, task: TaskState, ev: ActivityEvent, at: datetime, project: ProjectCounters, week: WeekCounters
    ) -> None:
        if task.created_at is None:
            project.created += 1
            week.created += 1
        task.created_at = at if task.created_at is None else min(task.created_at, at)
        fields = task_fields(ev.data)
        if fields is None:
            return
        # An update may have arrived first (out of order); it is newer, so keep what it set.
        if task.title is None:
            task.title = fields.title
        if fields.status and task.first_done_at is None and task.status == "todo":
            task.status = fields.status
        task.priority = task.priority or fields.priority
        task.assignee_id = task.assignee_id or fields.assignee_id
        task.due_date = task.due_date or fields.due_date
        if task.status == "done" and task.first_done_at is None:
            self._complete(task, ev, at, project, week)

    def _on_updated(
        self, task: TaskState, ev: ActivityEvent, at: datetime, project: ProjectCounters, week: WeekCounters
    ) -> None:
        to = task_fields(ev.data.get("to"))
        if to is None:
            return
        given = to.provided()
        if "title" in given and to.title:
            task.title = to.title
        if "priority" in given:
            task.priority = to.priority
        if "assignee_id" in given:
            task.assignee_id = to.assignee_id
        if "due_date" in given:
            task.due_date = to.due_date
        if "status" in given and to.status and to.status != task.status:
            was = task.status
            task.status = to.status
            if to.status == "done" and task.first_done_at is None:
                self._complete(task, ev, at, project, week)
            elif was == "done":
                project.reopened += 1

    def _complete(
        self, task: TaskState, ev: ActivityEvent, at: datetime, project: ProjectCounters, week: WeekCounters
    ) -> None:
        task.first_done_at = at
        project.completed += 1
        week.completed += 1
        # Credit the assignee; if nobody was assigned, whoever closed it.
        self.people.setdefault(task.assignee_id or ev.actor_id, PersonCounters()).tasks_completed += 1
        if task.created_at is not None:
            project.cycle_days.append((at - task.created_at).total_seconds() / 86400)

    # --- output ------------------------------------------------------------

    def is_overdue(self, task: TaskState) -> bool:
        return not task.deleted and task.status != "done" and task.due_date is not None and task.due_date < self.as_of

    def report(self) -> Report:
        open_by_project: dict[str, int] = {}
        overdue_by_project: dict[str, int] = {}
        open_by_person: dict[str, int] = {}
        overdue_by_person: dict[str, int] = {}
        overdue: list[OverdueRow] = []
        for t in self.tasks.values():
            if t.deleted or t.status == "done":
                continue
            pk = t.project_key or "(none)"
            open_by_project[pk] = open_by_project.get(pk, 0) + 1
            if t.assignee_id:
                open_by_person[t.assignee_id] = open_by_person.get(t.assignee_id, 0) + 1
            if self.is_overdue(t):
                assert t.due_date is not None
                overdue_by_project[pk] = overdue_by_project.get(pk, 0) + 1
                if t.assignee_id:
                    overdue_by_person[t.assignee_id] = overdue_by_person.get(t.assignee_id, 0) + 1
                overdue.append(
                    OverdueRow(
                        task_key=t.key or t.task_id,
                        project_key=pk,
                        title=t.title or "",
                        assignee_id=t.assignee_id or "",
                        priority=t.priority or "",
                        status=t.status,
                        due_date=t.due_date.isoformat(),
                        days_overdue=(self.as_of - t.due_date).days,
                    )
                )
        overdue.sort(key=lambda r: (-r.days_overdue, r.task_key))

        projects = []
        for key in sorted(self.projects):
            c = self.projects[key]
            cycle = sorted(c.cycle_days)
            projects.append(
                ProjectRow(
                    project_key=key,
                    tasks_created=c.created,
                    tasks_completed=c.completed,
                    tasks_reopened=c.reopened,
                    open_tasks=open_by_project.get(key, 0),
                    overdue_tasks=overdue_by_project.get(key, 0),
                    comments=c.comments,
                    cycle_time_median_days=percentile(cycle, 0.5),
                    cycle_time_p90_days=percentile(cycle, 0.9),
                )
            )
        people = [
            PersonRow(
                user_id=uid,
                events=p.events,
                active_days=len(p.active_days),
                tasks_completed=p.tasks_completed,
                comments=p.comments,
                open_assigned=open_by_person.get(uid, 0),
                overdue_assigned=overdue_by_person.get(uid, 0),
            )
            for uid, p in sorted(self.people.items())
        ]
        weeks = [
            WeekRow(week=w, events=c.events, tasks_created=c.created, tasks_completed=c.completed)
            for w, c in sorted(self.weeks.items())
        ]
        return Report(
            as_of=self.as_of.isoformat(),
            projects=projects,
            people=people,
            weeks=weeks,
            overdue=overdue,
            events_applied=self.events_applied,
            duplicates=self.duplicates,
            first_event_at=self.first_at.isoformat() if self.first_at else None,
            last_event_at=self.last_at.isoformat() if self.last_at else None,
        )

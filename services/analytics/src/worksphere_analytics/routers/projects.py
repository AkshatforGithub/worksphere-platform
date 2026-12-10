"""Analytics endpoints. The caller comes from the service token; the organization scopes every query."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Body, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import analytics
from ..auth import CallerDep, WorkloadCallerDep
from ..errors import ServiceError, not_found
from ..repository import ProjectRow, Repository

router = APIRouter(prefix="/v1")
ProjectId = Annotated[str, Path(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]
AsOf = Annotated[date | None, Query(alias="asOf", description="Measure against this date instead of today (UTC)")]


def resolve_as_of(as_of: date | None) -> date:
    today = datetime.now(UTC).date()
    if as_of is None:
        return today
    if abs((as_of - today).days) > 366 * 5:
        raise ServiceError(
            400, "VALIDATION", "Some fields are invalid.", details={"asOf": "Must be within five years of today"}
        )
    return as_of


async def load_project(request: Request, org_id: str, project_id: str) -> tuple[Repository, ProjectRow]:
    repo: Repository = request.app.state.repo
    project = await repo.project(org_id, project_id)
    if project is None:
        raise not_found("Project")
    return repo, project


@router.get("/projects/{project_id}/health")
async def project_health(
    request: Request, caller: CallerDep, project_id: ProjectId, as_of: AsOf = None
) -> dict[str, Any]:
    day = resolve_as_of(as_of)
    repo, project = await load_project(request, caller.org_id, project_id)
    tasks = await repo.tasks(caller.org_id, project)
    return {
        "data": {
            "project": {"id": project.id, "key": project.key, "name": project.name},
            **analytics.health(tasks, day, project.due_date),
        }
    }


@router.get("/projects/{project_id}/cycle-time")
async def project_cycle_time(
    request: Request,
    caller: CallerDep,
    project_id: ProjectId,
    as_of: AsOf = None,
    window_days: Annotated[int, Query(alias="windowDays", ge=7, le=365)] = 90,
) -> dict[str, Any]:
    day = resolve_as_of(as_of)
    repo, project = await load_project(request, caller.org_id, project_id)
    tasks = await repo.tasks(caller.org_id, project)
    return {
        "data": {
            "asOf": day.isoformat(),
            **analytics.cycle_time(tasks, day, window_days),
            "throughput": [{"week": w, "completed": n} for w, n in analytics.throughput(tasks, day, 12)],
        }
    }


@router.get("/projects/{project_id}/delivery")
async def project_delivery(
    request: Request, caller: CallerDep, project_id: ProjectId, as_of: AsOf = None
) -> dict[str, Any]:
    day = resolve_as_of(as_of)
    repo, project = await load_project(request, caller.org_id, project_id)
    tasks = await repo.tasks(caller.org_id, project)
    milestones = await repo.milestones(caller.org_id, project.id)
    return {"data": analytics.delivery(tasks, milestones, day, project.due_date)}


@router.get("/workload")
async def workload(
    request: Request,
    caller: WorkloadCallerDep,
    as_of: AsOf = None,
    project_id: Annotated[str | None, Query(alias="projectId", min_length=1, max_length=64)] = None,
) -> dict[str, Any]:
    day = resolve_as_of(as_of)
    repo: Repository = request.app.state.repo
    if project_id is not None:
        await load_project(request, caller.org_id, project_id)
    result = await repo.workload(caller.org_id, day, project_id)
    people = [
        {
            "userId": p["user_id"],
            "name": p["name"],
            "open": p["open"],
            "inProgress": p["in_progress"],
            "overdue": p["overdue"],
            "dueSoon": p["due_soon"],
            "highPriority": p["high_priority"],
            "projects": p["projects"],
            # Weighted open work: overdue and high-priority tasks count extra.
            "load": p["open"] + p["overdue"] + p["high_priority"],
        }
        for p in result["people"]
    ]
    loads = sorted(p["load"] for p in people)
    median = loads[len(loads) // 2] if loads else 0
    for p in people:
        p["overloaded"] = p["load"] >= max(4, 2 * median)
    return {
        "data": {
            "asOf": day.isoformat(),
            "projectId": project_id,
            "unassignedOpen": result["unassigned"],
            "people": people,
            "method": "load = open + overdue + high priority; overloaded = load at least twice the median and at least 4",
        }
    }


class BriefingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    focus: str | None = Field(default=None, max_length=300)

    @field_validator("focus")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return v.strip() or None


@router.post("/projects/{project_id}/briefing")
async def project_briefing(
    request: Request,
    caller: CallerDep,
    project_id: ProjectId,
    body: Annotated[BriefingRequest | None, Body()] = None,
    as_of: AsOf = None,
) -> dict[str, Any]:
    day = resolve_as_of(as_of)
    repo, project = await load_project(request, caller.org_id, project_id)
    tasks = await repo.tasks(caller.org_id, project)
    facts = analytics.health(tasks, day, project.due_date)
    briefing = await request.app.state.briefing.brief(
        caller, project, facts, {t.key for t in tasks}, body.focus if body else None
    )
    return {
        "data": {
            "project": {"id": project.id, "key": project.key, "name": project.name},
            "facts": {k: facts[k] for k in ("asOf", "score", "status", "reasons", "counts", "forecast")},
            "briefing": briefing,
        }
    }

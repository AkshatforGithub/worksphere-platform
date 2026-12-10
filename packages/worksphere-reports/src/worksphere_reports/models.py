"""Typed records for the activity export (GET /api/v1/exports/activity)."""

from __future__ import annotations

from datetime import date
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator

TaskStatus = Literal["todo", "in_progress", "review", "done"]
Priority = Literal["low", "medium", "high"]


class ActivityEvent(BaseModel):
    """One line of the export. Unknown extra fields are ignored; required ones are checked."""

    model_config = ConfigDict(frozen=True, extra="ignore", populate_by_name=True, str_strip_whitespace=True)

    id: str = Field(min_length=1, max_length=64)
    occurred_at: AwareDatetime = Field(alias="occurredAt")
    org_id: str = Field(alias="orgId", min_length=1, max_length=64)
    project_id: str | None = Field(default=None, alias="projectId", max_length=64)
    project_key: str | None = Field(default=None, alias="projectKey", max_length=16)
    task_id: str | None = Field(default=None, alias="taskId", max_length=64)
    task_key: str | None = Field(default=None, alias="taskKey", max_length=32)
    actor_id: str = Field(alias="actorId", min_length=1, max_length=64)
    type: str = Field(min_length=3, max_length=64, pattern=r"^[a-z_]+\.[a-z_]+$")
    data: dict[str, Any] = Field(default_factory=dict)


class TaskFields(BaseModel):
    """Task fields that may appear in task.created data or a task.updated "to"/"from" map."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    title: str | None = Field(default=None, max_length=200)
    status: TaskStatus | None = None
    priority: Priority | None = None
    assignee_id: str | None = Field(default=None, alias="assigneeId")
    due_date: date | None = Field(default=None, alias="dueDate")

    @field_validator("due_date", mode="before")
    @classmethod
    def _empty_is_none(cls, v: object) -> object:
        return None if v == "" else v

    def provided(self) -> set[str]:
        """Field names present in the source map (an explicit null counts: it clears the value)."""
        return set(self.model_fields_set)


def task_fields(data: object) -> TaskFields | None:
    """Parses a task field map leniently: returns None instead of raising on bad data."""
    if not isinstance(data, dict):
        return None
    try:
        return TaskFields.model_validate(data)
    except ValidationError:
        return None

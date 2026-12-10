"""Read-only queries. Every one is scoped by organization, so another org's project is simply not found."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

from .analytics import MilestoneRow, TaskRow

Pool = AsyncConnectionPool[AsyncConnection[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class ProjectRow:
    id: str
    key: str
    name: str
    due_date: date | None


class Repository:
    def __init__(self, pool: Pool) -> None:
        self.pool = pool

    async def ping(self) -> None:
        async with self.pool.connection() as conn:
            await conn.execute("select 1")

    async def project(self, org_id: str, project_id: str) -> ProjectRow | None:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                "select id, key, name, due_date from projects where org_id = %s and id = %s and archived_at is null",
                (org_id, project_id),
            )
            row = await cur.fetchone()
        return ProjectRow(row["id"], row["key"], row["name"], row["due_date"]) if row else None

    async def tasks(self, org_id: str, project: ProjectRow) -> list[TaskRow]:
        # Completion time: the first move to "done" in the activity log. Tasks that are done without
        # such an event (imported) fall back to their last update, but only if that update came later
        # than creation: a task created as "done" has no knowable completion time and is left out.
        sql = """
            with done_events as (
              select task_id, min(created_at) as done_at
                from activity_events
               where org_id = %(org)s and project_id = %(project)s and type = 'task.updated'
                 and data -> 'to' ->> 'status' = 'done'
               group by task_id
            )
            select t.id, t.number, t.title, t.status, t.priority, t.assignee_id, t.due_date, t.created_at,
                   t.milestone_id,
                   case when t.status = 'done' then coalesce(d.done_at, case when t.updated_at > t.created_at + interval '1 minute' then t.updated_at end) end as completed_at
              from tasks t
              left join done_events d on d.task_id = t.id
             where t.org_id = %(org)s and t.project_id = %(project)s
             order by t.number
        """
        async with self.pool.connection() as conn:
            cur = await conn.execute(sql, {"org": org_id, "project": project.id})
            rows = await cur.fetchall()
        return [
            TaskRow(
                id=r["id"],
                key=f"{project.key}-{r['number']}",
                title=r["title"],
                status=r["status"],
                priority=r["priority"],
                assignee_id=r["assignee_id"],
                due_date=r["due_date"],
                created_at=r["created_at"],
                completed_at=r["completed_at"],
                milestone_id=r["milestone_id"],
            )
            for r in rows
        ]

    async def milestones(self, org_id: str, project_id: str) -> list[MilestoneRow]:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                "select id, name, due_date, status from milestones where org_id = %s and project_id = %s order by due_date nulls last, name",
                (org_id, project_id),
            )
            rows = await cur.fetchall()
        return [MilestoneRow(r["id"], r["name"], r["due_date"], r["status"]) for r in rows]

    async def workload(self, org_id: str, as_of: date, project_id: str | None) -> dict[str, Any]:
        """Open work per member of the organization (members with nothing open are included)."""
        sql = """
            select m.user_id, u.name,
                   count(t.id) as open,
                   count(t.id) filter (where t.due_date < %(as_of)s) as overdue,
                   count(t.id) filter (where t.due_date between %(as_of)s and %(as_of)s + 7) as due_soon,
                   count(t.id) filter (where t.priority = 'high') as high_priority,
                   count(t.id) filter (where t.status = 'in_progress') as in_progress,
                   count(distinct t.project_id) as projects
              from memberships m
              join users u on u.id = m.user_id
              left join tasks t on t.assignee_id = m.user_id and t.org_id = m.org_id and t.status <> 'done'
                   and (%(project)s::text is null or t.project_id = %(project)s)
                   and exists (select 1 from projects p where p.id = t.project_id and p.org_id = t.org_id and p.archived_at is null)
             where m.org_id = %(org)s
             group by m.user_id, u.name
             order by count(t.id) desc, u.name
        """
        unassigned_sql = """
            select count(*) as n from tasks t join projects p on p.id = t.project_id and p.org_id = t.org_id
             where t.org_id = %(org)s and t.status <> 'done' and t.assignee_id is null and p.archived_at is null
               and (%(project)s::text is null or t.project_id = %(project)s)
        """
        params = {"org": org_id, "as_of": as_of, "project": project_id}
        async with self.pool.connection() as conn:
            rows = await (await conn.execute(sql, params)).fetchall()
            unassigned = await (await conn.execute(unassigned_sql, params)).fetchone()
        people = [dict(r) for r in rows]
        return {"unassigned": int(unassigned["n"]) if unassigned else 0, "people": people}

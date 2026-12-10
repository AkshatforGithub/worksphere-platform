/**
 * Public calendar feed (`/api/v1/calendar/<token>.ics`). Calendar apps can't
 * sign in, so the unguessable link is the credential: it is looked up by hash,
 * must not be revoked, and its owner must still be a member (the membership
 * foreign key removes the feed when they leave). Unknown links get a plain 404.
 */
import { sql } from "drizzle-orm";
import { Router } from "express";
import type { Db } from "../../db/client.js";
import { buildCalendar, type CalendarEvent } from "../../integrations/ics.js";
import { AppError } from "../../lib/errors.js";
import { enforce } from "../../lib/rate-limit.js";
import type { Deps } from "../../types.js";
import { hashToken } from "../integrations/tokens.js";

type Feed = { id: string; org_id: string; user_id: string; org_name: string };

export async function findFeed(db: Db, token: string): Promise<Feed | null> {
  const { rows } = await db.execute<Feed>(sql`
    select f.id, f.org_id, f.user_id, o.name as org_name
      from calendar_feeds f
      join memberships m on m.org_id = f.org_id and m.user_id = f.user_id
      join organizations o on o.id = f.org_id
     where f.token_hash = ${hashToken(token)} and f.revoked_at is null`);
  return rows[0] ?? null;
}

/** Open tasks assigned to the person, and open milestones of active projects in their organization. */
export async function feedEvents(db: Db, feed: Pick<Feed, "org_id" | "user_id">, webUrl: string): Promise<CalendarEvent[]> {
  const { rows: tasks } = await db.execute<{ id: string; project_id: string; key: string; title: string; due: string; project: string; priority: string }>(sql`
    select t.id, t.project_id, p.key || '-' || t.number as key, t.title, t.due_date::text as due, p.name as project, t.priority
      from tasks t join projects p on p.id = t.project_id and p.org_id = t.org_id
     where t.org_id = ${feed.org_id} and t.assignee_id = ${feed.user_id} and t.status <> 'done'
       and t.due_date is not null and p.archived_at is null
     order by t.due_date, t.id limit 500`);
  const { rows: milestones } = await db.execute<{ id: string; project_id: string; name: string; due: string; project: string }>(sql`
    select m.id, m.project_id, m.name, m.due_date::text as due, p.name as project
      from milestones m join projects p on p.id = m.project_id and p.org_id = m.org_id
     where m.org_id = ${feed.org_id} and m.status = 'open' and m.due_date is not null and p.archived_at is null
     order by m.due_date, m.id limit 200`);
  return [
    ...tasks.map((t) => ({
      uid: `task-${t.id}@worksphere`,
      date: t.due,
      summary: `${t.key} · ${t.title}`,
      description: `${t.project} · ${t.priority} priority`,
      url: `${webUrl}/projects/${t.project_id}/tasks/${t.id}`,
      categories: "Task",
    })),
    ...milestones.map((m) => ({ uid: `milestone-${m.id}@worksphere`, date: m.due, summary: `Milestone · ${m.name}`, description: m.project, url: `${webUrl}/projects/${m.project_id}`, categories: "Milestone" })),
  ];
}

export function calendarRoutes(deps: Deps): Router {
  return Router().get("/calendar/:file", async (req, res) => {
    const match = /^(wscal_[A-Za-z0-9_-]{43})\.ics$/.exec(req.params.file);
    if (!match) throw new AppError("NOT_FOUND", "Calendar not found.");
    // Per link: a calendar app polls every few minutes at most.
    enforce(deps.rateLimiter!, `calendar:${hashToken(match[1])}`, { limit: 30, windowMs: 60_000 }, "Too many requests for this calendar.");
    const feed = await findFeed(deps.db, match[1]);
    if (!feed) throw new AppError("NOT_FOUND", "Calendar not found.");
    const events = await feedEvents(deps.db, feed, deps.config.WEB_URL.replace(/\/+$/, ""));
    await deps.db.execute(sql`update calendar_feeds set last_used_at = now() where id = ${feed.id}`);
    res.set({ "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300", "content-disposition": 'inline; filename="worksphere.ics"' });
    res.send(buildCalendar({ name: `WorkSphere · ${feed.org_name}`, events }));
  });
}

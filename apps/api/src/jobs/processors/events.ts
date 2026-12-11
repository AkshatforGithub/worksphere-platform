/**
 * What happens after a change is committed: notify the people it concerns and
 * keep the assistant's search index fresh. Safe to run any number of times for
 * the same event: each notification has a dedupe key `<event>:<user>`, which is
 * unique in the database, and re-indexing is incremental.
 */
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../db/client.js";
import { newId } from "../../lib/ids.js";
import { publish, userChannel } from "../../realtime/hub.js";
import { jobId, type Queues } from "../queues.js";
import { queueInvitationEmail, queueNotificationEmails, type MailLinks } from "./email.js";
import { runWorkflowRules } from "../../modules/workflows/engine.js";

type EventRow = {
  id: string;
  org_id: string;
  project_id: string | null;
  task_id: string | null;
  actor_id: string;
  actor_name: string;
  type: string;
  data: Record<string, unknown>;
  task_key: string | null;
  task_title: string | null;
  assignee_id: string | null;
  created_by: string | null;
};

export type NotificationDraft = { userId: string; type: string; title: string; body: string };

const REINDEX_TYPES = new Set(["task.created", "task.updated", "task.deleted", "comment.added", "comment.deleted", "project.updated"]);
const REINDEX_DELAY_MS = 15_000;

/** Who hears about an event. The person who made the change is never notified about it. */
export function recipients(e: EventRow): NotificationDraft[] {
  const key = e.task_key ?? "a task";
  const title = e.task_title ? `${key}: ${e.task_title}` : key;
  const to = (e.data.to ?? {}) as Record<string, unknown>;
  const out: NotificationDraft[] = [];
  const add = (userId: string | null | undefined, type: string, text: string) => {
    if (userId && userId !== e.actor_id && !out.some((n) => n.userId === userId)) out.push({ userId, type, title: text, body: title });
  };
  switch (e.type) {
    case "task.created":
      add(e.data.assigneeId as string | null, "task.assigned", `${e.actor_name} assigned you ${key}`);
      break;
    case "task.updated":
      if (typeof to.assigneeId === "string") add(to.assigneeId, "task.assigned", `${e.actor_name} assigned you ${key}`);
      if (typeof to.status === "string") {
        const status = String(to.status).replace("_", " ");
        add(e.assignee_id, "task.status", `${e.actor_name} moved ${key} to ${status}`);
        add(e.created_by, "task.status", `${e.actor_name} moved ${key} to ${status}`);
      }
      break;
    case "comment.added":
      add(e.assignee_id, "comment.added", `${e.actor_name} commented on ${key}`);
      add(e.created_by, "comment.added", `${e.actor_name} commented on ${key}`);
      break;
  }
  return out;
}

export async function loadEvent(db: Db, eventId: string): Promise<EventRow | null> {
  const { rows } = await db.execute<EventRow>(sql`
    select e.id, e.org_id, e.project_id, e.task_id, e.actor_id, u.name as actor_name, e.type, e.data,
           case when t.id is not null then p.key || '-' || t.number end as task_key, t.title as task_title,
           t.assignee_id, t.created_by
      from activity_events e
      join users u on u.id = e.actor_id
      left join tasks t on t.id = e.task_id and t.org_id = e.org_id
      left join projects p on p.id = t.project_id and p.org_id = t.org_id
     where e.id = ${eventId}`);
  return rows[0] ?? null;
}

/**
 * Inserts the notifications that don't exist yet and returns how many were new.
 * Only current members of the organization are notified (the foreign key to
 * memberships enforces it; this filter just avoids the error).
 */
export async function createNotifications(db: Db, e: { id: string; org_id: string; project_id: string | null; task_id: string | null }, drafts: NotificationDraft[]) {
  const created: string[] = [];
  for (const n of drafts) {
    const { rows } = await db.execute<{ user_id: string }>(sql`
      insert into notifications (id, org_id, user_id, type, title, body, project_id, task_id, event_id, dedupe_key)
      select ${newId("ntf")}, ${e.org_id}, ${n.userId}, ${n.type}, ${n.title}, ${n.body}, ${e.project_id}, ${e.task_id}, ${e.id}, ${`${e.id}:${n.userId}`}
       where exists (select 1 from memberships m where m.org_id = ${e.org_id} and m.user_id = ${n.userId})
      on conflict (dedupe_key) do nothing
      returning user_id`);
    if (rows[0]) created.push(rows[0].user_id);
  }
  return created;
}

export async function unreadCount(db: Db, userId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from notifications where user_id = ${userId} and read_at is null`);
  return rows[0]?.n ?? 0;
}

export async function processEvent(deps: { db: Db; publisher: Redis; queues: Pick<Queues, "events"> & Partial<Pick<Queues, "emails">>; mail?: MailLinks }, eventId: string) {
  const event = await loadEvent(deps.db, eventId);
  // The row can be gone if its project was deleted meanwhile: nothing left to do.
  if (!event) return { skipped: "event not found" };
  const drafts = recipients(event);
  const created = await createNotifications(deps.db, event, drafts);
  // Email follows every draft, not just the new rows: on a retry the dedupe keys make it a no-op,
  // and an email that failed to queue the first time is queued now.
  const emailDeps = { db: deps.db, queues: deps.queues.emails ? { emails: deps.queues.emails } : undefined, mail: deps.mail };
  const emailed =
    event.type === "invitation.created"
      ? await queueInvitationEmail(emailDeps, event)
      : await queueNotificationEmails(
          emailDeps,
          event.org_id,
          drafts.map((n) => ({ ...n, projectId: event.project_id, taskId: event.task_id, dedupeKey: `${event.id}:${n.userId}` })),
        );
  // Workflow rules run after the built-in notifications; each rule records that it ran, so a retry skips it.
  const workflow = await runWorkflowRules(deps.db, event);
  for (const userId of new Set([...created, ...workflow.notified])) {
    await publish(deps.publisher, userChannel(userId), { type: "notification", eventId, unread: await unreadCount(deps.db, userId) }).catch(() => undefined);
  }
  if (event.project_id && REINDEX_TYPES.has(event.type)) {
    // One pending re-index per project: a burst of edits becomes a single job.
    await deps.queues.events.add(
      "knowledge.reindex",
      { orgId: event.org_id, projectId: event.project_id },
      { jobId: jobId("reindex", event.project_id), delay: REINDEX_DELAY_MS, removeOnComplete: true, removeOnFail: true },
    );
  }
  return { notified: created.length, rulesApplied: workflow.applied, ...(deps.mail ? { emailed } : {}) };
}

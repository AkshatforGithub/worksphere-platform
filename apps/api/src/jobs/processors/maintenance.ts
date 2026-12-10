/**
 * Scheduled work. Each run may repeat (two workers, a restart mid-run) without
 * effect: reminders use a dedupe key per task, due date and person, and health
 * snapshots upsert one row per project per day.
 */
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../db/client.js";
import type { AnalyticsClient } from "../../lib/analytics-client.js";
import type { Logger } from "../../lib/logger.js";
import { newId } from "../../lib/ids.js";
import { publish, userChannel } from "../../realtime/hub.js";
import { unreadCount } from "./events.js";
import { queueNotificationEmails, type MailLinks } from "./email.js";
import type { Queues } from "../queues.js";
import type { ObjectStore } from "../../integrations/storage.js";

type DueRow = { id: string; org_id: string; project_id: string; assignee_id: string; due_date: string; task_key: string; title: string; kind: "due_soon" | "overdue" };

/** Tasks due tomorrow, and tasks that became overdue yesterday: one reminder each, ever. */
export async function scanReminders(deps: { db: Db; publisher?: Redis; queues?: Pick<Queues, "emails">; mail?: MailLinks }, today: string) {
  const { rows } = await deps.db.execute<DueRow>(sql`
    select t.id, t.org_id, t.project_id, t.assignee_id, t.due_date::text, p.key || '-' || t.number as task_key, t.title,
           case when t.due_date = ${today}::date + 1 then 'due_soon' else 'overdue' end as kind
      from tasks t join projects p on p.id = t.project_id and p.org_id = t.org_id
     where t.status <> 'done' and t.assignee_id is not null and p.archived_at is null
       and t.due_date in (${today}::date + 1, ${today}::date - 1)`);
  let created = 0;
  const touched = new Set<string>();
  for (const r of rows) {
    const title = r.kind === "due_soon" ? `${r.task_key} is due tomorrow` : `${r.task_key} is now overdue`;
    const { rows: inserted } = await deps.db.execute(sql`
      insert into notifications (id, org_id, user_id, type, title, body, project_id, task_id, dedupe_key)
      select ${newId("ntf")}, ${r.org_id}, ${r.assignee_id}, ${`task.${r.kind}`}, ${title}, ${`${r.task_key}: ${r.title}`}, ${r.project_id}, ${r.id},
             ${`${r.kind}:${r.id}:${r.due_date}:${r.assignee_id}`}
       where exists (select 1 from memberships m where m.org_id = ${r.org_id} and m.user_id = ${r.assignee_id})
      on conflict (dedupe_key) do nothing returning id`);
    if (inserted.length) {
      created++;
      touched.add(r.assignee_id);
    }
  }
  // Every candidate, not only new reminders: the dedupe key makes repeats a no-op.
  const byOrg = new Map<string, DueRow[]>();
  for (const r of rows) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  for (const [orgId, list] of byOrg) {
    await queueNotificationEmails(
      deps,
      orgId,
      list.map((r) => ({
        userId: r.assignee_id,
        type: `task.${r.kind}`,
        title: r.kind === "due_soon" ? `${r.task_key} is due tomorrow` : `${r.task_key} is now overdue`,
        body: `${r.task_key}: ${r.title}`,
        projectId: r.project_id,
        taskId: r.id,
        dedupeKey: `${r.kind}:${r.id}:${r.due_date}:${r.assignee_id}`,
      })),
    );
  }
  if (deps.publisher) {
    for (const userId of touched) await publish(deps.publisher, userChannel(userId), { type: "notification", unread: await unreadCount(deps.db, userId) }).catch(() => undefined);
  }
  return { candidates: rows.length, created };
}

/** Today's health score for every active project, from the analytics service. Skipped when analytics is off. */
export async function snapshotHealth(deps: { db: Db; analytics: AnalyticsClient; logger: Logger }, today: string) {
  if (!deps.analytics.enabled) return { skipped: "analytics is switched off" };
  const { rows } = await deps.db.execute<{ id: string; org_id: string }>(sql`select id, org_id from projects where archived_at is null order by org_id, id`);
  let saved = 0;
  const failed: string[] = [];
  for (const p of rows) {
    try {
      const h = await deps.analytics.call<{ score: number; status: string; counts: { open: number; overdue: number } }>({
        method: "GET",
        path: `/v1/projects/${encodeURIComponent(p.id)}/health`,
        // The scheduler acts for no one in particular; it reads as an owner of that organization only.
        user: { id: "system:scheduler", orgId: p.org_id, role: "org_owner" },
        requestId: `snapshot-${today}-${p.id}`,
        query: { asOf: today },
      });
      await deps.db.execute(sql`
        insert into project_health_snapshots (org_id, project_id, day, score, status, open_tasks, overdue_tasks)
        values (${p.org_id}, ${p.id}, ${today}, ${h.score}, ${h.status}, ${h.counts.open}, ${h.counts.overdue})
        on conflict (project_id, day) do update set score = excluded.score, status = excluded.status,
          open_tasks = excluded.open_tasks, overdue_tasks = excluded.overdue_tasks`);
      saved++;
    } catch (err) {
      failed.push(p.id);
      deps.logger.warn({ projectId: p.id, err: (err as Error).message }, "health snapshot failed");
    }
  }
  // Some projects failing makes the job fail, so it is retried (saved ones just upsert again).
  if (failed.length) throw new Error(`health snapshot failed for ${failed.length} of ${rows.length} projects`);
  return { saved };
}

/**
 * Removes stored files nobody can reach any more: attachments deleted over a
 * day ago, uploads that were never finished, and rejected uploads. Marks each
 * as purged, so a repeat run skips it; removing a missing object is fine.
 */
export async function cleanupAttachments(deps: { db: Db; store: ObjectStore | null; logger: Logger }) {
  if (!deps.store) return { skipped: "storage is switched off" };
  const { rows } = await deps.db.execute<{ id: string; storage_key: string }>(sql`
    select id, storage_key from attachments
     where purged_at is null
       and ((deleted_at is not null and deleted_at < now() - interval '1 day')
            or (status = 'pending' and created_at < now() - interval '1 day')
            or status = 'rejected')
     order by created_at limit 500`);
  let purged = 0;
  const failed: string[] = [];
  for (const r of rows) {
    try {
      await deps.store.remove(r.storage_key);
      await deps.db.execute(sql`update attachments set purged_at = now() where id = ${r.id}`);
      purged++;
    } catch (err) {
      failed.push(r.id);
      deps.logger.warn({ attachmentId: r.id, err: (err as Error).message }, "attachment purge failed");
    }
  }
  if (failed.length) throw new Error(`could not purge ${failed.length} of ${rows.length} attachments`);
  return { purged };
}

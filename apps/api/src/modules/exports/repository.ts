import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";

export type ExportRow = {
  id: string;
  occurred_at: string;
  org_id: string;
  project_id: string | null;
  project_key: string | null;
  task_id: string | null;
  task_key: string | null;
  actor_id: string;
  type: string;
  data: Record<string, unknown>;
};

/**
 * One page of the organization's activity, oldest first, after a (time, id)
 * cursor. Keyset paging keeps every page equally fast however deep the export.
 */
export async function activityPage(db: Db, orgId: string, opts: { after: { at: string; id: string } | null; since: string | null; until: string | null; projectId: string | null; limit: number }) {
  const { rows } = await db.execute<ExportRow>(sql`
    select a.id, to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at,
           a.org_id, a.project_id, p.key as project_key, a.task_id,
           case when t.id is not null then p.key || '-' || t.number
                when a.type = 'task.deleted' then p.key || '-' || (a.data->>'number') end as task_key,
           a.actor_id, a.type, a.data
      from activity_events a
      left join projects p on p.id = a.project_id and p.org_id = a.org_id
      left join tasks t on t.id = a.task_id and t.org_id = a.org_id
     where a.org_id = ${orgId}
       ${opts.projectId ? sql`and a.project_id = ${opts.projectId}` : sql``}
       ${opts.since ? sql`and a.created_at >= ${opts.since}::timestamptz` : sql``}
       ${opts.until ? sql`and a.created_at < ${opts.until}::timestamptz` : sql``}
       ${opts.after ? sql`and (a.created_at, a.id) > (${opts.after.at}::timestamptz, ${opts.after.id})` : sql``}
     order by a.created_at, a.id
     limit ${opts.limit}
  `);
  return rows;
}

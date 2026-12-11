import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db, resetDb } from "../test/helpers.js";
import { seed } from "./seed.js";

afterAll(resetDb);

describe("demo seed with history", () => {
  it("backdates eight weeks of task history without leaving work for the worker", async () => {
    const now = new Date("2026-12-11T12:00:00Z");
    await seed(db, { history: true, now });

    const { rows } = await db.execute<{ events: number; undispatched: number; oldest: string; future: number }>(sql`
      select count(*)::int as events, count(*) filter (where dispatched_at is null)::int as undispatched,
             min(created_at)::date::text as oldest, count(*) filter (where created_at > ${now})::int as future
        from activity_events where org_id = 'org_acme'`);
    expect(rows[0]!.events).toBeGreaterThan(60);
    // Already dispatched: nobody gets notifications about work "done" weeks ago.
    expect(rows[0]!.undispatched).toBe(0);
    expect(rows[0]!.future).toBe(0);
    expect(rows[0]!.oldest >= "2026-10-14").toBe(true);

    // What analytics needs for a pace: completions in each of the last four weeks.
    const { rows: weeks } = await db.execute<{ week: string; done: number }>(sql`
      select date_trunc('week', created_at)::date::text as week, count(*)::int as done from activity_events
       where org_id = 'org_acme' and project_id = 'p_platform' and type = 'task.updated' and data -> 'to' ->> 'status' = 'done'
         and created_at > ${now}::timestamptz - interval '28 days'
       group by 1 order by 1`);
    expect(weeks.length).toBeGreaterThanOrEqual(4);
    expect(weeks.every((w) => w.done > 0)).toBe(true);

    // The same `now` gives the same data.
    const first = await db.execute(sql`select id, created_at from activity_events order by id`);
    await seed(db, { history: true, now });
    expect((await db.execute(sql`select id, created_at from activity_events order by id`)).rows).toEqual(first.rows);
  });
});

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeApp, pool, resetDb } from "../../test/helpers.js";

beforeEach(resetDb);
afterAll(() => pool.end());

const lines = (text: string) => text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("GET /exports/activity", () => {
  it("streams the organization's events oldest first, with task keys and starting state (success path)", async () => {
    const app = makeApp();
    const created = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Export me", priority: "high", dueDate: "2027-01-02" });
    await as(app, "u_pm").patch(`/api/v1/tasks/${created.body.data.id}`).send({ version: 1, status: "done" });
    const res = await as(app, "u_owner").get("/api/v1/exports/activity");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/x-ndjson");
    const events = lines(res.text);
    expect(events.map((e) => e.type)).toEqual(["task.created", "task.updated"]);
    expect(events[0]).toMatchObject({ orgId: "org_acme", projectKey: "WS", taskKey: created.body.data.key, actorId: "u_pm", data: { status: "todo", priority: "high", dueDate: "2027-01-02" } });
    expect(events[1].data).toMatchObject({ from: { status: "todo" }, to: { status: "done" } });
    expect(Date.parse(events[0].occurredAt)).toBeLessThanOrEqual(Date.parse(events[1].occurredAt));
  });

  it("pages through large histories without gaps or repeats", async () => {
    await pool.query(`
      insert into activity_events (id, org_id, project_id, actor_id, type, data, created_at)
      select 'ev_' || lpad(i::text, 5, '0'), 'org_acme', 'p_platform', 'u_pm', 'comment.added', '{}'::jsonb,
             timestamptz '2026-11-01' + (i / 3) * interval '1 second'
        from generate_series(1, 2500) as i`);
    const events = lines((await as(makeApp(), "u_pm").get("/api/v1/exports/activity")).text);
    expect(events).toHaveLength(2500);
    expect(new Set(events.map((e) => e.id)).size).toBe(2500);
  });

  it("filters by project and time, and never includes another organization", async () => {
    await pool.query(`
      insert into activity_events (id, org_id, project_id, actor_id, type, data, created_at) values
        ('ev_a', 'org_acme', 'p_platform', 'u_pm', 'comment.added', '{}', '2026-11-01T10:00:00Z'),
        ('ev_b', 'org_acme', 'p_portal', 'u_pm', 'comment.added', '{}', '2026-11-02T10:00:00Z'),
        ('ev_c', 'org_globex', 'p_fleet', 'u_gowner', 'comment.added', '{}', '2026-11-03T10:00:00Z')`);
    const app = makeApp();
    expect(lines((await as(app, "u_owner").get("/api/v1/exports/activity")).text).map((e) => e.id)).toEqual(["ev_a", "ev_b"]);
    expect(lines((await as(app, "u_owner").get("/api/v1/exports/activity?projectId=p_portal")).text).map((e) => e.id)).toEqual(["ev_b"]);
    expect(lines((await as(app, "u_owner").get("/api/v1/exports/activity?since=2026-11-02T00:00:00Z")).text).map((e) => e.id)).toEqual(["ev_b"]);
    expect(lines((await as(app, "u_gowner").get("/api/v1/exports/activity")).text).map((e) => e.id)).toEqual(["ev_c"]);
  });

  it("is for owners and project managers only, and validates its query", async () => {
    const app = makeApp();
    expect((await as(app, "u_member").get("/api/v1/exports/activity")).status).toBe(403);
    expect((await as(app, "u_admin").get("/api/v1/exports/activity")).status).toBe(403);
    expect((await as(app, "u_pm").get("/api/v1/exports/activity?since=yesterday")).status).toBe(400);
    expect((await as(app, "u_pm").get("/api/v1/exports/activity?format=xml")).status).toBe(400);
  });
});

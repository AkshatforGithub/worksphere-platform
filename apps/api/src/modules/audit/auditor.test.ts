import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { as, db, makeApp, resetDb } from "../../test/helpers.js";

const app = makeApp();

beforeEach(resetDb);

describe("auditor role: read-only access", () => {
  it("reads projects, tasks, activity, members and the activity export", async () => {
    const auditor = as(app, "u_auditor");
    expect((await auditor.get("/api/v1/projects")).status).toBe(200);
    expect((await auditor.get("/api/v1/projects/p_platform/tasks")).status).toBe(200);
    expect((await auditor.get("/api/v1/tasks/t3")).status).toBe(200);
    expect((await auditor.get("/api/v1/activity?projectId=p_platform")).status).toBe(200);
    expect((await auditor.get("/api/v1/members")).status).toBe(200);
    expect((await auditor.get("/api/v1/projects/p_platform/workflow-rules")).status).toBe(200);
    expect((await auditor.get("/api/v1/exports/activity")).status).toBe(200);
  });

  it("is refused every change, even on routes that let members write", async () => {
    const auditor = as(app, "u_auditor");
    const attempts = [
      auditor.post("/api/v1/projects/p_platform/tasks").send({ title: "Sneaky task" }),
      auditor.patch("/api/v1/tasks/t1").send({ version: 1, title: "Renamed by an auditor" }),
      auditor.post("/api/v1/tasks/t1/comments").send({ body: "Auditors can't comment" }),
      auditor.post("/api/v1/projects/p_platform/assistant/answers").send({ messages: [{ role: "user", content: "hi" }] }),
      auditor.post("/api/v1/me/api-tokens").send({ name: "audit", scopes: ["tasks:read"] }),
      auditor.post("/api/v1/projects/p_platform/workflow-rules").send({ name: "x", trigger: "task.created", action: { type: "notify", target: "owners" } }),
      auditor.delete("/api/v1/tasks/t1"),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: "FORBIDDEN", message: "Auditors have read-only access." });
    }
    const { rows } = await db.execute(sql`select 1 from tasks where title = 'Sneaky task' or title = 'Renamed by an auditor'`);
    expect(rows).toHaveLength(0);
  });

  it("can still manage its own session and notifications", async () => {
    const auditor = as(app, "u_auditor");
    expect((await auditor.post("/api/v1/notifications/read").send({ all: true })).status).toBe(200);
    expect((await auditor.patch("/api/v1/me/preferences").send({ emailNotifications: false })).status).toBe(200);
    expect((await auditor.post("/api/v1/auth/logout")).status).toBe(204);
  });

  it("can't be given tasks", async () => {
    const res = await as(app, "u_pm").patch("/api/v1/tasks/t1").send({ version: 1, assigneeId: "u_auditor" });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ assigneeId: "Not a member who can be assigned tasks" });
  });

  it("can be invited by the owner", async () => {
    const res = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "reviewer@acme.test", role: "auditor" });
    expect(res.status).toBe(201);
    expect(res.body.data.role).toBe("auditor");
  });
});

describe("audit log", () => {
  it("shows owners and auditors the organization's changes, newest first, with filters", async () => {
    await as(app, "u_pm").delete("/api/v1/tasks/t2");
    await as(app, "u_owner").post("/api/v1/invitations").send({ email: "new@acme.test", role: "member" });

    const all = await as(app, "u_auditor").get("/api/v1/audit-events");
    expect(all.status).toBe(200);
    expect(all.body.data.map((e: { action: string }) => e.action)).toEqual(["invitation.created", "task.deleted"]);
    expect(all.body.data[1]).toMatchObject({ entityType: "task", entityId: "t2", actorId: "u_pm", actorName: "Maya Manager", before: { title: "Invite design contractors to Acme org" } });
    expect(all.body.meta).toMatchObject({ page: 1, total: 2 });

    const filtered = await as(app, "u_owner").get("/api/v1/audit-events?entityType=task&actorId=u_pm");
    expect(filtered.body.data).toHaveLength(1);
    const today = new Date().toISOString().slice(0, 10);
    expect((await as(app, "u_owner").get(`/api/v1/audit-events?from=${today}&to=${today}`)).body.meta.total).toBe(2);
    expect((await as(app, "u_owner").get("/api/v1/audit-events?to=2020-01-01")).body.meta.total).toBe(0);
  });

  it("is closed to project managers and members", async () => {
    for (const user of ["u_pm", "u_member"] as const) {
      const res = await as(app, user).get("/api/v1/audit-events");
      expect(res.status).toBe(403);
    }
  });

  it("never shows another organization's entries", async () => {
    await as(app, "u_pm").delete("/api/v1/tasks/t2");
    const res = await as(app, "u_gowner").get("/api/v1/audit-events");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it("rejects malformed filters", async () => {
    const res = await as(app, "u_owner").get("/api/v1/audit-events?from=yesterday&action=DROP%20TABLE&pageSize=500");
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details).sort()).toEqual(["action", "from", "pageSize"]);
  });
});

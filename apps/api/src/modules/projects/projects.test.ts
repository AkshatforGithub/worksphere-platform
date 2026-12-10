import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, db, makeApp, pool, resetDb } from "../../test/helpers.js";

const app = makeApp();
beforeEach(resetDb);
afterAll(() => pool.end());

describe("projects", () => {
  it("lists only the caller's organization, paginated and filtered", async () => {
    const page1 = await as(app, "u_member").get("/api/v1/projects?pageSize=2");
    expect(page1.body.meta).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(page1.body.data.map((p: { key: string }) => p.key)).toEqual(["DM", "CP"]);
    const active = await as(app, "u_member").get("/api/v1/projects?status=active&q=plat");
    expect(active.body.data.map((p: { key: string }) => p.key)).toEqual(["WS"]);
    expect(active.body.data[0]).toMatchObject({ totalTasks: 7, openTasks: 5, milestone: { name: "Beta launch", progress: 29 } });
    const globex = await as(app, "u_gowner").get("/api/v1/projects");
    expect(globex.body.data.map((p: { key: string }) => p.key)).toEqual(["FL"]);
  });

  it("creates a project and records activity (success path)", async () => {
    const res = await as(app, "u_pm").post("/api/v1/projects").send({ name: "Mobile app", key: "mob", dueDate: "2027-04-01" });
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/projects/${res.body.data.id}`);
    expect(res.body.data).toMatchObject({ key: "MOB", name: "Mobile app", status: "active", totalTasks: 0 });
    const activity = await as(app, "u_pm").get(`/api/v1/activity?projectId=${res.body.data.id}`);
    expect(activity.body.data[0]).toMatchObject({ type: "project.created", actorName: "Maya Manager" });
  });

  it("validates input with one message per field (invalid input)", async () => {
    const res = await as(app, "u_pm").post("/api/v1/projects").send({ name: "x", key: "1", dueDate: "2027-13-45", extra: true });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details).sort()).toEqual(["body", "dueDate", "key", "name"]);
  });

  it("rejects a duplicate key with a conflict", async () => {
    const res = await as(app, "u_pm").post("/api/v1/projects").send({ name: "Another", key: "WS" });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ key: "This key is already in use" });
  });

  it("enforces roles: members can't create, only owners archive (authorization)", async () => {
    expect((await as(app, "u_member").post("/api/v1/projects").send({ name: "Mine", key: "MINE" })).status).toBe(403);
    expect((await as(app, "u_pm").delete("/api/v1/projects/p_portal")).status).toBe(403);
    expect((await as(app, "u_owner").delete("/api/v1/projects/p_portal")).status).toBe(204);
    expect((await as(app, "u_member").get("/api/v1/projects/p_portal")).status).toBe(404);
    expect((await as(app, "u_admin").get("/api/v1/projects")).status).toBe(403);
  });

  it("returns 404, never 403, for another organization's project", async () => {
    for (const req of [
      as(app, "u_owner").get("/api/v1/projects/p_fleet"),
      as(app, "u_owner").patch("/api/v1/projects/p_fleet").send({ name: "Hacked" }),
      as(app, "u_owner").get("/api/v1/projects/p_fleet/tasks"),
      as(app, "u_owner").post("/api/v1/projects/p_fleet/tasks").send({ title: "Sneaky" }),
    ]) {
      expect((await req).status).toBe(404);
    }
    const [row] = (await db.execute(`select name from projects where id = 'p_fleet'`)).rows;
    expect(row.name).toBe("Fleet tracking");
  });

  it("updates fields and rejects an empty change", async () => {
    const res = await as(app, "u_pm").patch("/api/v1/projects/p_portal").send({ status: "on_hold" });
    expect(res.body.data.status).toBe("on_hold");
    expect((await as(app, "u_pm").patch("/api/v1/projects/p_portal").send({})).status).toBe(400);
  });
});

describe("milestones", () => {
  it("lists progress and lets managers create and close milestones", async () => {
    const list = await as(app, "u_member").get("/api/v1/projects/p_platform/milestones");
    expect(list.body.data[0]).toMatchObject({ name: "Beta launch", totalTasks: 7, doneTasks: 2, progress: 29 });
    const created = await as(app, "u_pm").post("/api/v1/projects/p_platform/milestones").send({ name: "GA", dueDate: "2027-03-01" });
    expect(created.status).toBe(201);
    const closed = await as(app, "u_pm").patch(`/api/v1/milestones/${created.body.data.id}`).send({ status: "done" });
    expect(closed.body.data.status).toBe("done");
    expect((await as(app, "u_member").post("/api/v1/projects/p_platform/milestones").send({ name: "Nope" })).status).toBe(403);
    expect((await as(app, "u_gowner").delete("/api/v1/milestones/ms_beta")).status).toBe(404);
  });
});

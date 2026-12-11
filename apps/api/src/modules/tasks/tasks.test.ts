import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeApp, pool, resetDb } from "../../test/helpers.js";

const app = makeApp();
beforeEach(resetDb);
afterAll(() => pool.end());
const keys = (body: { data: { key: string }[] }) => body.data.map((t) => t.key);

describe("tasks", () => {
  it("creates tasks with the project's next number (success path)", async () => {
    const a = await as(app, "u_member").post("/api/v1/projects/p_platform/tasks").send({ title: "Write release notes", assigneeId: "u_member", dueDate: "2027-01-10" });
    const b = await as(app, "u_member").post("/api/v1/projects/p_platform/tasks").send({ title: "Second one" });
    expect(a.status).toBe(201);
    expect([a.body.data.key, b.body.data.key]).toEqual(["WS-146", "WS-147"]);
    expect(a.body.data).toMatchObject({ assigneeName: "Jay Member", version: 1, status: "todo", subtasks: [] });
  });

  it("numbers tasks correctly when many are created at once", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => as(app, "u_pm").post("/api/v1/projects/p_portal/tasks").send({ title: `Parallel ${i}` })));
    const numbers = results.map((r) => r.body.data.number).sort((x, y) => x - y);
    expect(numbers).toEqual([14, 15, 16, 17, 18, 19, 20, 21]);
  });

  it("checks references stay inside the organization and project (invalid input)", async () => {
    const res = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Bad refs", assigneeId: "u_gmember", milestoneId: "ms_design", parentId: "t10" });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ assigneeId: "Not a member who can be assigned tasks", milestoneId: "Not a milestone of this project", parentId: "Not a task in this project" });
  });

  it("supports one level of subtasks", async () => {
    const sub = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Stub label service", parentId: "t3" });
    expect(sub.status).toBe(201);
    const parent = await as(app, "u_pm").get("/api/v1/tasks/t3");
    expect(parent.body.data.subtasks.map((t: { id: string }) => t.id)).toEqual([sub.body.data.id]);
    const nested = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Too deep", parentId: sub.body.data.id });
    expect(nested.body.error.details.parentId).toBe("Subtasks can't have their own subtasks");
  });

  it("filters, sorts and paginates", async () => {
    const filtered = await as(app, "u_pm").get("/api/v1/projects/p_platform/tasks?status=todo,in_progress&priority=high");
    expect(keys(filtered.body)).toEqual(["WS-131"]);
    const mine = await as(app, "u_member").get("/api/v1/tasks?assignee=me&sort=due");
    expect(keys(mine.body)).toEqual(["WS-121", "WS-131", "WS-142", "CP-12"]);
    const paged = await as(app, "u_pm").get("/api/v1/projects/p_platform/tasks?pageSize=3&page=3&sort=-number");
    expect(paged.body.meta).toEqual({ page: 3, pageSize: 3, total: 7, totalPages: 3 });
    expect(keys(paged.body)).toEqual(["WS-119"]);
    expect((await as(app, "u_pm").get("/api/v1/tasks?status=bogus")).status).toBe(400);
  });

  it("detects concurrent edits with the version number", async () => {
    const first = await as(app, "u_pm").patch("/api/v1/tasks/t4").send({ version: 1, status: "review" });
    expect(first.body.data).toMatchObject({ status: "review", version: 2 });
    const stale = await as(app, "u_owner").patch("/api/v1/tasks/t4").send({ version: 1, status: "done" });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: "CONFLICT", details: { version: "Current version is 2" } });
    expect((await as(app, "u_pm").patch("/api/v1/tasks/t4").send({ status: "done" })).status).toBe(400);
  });

  it("lets members edit only their own tasks and not reassign to others (authorization)", async () => {
    expect((await as(app, "u_member").patch("/api/v1/tasks/t3").send({ version: 1, status: "review" })).status).toBe(200);
    expect((await as(app, "u_member").patch("/api/v1/tasks/t4").send({ version: 1, status: "done" })).status).toBe(403);
    expect((await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, assigneeId: "u_ravi" })).status).toBe(403);
    expect((await as(app, "u_member").delete("/api/v1/tasks/t1")).status).toBe(403);
    expect((await as(app, "u_pm").delete("/api/v1/tasks/t1")).status).toBe(204);
    expect((await as(app, "u_gowner").get("/api/v1/tasks/t3")).status).toBe(404);
  });

  it("records what changed in the activity history", async () => {
    await as(app, "u_pm").patch("/api/v1/tasks/t5").send({ version: 1, status: "done" });
    const activity = await as(app, "u_pm").get("/api/v1/activity?taskId=t5");
    expect(activity.body.data[0]).toMatchObject({ type: "task.updated", data: { from: { status: "review" }, to: { status: "done" } } });
    expect((await as(app, "u_gowner").get("/api/v1/activity?taskId=t5")).body.data).toEqual([]);
  });

  it("serves dashboard numbers for the caller", async () => {
    const res = await as(app, "u_member").get("/api/v1/overview");
    expect(res.body.data).toMatchObject({ projects: 3, members: 5, myOpenTasks: 3 });
  });
});

describe("comments", () => {
  it("adds, edits and removes comments with the right permissions", async () => {
    expect((await as(app, "u_member").get("/api/v1/tasks/t3/comments")).body.data.map((c: { id: string }) => c.id)).toEqual(["c1", "c2"]);
    const added = await as(app, "u_ravi").post("/api/v1/tasks/t3/comments").send({ body: "  Need a hand?  " });
    expect(added.body.data).toMatchObject({ body: "Need a hand?", authorName: "Ravi Verma" });
    expect((await as(app, "u_member").patch(`/api/v1/comments/${added.body.data.id}`).send({ body: "edited" })).status).toBe(403);
    expect((await as(app, "u_ravi").patch(`/api/v1/comments/${added.body.data.id}`).send({ body: "edited" })).body.data.body).toBe("edited");
    expect((await as(app, "u_member").delete("/api/v1/comments/c1")).status).toBe(403);
    expect((await as(app, "u_pm").delete("/api/v1/comments/c2")).status).toBe(204);
    expect((await as(app, "u_ravi").post("/api/v1/tasks/t3/comments").send({ body: "   " })).status).toBe(400);
    expect((await as(app, "u_gmember").get("/api/v1/tasks/t3/comments")).status).toBe(404);
  });
});

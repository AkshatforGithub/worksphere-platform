import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { loadEvent } from "../../jobs/processors/events.js";
import { as, db, makeApp, resetDb } from "../../test/helpers.js";
import { conditionsHold, factsAt, runWorkflowRules, triggersFor } from "./engine.js";
import { MAX_RULES_PER_PROJECT } from "./service.js";

const app = makeApp();
beforeEach(resetDb);

const rule = (overrides: Record<string, unknown> = {}) => ({
  name: "Escalate blocked reviews",
  trigger: "task.status_changed",
  conditions: { status: "review" },
  action: { type: "notify", target: "owners", message: "A task is waiting for review" },
  ...overrides,
});

/** The id of the newest activity event for a task (what the worker would process next). */
async function latestEvent(taskId: string) {
  const { rows } = await db.execute<{ id: string }>(sql`select id from activity_events where task_id = ${taskId} order by created_at desc, id desc limit 1`);
  return rows[0]!.id;
}

async function runFor(eventId: string) {
  const event = await loadEvent(db, eventId);
  return runWorkflowRules(db, event!);
}

const runsOf = async (ruleId: string) =>
  (await db.execute<{ outcome: string; detail: string; event_id: string }>(sql`select outcome, detail, event_id from workflow_rule_runs where rule_id = ${ruleId}`)).rows;

describe("workflow rules API", () => {
  it("lets a project manager create, list, edit and delete a rule, and audits each change", async () => {
    const pm = as(app, "u_pm");
    const created = await pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule());
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: "Escalate blocked reviews", enabled: true, version: 1, createdByName: "Maya Manager", runsApplied: 0 });
    const id = created.body.data.id as string;

    const list = await as(app, "u_member").get("/api/v1/projects/p_platform/workflow-rules");
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(id);

    const edited = await pm.patch(`/api/v1/workflow-rules/${id}`).send({ version: 1, enabled: false });
    expect(edited.body.data).toMatchObject({ enabled: false, version: 2 });
    expect((await pm.delete(`/api/v1/workflow-rules/${id}`)).status).toBe(204);

    const { rows } = await db.execute<{ action: string }>(sql`select action from audit_events where entity_id = ${id} order by created_at`);
    expect(rows.map((r) => r.action)).toEqual(["workflow_rule.created", "workflow_rule.updated", "workflow_rule.deleted"]);
  });

  it("rejects invalid rules with a message per field", async () => {
    const pm = as(app, "u_pm");
    const bad = await pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule({ name: "x", trigger: "task.exploded", conditions: { status: "lost" } }));
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details).sort()).toEqual(["conditions.status", "name", "trigger"]);

    const unknownAction = await pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule({ action: { type: "delete_everything" } }));
    expect(unknownAction.status).toBe(400);
    const extraKey = await pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule({ action: { type: "notify", target: "owners", script: "rm -rf /" } }));
    expect(extraKey.status).toBe(400);

    for (const userId of ["u_auditor", "u_gmember", "u_nobody"]) {
      const res = await pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule({ action: { type: "assign", userId } }));
      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual({ "action.userId": "Not a member who can be assigned tasks" });
    }
  });

  it("lets only owners and project managers change rules", async () => {
    const res = await as(app, "u_member").post("/api/v1/projects/p_platform/workflow-rules").send(rule());
    expect(res.status).toBe(403);
    expect((await as(app, "u_member").patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, enabled: false })).status).toBe(403);
    expect((await as(app, "u_owner").patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, enabled: false })).status).toBe(200);
  });

  it("hides another organization's rules and projects (404, not 403)", async () => {
    const globex = as(app, "u_gowner");
    expect((await globex.get("/api/v1/projects/p_platform/workflow-rules")).status).toBe(404);
    expect((await globex.get("/api/v1/workflow-rules/wfr_review")).status).toBe(404);
    expect((await globex.patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, enabled: false })).status).toBe(404);
    expect((await globex.delete("/api/v1/workflow-rules/wfr_review")).status).toBe(404);
    expect((await globex.post("/api/v1/projects/p_platform/workflow-rules").send(rule())).status).toBe(404);
  });

  it("refuses a stale edit instead of overwriting someone else's change", async () => {
    await as(app, "u_owner").patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, name: "Owner's wording" });
    const stale = await as(app, "u_pm").patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, name: "Manager's wording" });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ version: "Current version is 2" });
    expect((await as(app, "u_pm").get("/api/v1/workflow-rules/wfr_review")).body.data.name).toBe("Owner's wording");
  });

  it(`caps a project at ${MAX_RULES_PER_PROJECT} rules, even under concurrent creates`, async () => {
    const pm = as(app, "u_pm");
    const results = await Promise.all(Array.from({ length: MAX_RULES_PER_PROJECT }, (_, i) => pm.post("/api/v1/projects/p_platform/workflow-rules").send(rule({ name: `Rule ${i}` }))));
    const statuses = results.map((r) => r.status);
    // Two rules come from the seed, so exactly 23 of these 25 fit.
    expect(statuses.filter((s) => s === 201)).toHaveLength(MAX_RULES_PER_PROJECT - 2);
    expect(statuses.filter((s) => s === 409)).toHaveLength(2);
  });
});

describe("workflow rule engine", () => {
  it("maps events to triggers and never reacts to its own changes", () => {
    expect(triggersFor("task.created", { assigneeId: "u_member" })).toEqual(["task.created", "task.assigned"]);
    expect(triggersFor("task.updated", { to: { status: "review", assigneeId: "u_pm" } })).toEqual(["task.status_changed", "task.assigned"]);
    expect(triggersFor("task.updated", { to: { title: "x" } })).toEqual([]);
    expect(triggersFor("task.updated", { to: { status: "todo" }, via: { workflowRuleId: "wfr_1" } })).toEqual([]);
    expect(triggersFor("project.updated", {})).toEqual([]);
  });

  it("checks conditions against the task as the event left it", () => {
    const facts = factsAt({ to: { status: "review" } }, { status: "done", priority: "high" });
    expect(facts).toEqual({ status: "review", priority: "high" });
    expect(conditionsHold({ status: "review", priority: "high" }, facts)).toBe(true);
    expect(conditionsHold({ priority: "low" }, facts)).toBe(false);
    expect(conditionsHold({}, facts)).toBe(true);
  });

  it("notifies the targets once, however many times the event is processed", async () => {
    await as(app, "u_pm").post("/api/v1/projects/p_platform/workflow-rules").send(rule());
    const moved = await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, status: "review" });
    expect(moved.status).toBe(200);
    const eventId = await latestEvent("t1");

    const first = await runFor(eventId);
    // The seeded rule tells the project manager, the new one tells the owner.
    expect(first).toEqual({ applied: 2, notified: ["u_pm", "u_owner"] });
    expect(await runFor(eventId)).toEqual({ applied: 0, notified: [] });
    await Promise.all([runFor(eventId), runFor(eventId)]);

    const { rows } = await db.execute<{ user_id: string; title: string }>(sql`select user_id, title from notifications where type = 'workflow.rule' order by user_id`);
    expect(rows).toEqual([
      { user_id: "u_owner", title: "A task is waiting for review" },
      { user_id: "u_pm", title: 'Rule "Tell managers when work is ready for review" matched' },
    ]);
  });

  it("changes the task through the task service, marks the change, and doesn't trigger itself", async () => {
    await as(app, "u_pm").patch("/api/v1/workflow-rules/wfr_unassigned_high").send({ version: 1, enabled: true });
    await as(app, "u_pm").patch("/api/v1/tasks/t4").send({ version: 1, status: "todo" });
    const eventId = await latestEvent("t4");

    expect(await runFor(eventId)).toMatchObject({ applied: 1 });
    const task = await as(app, "u_pm").get("/api/v1/tasks/t4");
    expect(task.body.data).toMatchObject({ priority: "high", version: 3 });

    const ruleEvent = await loadEvent(db, await latestEvent("t4"));
    expect(ruleEvent).toMatchObject({ actor_id: "u_pm", type: "task.updated", data: { to: { priority: "high" }, via: { workflowRuleId: "wfr_unassigned_high" } } });
    expect(await runFor(ruleEvent!.id)).toEqual({ applied: 0, notified: [] });
    expect(await runsOf("wfr_unassigned_high")).toEqual([{ outcome: "applied", detail: "Set priority to high.", event_id: eventId }]);
  });

  it("skips a rule whose author lost the right to manage rules", async () => {
    await db.execute(sql`update memberships set role = 'member' where user_id = 'u_pm'`);
    await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, status: "review" });
    const eventId = await latestEvent("t1");
    expect(await runFor(eventId)).toEqual({ applied: 0, notified: [] });
    expect(await runsOf("wfr_review")).toEqual([{ outcome: "skipped", detail: "The rule's author can no longer manage rules.", event_id: eventId }]);
  });

  it("records a failed run, without failing the job, when the action can't be applied", async () => {
    const created = await as(app, "u_pm").post("/api/v1/projects/p_platform/workflow-rules").send(rule({ action: { type: "assign", userId: "u_ravi" } }));
    // Ravi leaves the organization after the rule was written.
    await db.execute(sql`delete from team_members where user_id = 'u_ravi'`);
    await db.execute(sql`update tasks set assignee_id = null where assignee_id = 'u_ravi'`);
    await db.execute(sql`delete from memberships where user_id = 'u_ravi'`);

    await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, status: "review" });
    const eventId = await latestEvent("t1");
    await expect(runFor(eventId)).resolves.toMatchObject({ applied: 1 }); // the seeded notify rule still works
    expect(await runsOf(created.body.data.id)).toEqual([{ outcome: "failed", detail: "Some fields are invalid.", event_id: eventId }]);
    expect((await as(app, "u_pm").get("/api/v1/tasks/t1")).body.data.assigneeId).toBe("u_member");
  });

  it("ignores disabled rules and rules of other projects", async () => {
    await as(app, "u_pm").patch("/api/v1/workflow-rules/wfr_review").send({ version: 1, enabled: false });
    await as(app, "u_pm").post("/api/v1/projects/p_portal/workflow-rules").send(rule());
    await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, status: "review" });
    expect(await runFor(await latestEvent("t1"))).toEqual({ applied: 0, notified: [] });
  });

  it("shows the runs of a rule to the project's readers", async () => {
    await as(app, "u_member").patch("/api/v1/tasks/t1").send({ version: 1, status: "review" });
    await runFor(await latestEvent("t1"));
    const res = await as(app, "u_auditor").get("/api/v1/workflow-rules/wfr_review/runs");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ outcome: "applied", detail: "Notified 1 person." });
  });
});

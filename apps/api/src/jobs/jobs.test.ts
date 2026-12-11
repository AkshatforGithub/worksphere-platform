import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, db, logger, makeApp, pool, resetDb, waitFor } from "../test/helpers.js";
import { connect, dropPrefix, redisTestConfig } from "../test/redis.js";
import { createQueues, jobId } from "./queues.js";
import { processEvent, recipients } from "./processors/events.js";
import { scanReminders } from "./processors/maintenance.js";
import { startRuntime } from "./runtime.js";

const config = redisTestConfig();
const connection = connect("jobs");
const publisher = connect("jobs-pub");
const queues = createQueues(connection, config);
const app = makeApp({ queues, publisher, config });

type Runtime = Awaited<ReturnType<typeof startRuntime>>;
let runtime: Runtime | null = null;
const start = (extra: Partial<Parameters<typeof startRuntime>[0]> = {}) =>
  startRuntime({ db, pool, config, logger, connection, publisher, schedules: false, ...extra }).then((r) => (runtime = r));

const notificationsFor = async (userId: string) =>
  (await db.execute<{ id: string; type: string; title: string; dedupe_key: string }>(sql`select id, type, title, dedupe_key from notifications where user_id = ${userId} order by created_at`)).rows;

async function createTask(assigneeId: string, by: "u_pm" | "u_member" = "u_pm") {
  const res = await as(app, by).post("/api/v1/projects/p_platform/tasks").send({ title: "Write the release notes", assigneeId });
  expect(res.status).toBe(201);
  const { rows } = await db.execute<{ id: string }>(sql`select id from activity_events where task_id = ${res.body.data.id} and type = 'task.created'`);
  return { taskId: res.body.data.id as string, eventId: rows[0]!.id };
}

beforeAll(async () => {
  await connection.ping();
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`delete from dead_letter_jobs`); // rows without an organization survive the reset
  await queues.events.obliterate({ force: true });
});
afterEach(async () => {
  await runtime?.close();
  runtime = null;
});
afterAll(async () => {
  await queues.close();
  await dropPrefix(connection, config.QUEUE_PREFIX);
  await Promise.all([connection.quit(), publisher.quit()]);
});

describe("outbox and notifications", () => {
  it("delivers a notification to the new assignee once the change is committed", async () => {
    await start();
    const { eventId } = await createTask("u_member");

    const [n] = await waitFor(async () => {
      const rows = await notificationsFor("u_member");
      return rows.length ? rows : null;
    }, 5000, "notification");
    expect(n).toMatchObject({ type: "task.assigned", title: "Maya Manager assigned you WS-146", dedupe_key: `${eventId}:u_member` });
    const { rows } = await db.execute<{ dispatched_at: Date | null }>(sql`select dispatched_at from activity_events where id = ${eventId}`);
    expect(rows[0]!.dispatched_at).not.toBeNull();
  });

  it("never notifies people about their own changes", async () => {
    await start();
    const { eventId } = await createTask("u_pm");
    await waitFor(async () => (await db.execute<{ d: Date | null }>(sql`select dispatched_at as d from activity_events where id = ${eventId}`)).rows[0]?.d, 5000, "dispatch");
    await new Promise((r) => setTimeout(r, 200));
    expect(await notificationsFor("u_pm")).toHaveLength(0);
  });

  it("works out recipients from the event, skipping the actor and duplicates", () => {
    const base = { id: "e1", org_id: "org_acme", project_id: "p", task_id: "t", actor_id: "u_pm", actor_name: "Maya", task_key: "WS-1", task_title: "T", assignee_id: "u_member", created_by: "u_member" };
    expect(recipients({ ...base, type: "comment.added", data: {} }).map((n) => n.userId)).toEqual(["u_member"]);
    expect(recipients({ ...base, type: "task.updated", data: { to: { status: "done" } } })[0]).toMatchObject({ userId: "u_member", title: "Maya moved WS-1 to done" });
    expect(recipients({ ...base, type: "task.updated", data: { to: { title: "x" } } })).toEqual([]);
    expect(recipients({ ...base, type: "task.deleted", data: {} })).toEqual([]);
  });

  // Capstone regression: a retried, duplicated or re-dispatched job must not notify twice.
  it("creates exactly one notification however many times the same event is processed", async () => {
    const { eventId } = await createTask("u_member");
    const deps = { db, publisher, queues };

    const first = await processEvent(deps, eventId);
    const second = await processEvent(deps, eventId);
    await Promise.all([processEvent(deps, eventId), processEvent(deps, eventId), processEvent(deps, eventId)]);

    expect(first).toEqual({ notified: 1, rulesApplied: 0 });
    expect(second).toEqual({ notified: 0, rulesApplied: 0 });
    expect(await notificationsFor("u_member")).toHaveLength(1);
  });

  it("does not deliver twice when the dispatcher crashes after enqueueing", async () => {
    await start();
    const { eventId } = await createTask("u_member");
    await waitFor(async () => (await notificationsFor("u_member")).length === 1, 5000, "first delivery");

    // Simulate a crash between "enqueued" and "marked dispatched": the row is picked up again.
    await db.execute(sql`update activity_events set dispatched_at = null where id = ${eventId}`);
    await runtime!.dispatcher.kick();
    await waitFor(async () => (await db.execute<{ d: Date | null }>(sql`select dispatched_at as d from activity_events where id = ${eventId}`)).rows[0]?.d, 5000, "re-dispatch");
    await new Promise((r) => setTimeout(r, 300));
    expect(await notificationsFor("u_member")).toHaveLength(1);
  });

  it("leaves events undispatched while the queue is unreachable, and delivers them later", async () => {
    const { eventId } = await createTask("u_member");
    const brokenQueues = { events: { addBulk: async () => Promise.reject(new Error("redis down")) } } as never;
    const { OutboxDispatcher } = await import("./dispatcher.js");
    const broken = new OutboxDispatcher(pool, brokenQueues, publisher, logger, 60_000);
    await expect(broken.dispatchBatch()).rejects.toThrow("redis down");
    const { rows } = await db.execute<{ d: Date | null }>(sql`select dispatched_at as d from activity_events where id = ${eventId}`);
    expect(rows[0]!.d).toBeNull();

    await start();
    await waitFor(async () => (await notificationsFor("u_member")).length === 1, 5000, "delivery after recovery");
  });

  it("queues one re-index per project however many edits arrive", async () => {
    const a = await createTask("u_member");
    const b = await createTask("u_ravi");
    await processEvent({ db, publisher, queues }, a.eventId);
    await processEvent({ db, publisher, queues }, b.eventId);
    const delayed = await queues.events.getDelayed();
    expect(delayed.filter((j) => j.name === "knowledge.reindex").map((j) => j.id)).toEqual([jobId("reindex", "p_platform")]);
  });
});

describe("notifications API", () => {
  it("lists only the caller's notifications and marks them read", async () => {
    const { eventId } = await createTask("u_member");
    await processEvent({ db, publisher, queues }, eventId);

    const list = await as(app, "u_member").get("/api/v1/notifications");
    expect(list.status).toBe(200);
    expect(list.body.unread).toBe(1);
    expect(list.body.data[0]).toMatchObject({ type: "task.assigned", taskId: expect.any(String) });
    expect((await as(app, "u_ravi").get("/api/v1/notifications")).body.data).toEqual([]);

    const id = list.body.data[0].id as string;
    // Someone else's id is simply not theirs to mark.
    expect((await as(app, "u_ravi").post("/api/v1/notifications/read").send({ ids: [id] })).body.data).toEqual({ marked: 0, unread: 0 });
    const marked = await as(app, "u_member").post("/api/v1/notifications/read").send({ ids: [id] });
    expect(marked.body.data).toEqual({ marked: 1, unread: 0 });
    expect((await as(app, "u_member").get("/api/v1/notifications/unread-count")).body.data.unread).toBe(0);
  });

  it("rejects a malformed mark-read request", async () => {
    const res = await as(app, "u_member").post("/api/v1/notifications/read").send({ ids: [], all: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });
});

describe("scheduled reminders", () => {
  it("reminds about tasks due tomorrow and newly overdue ones, once each", async () => {
    const first = await scanReminders({ db, publisher }, "2026-12-17");
    // WS-142 due 12-18 (Jay); nothing became overdue on 12-16.
    expect(first).toEqual({ candidates: 1, created: 1 });
    const again = await scanReminders({ db, publisher }, "2026-12-17");
    expect(again).toEqual({ candidates: 1, created: 0 });
    const n = await notificationsFor("u_member");
    expect(n.map((x) => x.title)).toEqual(["WS-142 is due tomorrow"]);

    const overdue = await scanReminders({ db }, "2026-12-15");
    expect(overdue.created).toBe(1); // WS-138, due 12-14, is overdue as of 12-15
    expect((await notificationsFor("u_pm")).map((x) => x.title)).toEqual(["WS-138 is now overdue"]);
  });
});

describe("dead letters", () => {
  async function killOneJob() {
    await start({ processors: { "event.process": async () => Promise.reject(new Error("mail server unreachable")) } });
    const { eventId } = await createTask("u_member");
    const dead = await waitFor(async () => (await db.execute<{ id: string; attempts: number; org_id: string; error: string }>(sql`select id, attempts, org_id, error from dead_letter_jobs`)).rows[0], 8000, "dead letter");
    return { eventId, dead };
  }

  it("records a job that failed every attempt, with its organization", async () => {
    const { dead } = await killOneJob();
    expect(dead).toMatchObject({ attempts: config.JOB_ATTEMPTS, org_id: "org_acme", error: "mail server unreachable" });
  });

  it("dead-letters an invalid payload at once instead of retrying it", async () => {
    await start();
    await queues.events.add("event.process", { nope: true } as never, { jobId: "bad-payload" });
    const dead = await waitFor(async () => (await db.execute<{ attempts: number; error: string }>(sql`select attempts, error from dead_letter_jobs where job_id = 'bad-payload'`)).rows[0], 5000, "dead letter");
    expect(dead).toEqual({ attempts: 1, error: "invalid payload for event.process" });
  });

  it("lets an owner inspect and retry it; the retry succeeds once the fault is gone", async () => {
    const { dead } = await killOneJob();
    await runtime!.close();
    runtime = null;

    const list = await as(app, "u_owner").get("/api/v1/jobs/dead");
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ id: dead.id, name: "event.process", status: "dead" });

    await start(); // healthy processors this time
    const retry = await as(app, "u_owner").post(`/api/v1/jobs/dead/${dead.id}/retry`);
    expect(retry.status).toBe(202);
    expect(retry.body.data.status).toBe("retried");
    await waitFor(async () => (await notificationsFor("u_member")).length === 1, 5000, "retried delivery");

    const again = await as(app, "u_owner").post(`/api/v1/jobs/dead/${dead.id}/retry`);
    expect(again.status).toBe(409);
    const { rows } = await db.execute<{ action: string }>(sql`select action from audit_events where entity_id = ${dead.id}`);
    expect(rows.map((r) => r.action)).toEqual(["job.retried"]);
  });

  it("keeps dead letters to owners of the same organization", async () => {
    const { dead } = await killOneJob();
    expect((await as(app, "u_pm").get("/api/v1/jobs/dead")).status).toBe(403);
    expect((await as(app, "u_member").post(`/api/v1/jobs/dead/${dead.id}/retry`)).status).toBe(403);
    expect((await as(app, "u_gowner").get("/api/v1/jobs/dead")).body.data).toEqual([]);
    expect((await as(app, "u_gowner").post(`/api/v1/jobs/dead/${dead.id}/discard`)).status).toBe(404);
    const discarded = await as(app, "u_owner").post(`/api/v1/jobs/dead/${dead.id}/discard`);
    expect(discarded.body.data.status).toBe("discarded");
  });

  it("answers 503 for a retry when background jobs are off", async () => {
    const { dead } = await killOneJob();
    const off = makeApp();
    const res = await as(off, "u_owner").post(`/api/v1/jobs/dead/${dead.id}/retry`);
    expect(res.status).toBe(503);
  });
});

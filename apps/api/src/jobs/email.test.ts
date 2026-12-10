/**
 * Email delivery and delivery reports: queued once, sent once, opt-outs and
 * suppressions respected, provider failures retried or dead-lettered, and the
 * provider's signed webhook applied exactly once.
 */
import { sql } from "drizzle-orm";
import request from "supertest";
import { UnrecoverableError } from "bullmq";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { EmailError, type EmailSender, type OutgoingEmail } from "../integrations/email.js";
import { signPayload } from "../modules/webhooks/signature.js";
import { as, db, logger, makeApp, pool, resetDb, waitFor } from "../test/helpers.js";
import { connect, dropPrefix, redisTestConfig } from "../test/redis.js";
import { queueEmail, sendEmail } from "./processors/email.js";
import { processEvent } from "./processors/events.js";
import { scanReminders } from "./processors/maintenance.js";
import { createQueues } from "./queues.js";
import { startRuntime } from "./runtime.js";

const SECRET = `whsec_${Buffer.from("webhook-secret-for-tests-0123456789").toString("base64")}`;
const config = redisTestConfig({ EMAIL_WEBHOOK_SECRET: SECRET });
const connection = connect("email");
const publisher = connect("email-pub");
const queues = createQueues(connection, config);
const app = makeApp({ queues, publisher, config });
const mail = { webUrl: "http://web.test" };

/** Records what it was asked to send; can be told to fail. */
class FakeSender implements EmailSender {
  readonly name = "resend" as const;
  sent: OutgoingEmail[] = [];
  failures: Error[] = [];
  async send(email: OutgoingEmail) {
    const err = this.failures.shift();
    if (err) throw err;
    this.sent.push(email);
    return { messageId: `re_${email.id}` };
  }
}

let runtime: Awaited<ReturnType<typeof startRuntime>> | null = null;
const rows = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute<T>(q)).rows;
const deliveries = () => rows<{ id: string; kind: string; to_address: string; status: string; attempts: number; subject: string; provider_message_id: string | null }>(sql`select id, kind, to_address, status, attempts, subject, provider_message_id from email_deliveries order by created_at`);

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`delete from email_suppressions`);
  await db.execute(sql`delete from webhook_events`);
  await db.execute(sql`delete from dead_letter_jobs`);
  await queues.emails.obliterate({ force: true });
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
  await pool.end();
});

async function assignTask(assigneeId: string) {
  const res = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Write the release notes", assigneeId });
  expect(res.status).toBe(201);
  const [event] = await rows<{ id: string }>(sql`select id from activity_events where task_id = ${res.body.data.id} and type = 'task.created'`);
  return event.id;
}

describe("queueing email", () => {
  it("queues one assignment email however often the event is processed", async () => {
    const eventId = await assignTask("u_member");
    for (let i = 0; i < 3; i++) await processEvent({ db, publisher, queues, mail }, eventId);
    const list = await deliveries();
    expect(list).toEqual([expect.objectContaining({ kind: "task.assigned", to_address: "member@acme.test", status: "queued", subject: "[Acme Robotics] Maya Manager assigned you WS-146" })]);
    expect((await queues.emails.getJobs(["waiting", "delayed", "active"])).map((j) => j.data)).toEqual([{ deliveryId: list[0].id }]);
  });

  it("doesn't queue email for people who turned it off, and queues none when email is off", async () => {
    await as(app, "u_member").patch("/api/v1/me/preferences").send({ emailNotifications: false });
    await processEvent({ db, publisher, queues, mail }, await assignTask("u_member"));
    await processEvent({ db, publisher, queues }, await assignTask("u_ravi"));
    expect(await deliveries()).toEqual([]);
  });

  it("emails invitations from the invitation event", async () => {
    const invite = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "New.Person@example.test", role: "member" });
    expect(invite.status).toBe(201);
    const [event] = await rows<{ id: string }>(sql`select id from activity_events where type = 'invitation.created'`);
    await processEvent({ db, publisher, queues, mail }, event.id);
    await processEvent({ db, publisher, queues, mail }, event.id);
    expect(await deliveries()).toEqual([expect.objectContaining({ kind: "invitation", to_address: "new.person@example.test", subject: "Omar Owner invited you to Acme Robotics on WorkSphere" })]);
  });

  it("emails due-date reminders once per task and due date", async () => {
    await scanReminders({ db, queues, mail }, "2026-12-13"); // WS-138 (u_pm) due tomorrow, WS-127 (u_ravi) overdue since yesterday
    await scanReminders({ db, queues, mail }, "2026-12-13");
    expect((await deliveries()).map((d) => [d.kind, d.to_address]).sort()).toEqual([
      ["task.due_soon", "pm@acme.test"],
      ["task.overdue", "ravi@acme.test"],
    ]);
  });
});

describe("sending email", () => {
  const draft = { orgId: "org_acme", userId: "u_member", kind: "task.assigned", to: "member@acme.test", subject: "S", text: "T", html: "<p>T</p>" };
  const deps = (sender: EmailSender | null) => ({ db, sender, timeoutMs: 1000, logger });

  it("sends once with the delivery id as idempotency key; a repeated job is a no-op", async () => {
    const id = await queueEmail(db, undefined, { ...draft, dedupeKey: "k1" });
    const sender = new FakeSender();
    expect(await sendEmail(deps(sender), id)).toEqual({ sent: id });
    expect(await sendEmail(deps(sender), id)).toEqual({ skipped: "already sent" });
    expect(sender.sent.map((m) => m.id)).toEqual([id]);
    expect(await deliveries()).toEqual([expect.objectContaining({ status: "sent", attempts: 1, provider_message_id: `re_${id}` })]);
  });

  it("respects an opt-out made after queueing, and suppressed addresses", async () => {
    const a = await queueEmail(db, undefined, { ...draft, dedupeKey: "k1" });
    await as(app, "u_member").patch("/api/v1/me/preferences").send({ emailNotifications: false });
    const b = await queueEmail(db, undefined, { ...draft, userId: "u_ravi", to: "Ravi@Acme.test", dedupeKey: "k2" });
    await db.execute(sql`insert into email_suppressions (email, reason) values ('ravi@acme.test', 'bounced')`);
    const sender = new FakeSender();
    expect(await sendEmail(deps(sender), a)).toEqual({ skipped: "opted out" });
    expect(await sendEmail(deps(sender), b)).toEqual({ skipped: "suppressed" });
    expect(sender.sent).toEqual([]);
    expect((await deliveries()).map((d) => d.status)).toEqual(["skipped", "suppressed"]);
  });

  it("keeps a temporarily failed email queued for the retry, and fails a rejected one for good (failure path)", async () => {
    const id = await queueEmail(db, undefined, { ...draft, dedupeKey: "k1" });
    const sender = new FakeSender();
    sender.failures.push(new EmailError(false, "HTTP 503"));
    await expect(sendEmail(deps(sender), id)).rejects.toThrow("HTTP 503");
    expect(await deliveries()).toEqual([expect.objectContaining({ status: "queued", attempts: 1 })]);
    expect(await sendEmail(deps(sender), id)).toEqual({ sent: id });

    const bad = await queueEmail(db, undefined, { ...draft, dedupeKey: "k2" });
    sender.failures.push(new EmailError(true, "HTTP 422"));
    await expect(sendEmail(deps(sender), bad)).rejects.toBeInstanceOf(UnrecoverableError);
    expect((await deliveries()).find((d) => d.id === bad)).toMatchObject({ status: "failed" });
  });

  it("through the worker: assignment -> outbox -> email job -> provider, and a dead letter when the provider keeps failing", async () => {
    const sender = new FakeSender();
    runtime = await startRuntime({ db, pool, config, logger, connection, publisher, schedules: false, emailSender: sender, store: null });
    await assignTask("u_member");
    await waitFor(async () => sender.sent.length === 1, 8000, "email sent");
    expect(sender.sent[0]).toMatchObject({ to: "member@acme.test", subject: "[Acme Robotics] Maya Manager assigned you WS-146" });
    expect(sender.sent[0].text).toContain("http://localhost:3000/projects/p_platform/tasks/");

    sender.failures.push(new EmailError(false, "down"), new EmailError(false, "still down"));
    await assignTask("u_ravi");
    const [dead] = await waitFor(async () => {
      const found = await rows<{ job_name: string; org_id: string; error: string }>(sql`select job_name, org_id, error from dead_letter_jobs`);
      return found.length ? found : null;
    }, 8000, "dead letter");
    expect(dead).toMatchObject({ job_name: "email.send", org_id: "org_acme", error: expect.stringContaining("still down") });
  });
});

describe("delivery webhook", () => {
  async function sentEmail() {
    const id = await queueEmail(db, undefined, { orgId: "org_acme", userId: "u_member", kind: "task.assigned", to: "member@acme.test", subject: "S", text: "T", html: "H", dedupeKey: "k1" });
    await sendEmail({ db, sender: new FakeSender(), timeoutMs: 1000, logger }, id);
    return `re_${id}`;
  }
  const post = (eventId: string, payload: unknown, opts: { secret?: string; ts?: number; raw?: string } = {}) => {
    const body = opts.raw ?? JSON.stringify(payload);
    const ts = opts.ts ?? Math.floor(Date.now() / 1000);
    return request(app)
      .post("/api/v1/webhooks/email")
      .set({ "content-type": "application/json", "svix-id": eventId, "svix-timestamp": String(ts), "svix-signature": `v1,${signPayload(opts.secret ?? SECRET, eventId, ts, body)}` })
      .send(body);
  };

  it("applies a delivery report once; a redelivered event is acknowledged without effect", async () => {
    const providerId = await sentEmail();
    const first = await post("msg_1", { type: "email.delivered", created_at: "2026-12-10T10:00:00Z", data: { email_id: providerId } });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, duplicate: false, outcome: "applied" });
    const again = await post("msg_1", { type: "email.delivered", data: { email_id: providerId } });
    expect(again.body).toEqual({ received: true, duplicate: true, outcome: "ignored" });
    expect((await deliveries())[0].status).toBe("delivered");
    expect(await rows(sql`select event_id, outcome from webhook_events`)).toEqual([{ event_id: "msg_1", outcome: "applied" }]);
  });

  it("a hard bounce stops future mail to the address; a soft bounce doesn't", async () => {
    const providerId = await sentEmail();
    await post("msg_soft", { type: "email.bounced", data: { email_id: providerId, bounce: { type: "Transient" } } });
    expect(await rows(sql`select email from email_suppressions`)).toEqual([]);
    await post("msg_hard", { type: "email.bounced", data: { email_id: providerId, bounce: { type: "Permanent" } } });
    expect(await rows(sql`select email, reason from email_suppressions`)).toEqual([{ email: "member@acme.test", reason: "bounced" }]);
  });

  it("ignores event types and messages it doesn't track", async () => {
    expect((await post("msg_open", { type: "email.opened", data: { email_id: "re_x" } })).body).toMatchObject({ outcome: "ignored", duplicate: false });
    expect((await post("msg_unknown", { type: "email.delivered", data: { email_id: "re_unknown" } })).body).toMatchObject({ outcome: "ignored" });
  });

  it("refuses bad signatures, old timestamps and bad payloads (invalid input)", async () => {
    const providerId = await sentEmail();
    const wrongSecret = `whsec_${Buffer.from("not-the-secret-not-the-secret").toString("base64")}`;
    expect((await post("msg_a", { type: "email.delivered", data: { email_id: providerId } }, { secret: wrongSecret })).status).toBe(401);
    expect((await post("msg_b", { type: "email.delivered", data: { email_id: providerId } }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await request(app).post("/api/v1/webhooks/email").set("content-type", "application/json").send("{}")).status).toBe(401);
    expect((await post("msg_c", null, { raw: "{not json" })).status).toBe(400);
    expect((await post("msg_d", { nope: true })).status).toBe(400);
    expect((await deliveries())[0].status).toBe("sent");
    expect(await rows(sql`select * from webhook_events`)).toEqual([]);
  });

  it("answers 503 until a secret is configured", async () => {
    const res = await request(makeApp({ config: { EMAIL_WEBHOOK_SECRET: "" } })).post("/api/v1/webhooks/email").send({});
    expect(res.status).toBe(503);
  });
});

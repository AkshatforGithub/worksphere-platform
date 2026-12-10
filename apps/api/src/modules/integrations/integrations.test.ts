import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeApp, pool, resetDb } from "../../test/helpers.js";

beforeEach(resetDb);
afterAll(() => pool.end());

const rows = async (q: string) => (await pool.query(q)).rows;
const pathOf = (url: string) => new URL(url).pathname;

describe("calendar feed", () => {
  it("gives a personal ICS link with the person's open tasks and the organization's milestones (success path)", async () => {
    const app = makeApp();
    const created = await as(app, "u_member").post("/api/v1/me/calendar-feed");
    expect(created.status).toBe(201);
    expect(created.headers["cache-control"]).toBe("no-store");
    expect(created.body.data.url).toMatch(/^http:\/\/localhost:4000\/api\/v1\/calendar\/wscal_[A-Za-z0-9_-]{43}\.ics$/);

    const feed = await request(app).get(pathOf(created.body.data.url));
    expect(feed.status).toBe(200);
    expect(feed.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    const ics = feed.text;
    expect(ics).toContain("SUMMARY:WS-142 · Draft Q1 onboarding checklist");
    expect(ics).toContain("SUMMARY:WS-131 · Workflow rule: auto-assign reviewer on label");
    expect(ics).toContain("SUMMARY:Milestone · Beta launch");
    // Done tasks, other people's tasks and other organizations stay out.
    expect(ics).not.toContain("WS-121");
    expect(ics).not.toContain("WS-138");
    expect(ics).not.toMatch(/Globex|Pilot|FL-/);
    expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);

    const overview = await as(app, "u_member").get("/api/v1/me/integrations");
    expect(overview.body.data.calendarFeed).toMatchObject({ active: true, lastUsedAt: expect.any(String) });
    // The token itself is never returned again, and only its hash is stored.
    expect(JSON.stringify(overview.body)).not.toContain("wscal_");
    expect(JSON.stringify(await rows(`select * from calendar_feeds`))).not.toContain("wscal_");
  });

  it("rotating or revoking the link ends the old one at once, and both are audited", async () => {
    const app = makeApp();
    const first = (await as(app, "u_member").post("/api/v1/me/calendar-feed")).body.data.url;
    const second = (await as(app, "u_member").post("/api/v1/me/calendar-feed")).body.data.url;
    expect((await request(app).get(pathOf(first))).status).toBe(404);
    expect((await request(app).get(pathOf(second))).status).toBe(200);
    expect((await as(app, "u_member").delete("/api/v1/me/calendar-feed")).status).toBe(204);
    expect((await request(app).get(pathOf(second))).status).toBe(404);
    expect((await as(app, "u_member").delete("/api/v1/me/calendar-feed")).status).toBe(404);
    expect((await rows(`select action from audit_events where entity_type = 'calendar_feed' order by created_at`)).map((r) => r.action)).toEqual(["calendar_feed.created", "calendar_feed.rotated", "calendar_feed.revoked"]);
  });

  it("stops working when the person leaves the organization, and refuses malformed links (boundary)", async () => {
    const app = makeApp();
    const url = (await as(app, "u_ravi").post("/api/v1/me/calendar-feed")).body.data.url;
    await pool.query(`delete from memberships where user_id = 'u_ravi'`);
    expect((await request(app).get(pathOf(url))).status).toBe(404);
    for (const bad of ["/api/v1/calendar/nope.ics", `/api/v1/calendar/wscal_${"a".repeat(43)}.ics`, "/api/v1/calendar/wscal_short.ics"]) {
      expect((await request(app).get(bad)).status).toBe(404);
    }
  });

  it("rate-limits a link that is polled too often", async () => {
    const app = makeApp();
    const path = pathOf((await as(app, "u_member").post("/api/v1/me/calendar-feed")).body.data.url);
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await request(app).get(path)).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});

describe("preferences and access tokens", () => {
  it("saves the email preference (and validates it)", async () => {
    const app = makeApp();
    expect((await as(app, "u_member").patch("/api/v1/me/preferences").send({ emailNotifications: "no" })).status).toBe(400);
    expect((await as(app, "u_member").patch("/api/v1/me/preferences").send({ emailNotifications: false })).status).toBe(200);
    expect((await as(app, "u_member").get("/api/v1/me/integrations")).body.data.emailNotifications).toBe(false);
    expect((await as(app, "u_pm").get("/api/v1/me/integrations")).body.data.emailNotifications).toBe(true);
  });

  it("shows a token once, lists it without the secret, and revokes it", async () => {
    const app = makeApp();
    const created = await as(app, "u_member").post("/api/v1/me/api-tokens").send({ name: "Desktop agent", scopes: ["tasks:read", "tasks:read", "knowledge:read"], expiresInDays: 7 });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: "Desktop agent", scopes: ["tasks:read", "knowledge:read"], token: expect.stringMatching(/^wsp_[A-Za-z0-9_-]{43}$/) });
    const list = await as(app, "u_member").get("/api/v1/me/api-tokens");
    expect(list.body.data).toEqual([expect.objectContaining({ id: created.body.data.id, name: "Desktop agent" })]);
    expect(JSON.stringify(list.body)).not.toContain(created.body.data.token);
    // Someone else can't see or revoke it.
    expect((await as(app, "u_pm").get("/api/v1/me/api-tokens")).body.data).toEqual([]);
    expect((await as(app, "u_pm").delete(`/api/v1/me/api-tokens/${created.body.data.id}`)).status).toBe(404);
    expect((await as(app, "u_member").delete(`/api/v1/me/api-tokens/${created.body.data.id}`)).status).toBe(204);
    expect((await as(app, "u_member").get("/api/v1/me/api-tokens")).body.data).toEqual([]);
    expect((await rows(`select action from audit_events where entity_type = 'api_token' order by created_at`)).map((r) => r.action)).toEqual(["api_token.created", "api_token.revoked"]);
  });

  it("validates token requests (invalid input)", async () => {
    const app = makeApp();
    const post = (body: unknown) => as(app, "u_member").post("/api/v1/me/api-tokens").send(body as object);
    expect((await post({ name: "", scopes: ["tasks:read"] })).status).toBe(400);
    expect((await post({ name: "x", scopes: [] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["admin:all"] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["tasks:read"], expiresInDays: 366 })).status).toBe(400);
    expect((await request(app).post("/api/v1/me/api-tokens").send({ name: "x", scopes: ["tasks:read"] })).status).toBe(401);
  });
});

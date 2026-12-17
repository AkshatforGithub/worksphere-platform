import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DEMO_PASSWORD } from "../../db/seed.js";
import { db, makeApp, pool, resetDb, signTestToken, tokenFor } from "../../test/helpers.js";

beforeEach(resetDb);
afterAll(() => pool.end());

const login = (app: ReturnType<typeof makeApp>, email: string, password = DEMO_PASSWORD) => request(app).post("/api/v1/auth/login").send({ email, password });
const me = (app: ReturnType<typeof makeApp>, token: string) => request(app).get("/api/v1/me").set("authorization", `Bearer ${token}`);
const refresh = (app: ReturnType<typeof makeApp>, refreshToken: string) => request(app).post("/api/v1/auth/refresh").send({ refreshToken });
const rows = async (q: string) => (await db.execute(q)).rows;

describe("login", () => {
  it("signs in with email and password and the access token works (success path)", async () => {
    const app = makeApp();
    const res = await login(app, " PM@Acme.test ");
    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.data).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), user: { id: "u_pm", role: "project_manager", orgId: "org_acme" } });
    const who = await me(app, res.body.data.accessToken);
    expect(who.body.data).toMatchObject({ id: "u_pm", sessionId: expect.stringMatching(/^ses_/) });
    // Only a hash of the refresh token is stored.
    expect(await rows(`select token_hash from refresh_tokens`)).not.toContainEqual({ token_hash: res.body.data.refreshToken });
    expect(await rows(`select action from audit_events where action like 'auth.%'`)).toEqual([{ action: "auth.signed_in" }]);
  });

  it("gives one message for wrong passwords and unknown emails, and validates input", async () => {
    const app = makeApp();
    const wrong = await login(app, "pm@acme.test", "not-the-password");
    const unknown = await login(app, "ghost@acme.test");
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.message).toBe("Email or password is incorrect.");
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
    expect((await login(app, "nope")).body.error).toMatchObject({ code: "VALIDATION", details: { email: expect.any(String) } });
    expect((await request(app).post("/api/v1/auth/login").send({ email: "pm@acme.test", password: "x".repeat(129) })).status).toBe(400);
    expect(await rows(`select action, actor_id from audit_events where action = 'auth.login_failed'`)).toEqual([{ action: "auth.login_failed", actor_id: "u_pm" }]);
  });

  it("refuses accounts without a password", async () => {
    await pool.query(`update users set password_hash = null where id = 'u_member'`);
    expect((await login(makeApp(), "member@acme.test")).status).toBe(401);
  });

  it("rate-limits repeated attempts on one account", async () => {
    const app = makeApp();
    for (let i = 0; i < 10; i++) expect((await login(app, "owner@acme.test", `guess-${i}`)).status).toBe(401);
    const blocked = await login(app, "owner@acme.test");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    // Other accounts are unaffected.
    expect((await login(app, "pm@acme.test")).status).toBe(201);
  });
});

describe("refresh", () => {
  it("rotates: each refresh returns new tokens and the old access token's session stays the same", async () => {
    const app = makeApp();
    const first = (await login(app, "member@acme.test")).body.data;
    const second = await refresh(app, first.refreshToken);
    expect(second.status).toBe(201);
    expect(second.body.data.refreshToken).not.toBe(first.refreshToken);
    expect((await me(app, second.body.data.accessToken)).body.data.sessionId).toBe((await me(app, first.accessToken)).body.data.sessionId);
    expect((await refresh(app, second.body.data.refreshToken)).status).toBe(201);
  });

  it("treats a reused refresh token as theft and ends the session", async () => {
    const app = makeApp({ config: { REFRESH_REUSE_GRACE_SECONDS: 0 } });
    const first = (await login(app, "member@acme.test")).body.data;
    const second = (await refresh(app, first.refreshToken)).body.data;
    await new Promise((r) => setTimeout(r, 5));
    const replay = await refresh(app, first.refreshToken);
    expect(replay.status).toBe(401);
    // Everything from that session stops working, including the legitimate newer tokens.
    expect((await refresh(app, second.refreshToken)).status).toBe(401);
    expect((await me(app, second.accessToken)).status).toBe(401);
    expect(await rows(`select revoked_reason from auth_sessions where user_id = 'u_member' and id not like 'ses_test_%'`)).toEqual([{ revoked_reason: "refresh_reuse" }]);
    expect(await rows(`select action from audit_events where action = 'auth.refresh_reuse_detected'`)).toHaveLength(1);
  });

  it("lets parallel requests refresh with the same token inside the grace period (duplicate requests)", async () => {
    const app = makeApp();
    const { refreshToken } = (await login(app, "member@acme.test")).body.data;
    const results = await Promise.all([refresh(app, refreshToken), refresh(app, refreshToken), refresh(app, refreshToken)]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await rows(`select revoked_at from auth_sessions where user_id = 'u_member' and id not like 'ses_test_%'`)).toEqual([{ revoked_at: null }]);
  });

  it("rejects unknown, malformed and expired refresh tokens", async () => {
    const app = makeApp();
    expect((await refresh(app, "x".repeat(43))).status).toBe(401);
    expect((await request(app).post("/api/v1/auth/refresh").send({})).status).toBe(400);
    const { refreshToken } = (await login(app, "member@acme.test")).body.data;
    await pool.query(`update refresh_tokens set expires_at = now() - interval '1 second'`);
    expect((await refresh(app, refreshToken)).status).toBe(401);
  });

  it("picks up a role change: the old access token stops working, a refresh carries the new role", async () => {
    const app = makeApp();
    const tokens = (await login(app, "member@acme.test")).body.data;
    await pool.query(`update memberships set role = 'project_manager' where user_id = 'u_member'`);
    expect((await me(app, tokens.accessToken)).status).toBe(401);
    const renewed = await refresh(app, tokens.refreshToken);
    expect(renewed.body.data.user.role).toBe("project_manager");
    expect((await me(app, renewed.body.data.accessToken)).body.data.role).toBe("project_manager");
  });

  it("ends the session when the person leaves the organization", async () => {
    const app = makeApp();
    const tokens = (await login(app, "member@acme.test")).body.data;
    await pool.query(`delete from memberships where user_id = 'u_member'`);
    expect((await refresh(app, tokens.refreshToken)).status).toBe(401);
    expect(await rows(`select revoked_reason from auth_sessions where user_id = 'u_member' and id not like 'ses_test_%'`)).toEqual([{ revoked_reason: "membership_ended" }]);
  });
});

describe("logout and sessions", () => {
  it("revokes the session at once: access and refresh tokens both stop working", async () => {
    const app = makeApp();
    const tokens = (await login(app, "member@acme.test")).body.data;
    expect((await request(app).post("/api/v1/auth/logout").set("authorization", `Bearer ${tokens.accessToken}`)).status).toBe(204);
    expect((await me(app, tokens.accessToken)).status).toBe(401);
    expect((await refresh(app, tokens.refreshToken)).status).toBe(401);
  });

  it("lists your own sessions and can end one or all of them", async () => {
    const app = makeApp();
    const laptop = (await login(app, "member@acme.test")).body.data;
    const phone = (await login(app, "member@acme.test")).body.data;
    const list = await request(app).get("/api/v1/auth/sessions").set("authorization", `Bearer ${laptop.accessToken}`);
    expect(list.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    const phoneId = (await me(app, phone.accessToken)).body.data.sessionId;

    // Someone else can't end it.
    expect((await request(app).delete(`/api/v1/auth/sessions/${phoneId}`).set("authorization", `Bearer ${tokenFor("u_owner")}`)).status).toBe(404);
    expect((await request(app).delete(`/api/v1/auth/sessions/${phoneId}`).set("authorization", `Bearer ${laptop.accessToken}`)).status).toBe(204);
    expect((await me(app, phone.accessToken)).status).toBe(401);

    const all = await request(app).post("/api/v1/auth/logout-all").set("authorization", `Bearer ${laptop.accessToken}`);
    expect(all.body.data.endedSessions).toBeGreaterThanOrEqual(1);
    expect((await me(app, laptop.accessToken)).status).toBe(401);
  });
});

describe("access tokens", () => {
  const base = () => ({ sub: "u_member", sid: "ses_test_u_member", role: "member", orgId: "org_acme", iss: "worksphere-api", aud: "worksphere", exp: Math.floor(Date.now() / 1000) + 600 });

  it("rejects alg none, other algorithms, wrong issuer or audience and missing claims", async () => {
    const app = makeApp();
    const unsigned = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify(base())).toString("base64url")}.`;
    for (const token of [
      unsigned,
      signTestToken(base(), undefined, { alg: "HS512", typ: "JWT" }),
      signTestToken({ ...base(), iss: "someone-else" }),
      signTestToken({ ...base(), aud: "another-app" }),
      signTestToken({ ...base(), sid: undefined }),
      signTestToken({ ...base(), role: "platform_admin", orgId: null }),
      signTestToken({ ...base(), orgId: "org_globex" }),
    ]) {
      expect((await me(app, token)).status).toBe(401);
    }
    expect((await me(app, signTestToken(base()))).status).toBe(200);
  });

  it("marks expired tokens so the client knows to refresh", async () => {
    const res = await me(makeApp(), tokenFor("u_member", -5));
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("expired");
  });

  it("never returns secrets or hashes in error bodies", async () => {
    const res = await login(makeApp(), "pm@acme.test", "wrong-password");
    expect(JSON.stringify(res.body)).not.toMatch(/scrypt|password_hash|stack/);
  });
});

describe("demo accounts", () => {
  it("lists the synthetic accounts and their shared password in demo mode only", async () => {
    const res = await request(makeApp()).get("/api/v1/auth/demo-accounts");
    expect(res.body.data[0]).toEqual({ email: "admin@worksphere.test", name: "Priya Admin", role: "platform_admin" });
    expect(res.body.data).toHaveLength(8);
    expect(res.body.meta.password).toBe(DEMO_PASSWORD);
    expect((await request(makeApp({ config: { DEMO_LOGIN: "false" } })).get("/api/v1/auth/demo-accounts")).status).toBe(404);
  });

  it("never lists real (non-demo) users", async () => {
    await db.execute(`insert into users (id, name, email, password_hash) values ('u_real', 'Real Person', 'real.person@gmail.com', 'x')`);
    const res = await request(makeApp()).get("/api/v1/auth/demo-accounts");
    expect(res.body.data).toHaveLength(8);
    expect(res.body.data.map((a: { email: string }) => a.email)).not.toContain("real.person@gmail.com");
  });

  it("reports enabled features on /me", async () => {
    const res = await me(makeApp(), tokenFor("u_member"));
    expect(res.body.data.features).toEqual({ assistant: true, assistantModel: "demo model with fixed answers", analytics: false, realtime: false, agents: [] });
  });
});

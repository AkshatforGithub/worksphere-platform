import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { db, logger, makeApp, pool, resetDb, signTestToken, tokenFor } from "./test/helpers.js";

const app = makeApp();
beforeEach(resetDb);
afterAll(() => pool.end());

describe("platform endpoints", () => {
  it("reports health and readiness", async () => {
    expect((await request(app).get("/health")).body).toEqual({ status: "ok" });
    expect((await request(app).get("/ready")).body).toEqual({ status: "ready" });
  });

  it("reports not ready when the database can't be reached (failure path)", async () => {
    const broken = createDb("postgres://nobody:wrong@127.0.0.1:1/none");
    const res = await request(createApp({ db: broken.db, logger, config: loadConfig() })).get("/ready");
    expect(res.status).toBe(503);
    await broken.pool.end();
  });

  it("echoes a safe X-Request-Id and generates one otherwise", async () => {
    expect((await request(app).get("/health").set("x-request-id", "trace-12345678")).headers["x-request-id"]).toBe("trace-12345678");
    const generated = (await request(app).get("/health").set("x-request-id", "<script>")).headers["x-request-id"];
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses one error format, including for unknown routes and broken JSON", async () => {
    const notFound = await request(app).get("/api/v1/projects").set("authorization", `Bearer ${tokenFor("u_pm")}`).set("x-request-id", "req-abcdefgh").query({ page: 0 });
    expect(notFound.status).toBe(400);
    expect(notFound.body).toEqual({ error: { code: "VALIDATION", message: "Some fields are invalid.", details: { page: expect.any(String) }, requestId: "req-abcdefgh" } });

    const badJson = await request(app).post("/api/v1/auth/login").set("content-type", "application/json").send("{oops");
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe("VALIDATION");
    expect(JSON.stringify(badJson.body)).not.toMatch(/stack|SyntaxError/);
  });
});

describe("authentication", () => {
  it("rejects missing, tampered, expired and wrong-secret tokens", async () => {
    const call = (token?: string) => request(app).get("/api/v1/me").set(token ? { authorization: `Bearer ${token}` } : {});
    expect((await call()).status).toBe(401);
    const good = tokenFor("u_member");
    expect((await call(good.slice(0, -2) + "xx")).status).toBe(401);
    expect((await call(tokenFor("u_member", -10))).status).toBe(401);
    const forged = signTestToken({ sub: "u_admin", sid: "ses_test_u_admin", role: "platform_admin", orgId: null, iss: "worksphere-api", aud: "worksphere", exp: 9_999_999_999 }, "another-secret-0123456789-abcdefghij");
    expect((await call(forged)).status).toBe(401);
  });

  it("stops accepting a token once the user's role changes", async () => {
    const token = tokenFor("u_member");
    await db.execute(`update memberships set role = 'project_manager' where user_id = 'u_member'`);
    expect((await request(app).get("/api/v1/me").set("authorization", `Bearer ${token}`)).status).toBe(401);
  });
});

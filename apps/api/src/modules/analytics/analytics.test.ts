import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { jwtVerify } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeApp, pool, resetDb } from "../../test/helpers.js";

const SECRET = "analytics-test-secret-0123456789abcdef";

type Seen = { method: string; url: string; claims: Record<string, unknown>; requestId: string | undefined; body: unknown };
type Reply = { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number; raw?: string };

// A stand-in for services/analytics that checks the service token exactly as the FastAPI service does.
let server: Server;
let url = "";
let seen: Seen[] = [];
let replies: Reply[] = [];

async function handle(req: IncomingMessage, res: ServerResponse) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET), { algorithms: ["HS256"], audience: "worksphere-analytics", issuer: "worksphere-api" });
    seen.push({ method: req.method!, url: req.url!, claims: payload, requestId: req.headers["x-request-id"] as string | undefined, body: raw ? JSON.parse(raw) : undefined });
  } catch {
    res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Invalid service token" } }));
    return;
  }
  const reply = replies.shift() ?? { status: 200, body: { data: { ok: true } } };
  if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
  res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers }).end(reply.raw ?? JSON.stringify(reply.body ?? {}));
}

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await pool.end();
});
beforeEach(async () => {
  await resetDb();
  seen = [];
  replies = [];
});
afterEach(() => expect(replies).toEqual([]));

const app = (config: Record<string, unknown> = {}) => makeApp({ config: { ANALYTICS_URL: url, ANALYTICS_SERVICE_SECRET: SECRET, ...config } });

describe("analytics routes", () => {
  it("asks the service as the signed-in user and returns its data (success path)", async () => {
    replies.push({ status: 200, body: { data: { score: 72, status: "at_risk" } } });
    const res = await as(app(), "u_member").get("/api/v1/projects/p_platform/analytics/health?asOf=2026-11-20");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ score: 72, status: "at_risk" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", url: "/v1/projects/p_platform/health?asOf=2026-11-20", claims: { sub: "u_member", orgId: "org_acme", role: "member" } });
    expect(Number(seen[0].claims.exp) - Number(seen[0].claims.iat)).toBe(60);
    expect(seen[0].requestId).toBe(res.headers["x-request-id"]);
  });

  it("forwards briefing requests with the focus and a longer timeout", async () => {
    replies.push({ status: 200, body: { data: { briefing: { mode: "model" } } } });
    const res = await as(app(), "u_pm").post("/api/v1/projects/p_platform/analytics/briefing").send({ focus: "  release risks  " });
    expect(res.status).toBe(200);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/projects/p_platform/briefing", body: { focus: "release risks" } });
  });

  it("checks permissions and tenancy before calling the service", async () => {
    const a = app();
    expect((await as(a, "u_member").get("/api/v1/analytics/workload")).status).toBe(403);
    expect((await as(a, "u_pm").get("/api/v1/projects/p_fleet/analytics/health")).status).toBe(404);
    expect((await as(a, "u_pm").get("/api/v1/analytics/workload?projectId=p_fleet")).status).toBe(404);
    expect((await as(a, "u_admin").get("/api/v1/projects/p_platform/analytics/health")).status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it("rejects invalid input without calling the service", async () => {
    const a = app();
    for (const path of ["/analytics/health?asOf=tomorrow", "/analytics/cycle-time?windowDays=2", "/analytics/health?extra=1"]) {
      const res = await as(a, "u_pm").get(`/api/v1/projects/p_platform${path}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION");
    }
    expect((await as(a, "u_pm").post("/api/v1/projects/p_platform/analytics/briefing").send({ focus: "x".repeat(301) })).status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it("passes the service's own validation, not-found and rate-limit answers through", async () => {
    replies.push(
      { status: 404, body: { error: { code: "NOT_FOUND", message: "Project not found" } } },
      { status: 429, headers: { "retry-after": "17" }, body: { error: { code: "RATE_LIMITED", message: "Too many briefings for this organization; try again shortly" } } },
    );
    const a = app();
    expect((await as(a, "u_pm").get("/api/v1/projects/p_platform/analytics/delivery")).status).toBe(404);
    const limited = await as(a, "u_pm").post("/api/v1/projects/p_platform/analytics/briefing").send({});
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("17");
  });

  it("turns service outages, timeouts and bad answers into a safe 503 (failure paths)", async () => {
    replies.push(
      { status: 500, raw: "Traceback (most recent call last): psycopg.OperationalError at /srv/app.py" },
      { status: 200, delayMs: 300, body: { data: {} } },
      { status: 200, raw: "<html>proxy error</html>" },
    );
    const a = app({ ANALYTICS_TIMEOUT_MS: 100 });
    for (let i = 0; i < 3; i++) {
      const res = await as(a, "u_pm").get("/api/v1/projects/p_platform/analytics/health");
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("UNAVAILABLE");
      expect(res.headers["retry-after"]).toBe("10");
      expect(JSON.stringify(res.body)).not.toMatch(/Traceback|psycopg|proxy error/);
    }
    await new Promise((r) => setTimeout(r, 250)); // let the slow reply finish before the next test
  });

  it("reports a secret mismatch as unavailable, not as the user's fault", async () => {
    const res = await as(makeApp({ config: { ANALYTICS_URL: url, ANALYTICS_SERVICE_SECRET: "a-different-secret-that-is-long-enough!" } }), "u_pm").get(
      "/api/v1/projects/p_platform/analytics/health",
    );
    expect(res.status).toBe(503);
  });

  it("is switched off cleanly when no service is configured, and the rest keeps working", async () => {
    const a = makeApp({ config: { ANALYTICS_URL: "" } });
    const res = await as(a, "u_pm").get("/api/v1/projects/p_platform/analytics/health");
    expect(res.status).toBe(503);
    expect(res.body.error.message).toMatch(/not switched on/);
    expect((await as(a, "u_pm").get("/api/v1/projects/p_platform")).status).toBe(200);
    expect((await as(a, "u_pm").get("/api/v1/me")).body.data.features.analytics).toBe(false);
    expect((await as(app(), "u_pm").get("/api/v1/me")).body.data.features.analytics).toBe(true);
  });
});

describe("analytics configuration", () => {
  it("needs its own long secret when the service is configured", async () => {
    const { loadConfig } = await import("../../config.js");
    const base = { DATABASE_URL: "postgres://x@localhost/db", JWT_SECRET: "j".repeat(40) };
    expect(() => loadConfig({ ...base, ANALYTICS_URL: "http://analytics:8000", ANALYTICS_SERVICE_SECRET: "short" })).toThrow(/ANALYTICS_SERVICE_SECRET/);
    expect(() => loadConfig({ ...base, ANALYTICS_URL: "http://analytics:8000", ANALYTICS_SERVICE_SECRET: "j".repeat(40) })).toThrow(/same as JWT_SECRET/);
    expect(loadConfig({ ...base, ANALYTICS_URL: "http://analytics:8000", ANALYTICS_SERVICE_SECRET: "s".repeat(40) }).ANALYTICS_URL).toBe("http://analytics:8000");
    expect(loadConfig(base).ANALYTICS_URL).toBe("");
  });
});
